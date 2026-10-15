// C1a ownership: provider modules own only their IDs/origins/routes, the core
// assemblers enforce that at load, and core files gain no provider literals.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {spawnSync} from 'node:child_process';
import {origins, providers, type Provider} from '../src/hotel/connector/policy-schema.js';
import {assemble, assembleList, assertProviderOwnership, ownsId, RegistryOwnershipError, sharedProbeFacts, type ProviderModule, type ProviderModules} from '../src/hotel/connector/registry/shared.js';
import {hilton} from '../src/hotel/connector/registry/hilton.js';
import {ihg} from '../src/hotel/connector/registry/ihg.js';
import {marriott} from '../src/hotel/connector/registry/marriott.js';
import * as registry from '../src/hotel/connector/security-registry.js';
import {readDocuments} from '../src/hotel/connector/graphql-registry.js';
import {urlComparisonRecipes, urlNavigationRecipes, urlObserveSources, urlPresentation, urlTransformRecipes} from '../src/hotel/connector/url-policy.js';

const extension = path.resolve('packages/browser-extension');
const connector = path.join(extension, 'src/hotel/connector');
const table = JSON.parse(fs.readFileSync(path.join(connector, 'registry/ownership.json'), 'utf8')) as {
    providers: Record<Provider, {module: string; documentModule: string; captureModule: string; networkModule?: string; pageOrigin: string; fetchOrigins: string[]; tests: string; fixtures: string}>;
    core: {files: Record<string, string[]>}; pendingSplit: {files: Record<string, string[]>};
};
const modules: ProviderModules = {hilton, ihg, marriott};
const keyedTables = ['routes', 'authorities', 'echoControls', 'identityPaths', 'sdkOperations', 'readDocuments', 'readDocumentAlternates', 'endpoints', 'configurationContinuations', 'privatePairs', 'structuredAttributes', 'readReacquisition', 'publicValueRules', 'projectionPredicates'] as const;
const urlTables = ['comparisonRecipes', 'comparisonRules', 'transformRecipes', 'navigationRecipes', 'observeSources'] as const;
const mentions = (text: string, provider: string) => new RegExp(`(?:^|[^a-z])${provider}(?:[^a-z]|$)`, 'i').test(text);

/** String, template and regexp literals naming a provider (module specifiers excluded). */
function providerLiterals(fileName: string, text: string): string[] {
    const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true), found = new Set<string>();
    const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
        if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isRegularExpressionLiteral(node)) && providers.some(p => mentions(node.text, p))) found.add(node.text);
        ts.forEachChild(node, visit);
    };
    visit(source);
    return [...found].sort();
}
const imports = (file: string) => {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    return source.statements.filter((s): s is ts.ImportDeclaration | ts.ExportDeclaration => (ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) && !!s.moduleSpecifier && !(ts.isImportDeclaration(s) ? s.importClause?.isTypeOnly : s.isTypeOnly)).map(s => (s.moduleSpecifier as ts.StringLiteral).text);
};

test('ownership table matches the provider enumeration, modules, origins and test namespaces', () => {
    assert.deepEqual(Object.keys(table.providers), [...providers]);
    for (const provider of providers) {
        const row = table.providers[provider], m = modules[provider];
        assert.equal(m.provider, provider);
        assert.ok(fs.existsSync(path.join(extension, row.module)), row.module);
        assert.equal(row.pageOrigin, origins[provider]);
        assert.deepEqual(row.fetchOrigins, [...m.fetchOrigins]);
        assert.equal(row.tests, `test/connector-${provider}-*.test.ts`);
        assert.equal(row.fixtures, `test/fixtures/${provider}/`);
        assert.equal(row.documentModule, `src/hotel/connector/primitives/document/${provider}.ts`);
        assert.ok(fs.existsSync(path.join(extension, row.documentModule)), row.documentModule);
        assert.equal(row.captureModule, `src/hotel/connector/primitives/capture/${provider}.ts`);
        assert.ok(fs.existsSync(path.join(extension, row.captureModule)), row.captureModule);
        // N1d: a provider's own network observer is a second capture-lane file.
        if (row.networkModule !== undefined) { assert.equal(row.networkModule, `src/hotel/connector/primitives/capture/${provider}-login.ts`); assert.ok(fs.existsSync(path.join(extension, row.networkModule)), row.networkModule); }
    }
    const tests = fs.readdirSync(path.join(extension, 'test')).filter(f => f.endsWith('.test.ts'));
    assert.deepEqual(tests.filter(f => providers.some(p => f.startsWith(`hotel-connector-${p}-`))), [], 'provider connector tests live under connector-<provider>-*');
});

test('every registered ID, origin and route belongs to the provider module that defines it', () => {
    for (const provider of providers) {
        const m = modules[provider] as ProviderModule;
        for (const name of keyedTables) for (const id of Object.keys(m[name])) assert.ok(ownsId(provider, id), `${provider}.${name}: ${id}`);
        for (const name of urlTables) for (const id of Object.keys(m.url[name])) assert.ok(ownsId(provider, id), `${provider}.url.${name}: ${id}`);
        for (const route of [...m.url.observedRoutes, ...Object.keys(m.url.presentation), ...Object.keys(m.url.fragments), ...Object.keys(m.url.observationPaths)]) assert.ok(Object.hasOwn(m.routes, route), route);
        for (const rule of Object.values(m.routes)) assert.equal(rule.provider, provider);
        for (const rule of Object.values(m.endpoints)) { assert.equal(rule.provider, provider); assert.equal(rule.pageOrigin, origins[provider]); assert.ok(m.fetchOrigins.includes(rule.origin), rule.origin); }
        for (const other of providers.filter(p => p !== provider)) for (const origin of modules[other].fetchOrigins) assert.ok(!m.fetchOrigins.includes(origin), `${provider} claims ${origin}`);
        for (const id of m.probeFacts) assert.ok(!providers.some(p => p !== provider && ownsId(p, id)) && !(sharedProbeFacts as readonly string[]).includes(id), id);
        assert.ok(ownsId(provider, m.credentialRecipe.id));
    }
    assertProviderOwnership(modules);
});

test('assemblers export exactly the union of the provider modules', () => {
    const union = (select: (m: ProviderModule) => object) => providers.flatMap(p => Object.keys(select(modules[p])));
    assert.deepEqual(Object.keys(registry.routeClasses), union(m => m.routes));
    assert.deepEqual(Object.keys(registry.authorities), union(m => m.authorities));
    assert.deepEqual(Object.keys(registry.endpoints), union(m => m.endpoints));
    assert.deepEqual(Object.keys(registry.sdkOperations), union(m => m.sdkOperations));
    assert.deepEqual(Object.keys(registry.identityPaths), union(m => m.identityPaths));
    assert.deepEqual(Object.keys(registry.privatePairs), union(m => m.privatePairs));
    assert.deepEqual(Object.keys(readDocuments), union(m => m.readDocuments));
    assert.deepEqual(Object.keys(urlNavigationRecipes), union(m => m.url.navigationRecipes));
    assert.deepEqual(Object.keys(urlComparisonRecipes), union(m => m.url.comparisonRecipes));
    assert.deepEqual(Object.keys(urlTransformRecipes), union(m => m.url.transformRecipes));
    assert.deepEqual(Object.keys(urlObserveSources), union(m => m.url.observeSources));
    assert.deepEqual(Object.keys(urlPresentation), union(m => m.url.presentation));
    assert.deepEqual(registry.probeFacts, [...sharedProbeFacts, ...providers.flatMap(p => modules[p].probeFacts)]);
    for (const [id, owner] of Object.entries(registry.wireOwnership.probeFacts)) assert.ok(modules[owner].probeFacts.includes(id));
    for (const provider of providers) assert.equal(registry.credentialRecipes[provider], modules[provider].credentialRecipe);
});

const routeRule = (provider: Provider) => ({provider, path: '^/$', query: []});
const seeded: [string, (m: {[P in Provider]: ProviderModule}) => void, string][] = [
    ['the same __proto__ probe fact in two providers', m => { m.hilton = {...m.hilton, probeFacts: ['__proto__']}; m.ihg = {...m.ihg, probeFacts: [...m.ihg.probeFacts, '__proto__']}; }, 'reserved ID'],
    ['an Object.prototype name as a predicate', m => { m.marriott = {...m.marriott, predicates: {...m.marriott.predicates, constructor: 'inherited'}}; }, 'reserved ID'],
    ['a table whose prototype carries IDs', m => { m.hilton = {...m.hilton, routes: Object.assign(Object.create({'hilton.inherited': routeRule('hilton')}), m.hilton.routes)}; }, 'plain table'],
    ['another provider\'s route ID', m => { m.ihg = {...m.ihg, routes: {...m.ihg.routes, 'hilton.extra': routeRule('ihg')}}; }, 'provider prefix'],
    ['an unprefixed route ID', m => { m.hilton = {...m.hilton, routes: {...m.hilton.routes, 'extra': routeRule('hilton')}}; }, 'provider prefix'],
    ['a route whose provider field names another provider', m => { m.hilton = {...m.hilton, routes: {...m.hilton.routes, 'hilton.extra': routeRule('marriott')}}; }, 'provider field'],
    ['a duplicate unprefixed predicate', m => { m.marriott = {...m.marriott, predicates: {...m.marriott.predicates, 'outside-form': 'copy'}}; }, 'disjoint IDs'],
    ['a provider probe fact shadowing a shared fact', m => { m.ihg = {...m.ihg, probeFacts: [...m.ihg.probeFacts, 'document.ready']}; }, 'disjoint IDs'],
    ['another provider\'s probe fact', m => { m.hilton = {...m.hilton, probeFacts: ['ihg.header']}; }, 'provider prefix'],
];
const crossSeeded: [string, (m: {[P in Provider]: ProviderModule}) => void, string][] = [
    ['another provider\'s prefixed fact on an endpoint', m => { m.hilton = {...m.hilton, endpoints: {...m.hilton.endpoints, 'hilton.catalog': {...m.hilton.endpoints['hilton.catalog']!, facts: [...m.hilton.endpoints['hilton.catalog']!.facts, 'ihg.header']}}}; }, 'fact ownership'],
    ['another provider\'s unprefixed restricted fact on an endpoint', m => { m.hilton = {...m.hilton, endpoints: {...m.hilton.endpoints, 'hilton.catalog': {...m.hilton.endpoints['hilton.catalog']!, facts: [...m.hilton.endpoints['hilton.catalog']!.facts, 'navigation.response-status']}}}; }, 'fact ownership'],
    ['another provider\'s fact on an SDK recipe', m => { m.ihg = {...m.ihg, sdkOperations: {...m.ihg.sdkOperations, 'ihg.account': {...m.ihg.sdkOperations['ihg.account']!, facts: [...m.ihg.sdkOperations['ihg.account']!.facts, 'marriott.rate-hint']}}}; }, 'fact ownership'],
    ['another provider\'s fact on a structured attribute', m => { m.marriott = {...m.marriott, structuredAttributes: {'marriott.property': {...m.marriott.structuredAttributes['marriott.property']!, facts: ['ihg.header']}}}; }, 'fact ownership'],
    ['an identity whose embedded ID is another provider\'s', m => { m.hilton = {...m.hilton, identityPaths: {...m.hilton.identityPaths, 'hilton.guest': {...m.hilton.identityPaths['hilton.guest']!, id: 'ihg.uid'}}}; }, 'embedded ID'],
    ['an identity whose embedded ID differs from its key', m => { m.hilton = {...m.hilton, identityPaths: {...m.hilton.identityPaths, 'hilton.guest': {...m.hilton.identityPaths['hilton.guest']!, id: 'hilton.other'}}}; }, 'embedded ID'],
    ['a nested private-pair source naming another provider\'s ID', m => { m.hilton = {...m.hilton, privatePairs: {...m.hilton.privatePairs, 'hilton.guest-id': {...m.hilton.privatePairs['hilton.guest-id']!, source: {...m.hilton.privatePairs['hilton.guest-id']!.source, id: 'marriott.session'}}}}; }, 'foreign ID'],
    ['a nested key carrying another provider\'s ID', m => { m.hilton = {...m.hilton, endpoints: {...m.hilton.endpoints, 'hilton.catalog': {...m.hilton.endpoints['hilton.catalog']!, fixedQuery: {'ihg.operation': 'x'}}}}; }, 'foreign ID'],
    ['nested text naming another provider\'s origin', m => { m.marriott = {...m.marriott, readReacquisition: {'marriott-named-room-read-only': {...m.marriott.readReacquisition['marriott-named-room-read-only']!, purpose: 'reads https://www.hilton.com'}}}; }, 'origin ownership'],
    ['an authority on another provider\'s route', m => { m.marriott = {...m.marriott, authorities: {...m.marriott.authorities, 'marriott.catalog': {...m.marriott.authorities['marriott.catalog']!, routes: ['ihg.home']}}}; }, 'route ownership'],
    ['an authority without the mandatory exclusions', m => { m.ihg = {...m.ihg, authorities: {'ihg.sign-in-entry': {...m.ihg.authorities['ihg.sign-in-entry']!, exclusions: []}}}; }, 'mandatory exclusions'],
    ['an authority predicate the module does not define', m => { m.ihg = {...m.ihg, authorities: {'ihg.sign-in-entry': {...m.ihg.authorities['ihg.sign-in-entry']!, predicates: [...m.ihg.authorities['ihg.sign-in-entry']!.predicates, 'public-hotel-search-region']}}}; }, 'registered predicates'],
    ['an endpoint fetching another provider\'s origin', m => { m.hilton = {...m.hilton, endpoints: {...m.hilton.endpoints, 'hilton.catalog': {...m.hilton.endpoints['hilton.catalog']!, origin: 'https://apis.ihg.com'}}}; }, 'origin ownership'],
    ['an endpoint pinned to another provider\'s page', m => { m.hilton = {...m.hilton, endpoints: {...m.hilton.endpoints, 'hilton.catalog': {...m.hilton.endpoints['hilton.catalog']!, pageOrigin: origins.marriott}}}; }, 'page origin ownership'],
    ['a fetch origin claimed by two providers', m => { m.marriott = {...m.marriott, fetchOrigins: [...m.marriott.fetchOrigins, 'https://apis.ihg.com']}; }, 'origin ownership'],
    ['a fetch origin that is another provider\'s page', m => { m.hilton = {...m.hilton, fetchOrigins: [...m.hilton.fetchOrigins, origins.marriott]}; }, 'origin ownership'],
    ['an endpoint deriving another provider\'s identity', m => { m.hilton = {...m.hilton, endpoints: {...m.hilton.endpoints, 'hilton.catalog': {...m.hilton.endpoints['hilton.catalog']!, identities: ['ihg.uid']}}}; }, 'identity ownership'],
    ['a private pair into another provider\'s endpoint', m => { m.hilton = {...m.hilton, privatePairs: {...m.hilton.privatePairs, 'hilton.guest-id': {...m.hilton.privatePairs['hilton.guest-id']!, sink: {endpoint: 'ihg.catalog', paths: ['variables.guestId']}}}}; }, 'endpoint ownership'],
    ['a continuation into another provider\'s endpoint', m => { m.ihg = {...m.ihg, configurationContinuations: {'ihg.destinations-catalog': {...m.ihg.configurationContinuations['ihg.destinations-catalog']!, sink: 'marriott.session'}}}; }, 'endpoint ownership'],
    ['a URL recipe navigating to another provider\'s route', m => { m.ihg = {...m.ihg, url: {...m.ihg.url, navigationRecipes: {'ihg.redirect-results': {provider: 'ihg', source: 'ihg.redirect', route: 'marriott.search'}}}}; }, 'route ownership'],
    ['an observed route the module does not own', m => { m.hilton = {...m.hilton, url: {...m.hilton.url, observedRoutes: ['marriott.search']}}; }, 'route ownership'],
    ['a credential recipe on another provider\'s route', m => { m.marriott = {...m.marriott, credentialRecipe: {...m.marriott.credentialRecipe, routes: ['hilton.login']}}; }, 'route ownership'],
    ['a public-value guard for another provider\'s source', m => { m.hilton = {...m.hilton, publicValueRules: {...m.hilton.publicValueRules, 'marriott.catalog': () => true}}; }, 'owned reference'],
    ['request metadata naming another provider\'s origin', m => { m.hilton = {...m.hilton, requestMetadata: {...m.hilton.requestMetadata, endpointMustEqual: 'https://apis.ihg.com/'}}; }, 'origin ownership'],
];

test('assembly fails closed on seeded ownership violations', () => {
    const fresh = () => ({...modules}) as {[P in Provider]: ProviderModule};
    for (const [label, seed, rule] of seeded) {
        const m = fresh(); seed(m);
        const tables = (select: (x: ProviderModule) => object) => ({hilton: select(m.hilton), ihg: select(m.ihg), marriott: select(m.marriott)});
        assert.throws(() => {
            assemble('routes', tables(x => x.routes));
            assemble('predicates', tables(x => x.predicates), {prefixed: false, shared: ['top-frame', 'owned-current-document', 'visible-connected']});
            assembleList('probeFacts', {hilton: m.hilton.probeFacts, ihg: m.ihg.probeFacts, marriott: m.marriott.probeFacts}, {prefixed: false, shared: sharedProbeFacts});
        }, (error: unknown) => error instanceof RegistryOwnershipError && error.rule === rule, label);
    }
    for (const [label, seed, rule] of crossSeeded) {
        const m = fresh(); seed(m);
        assert.throws(() => assertProviderOwnership(m as ProviderModules), (error: unknown) => error instanceof RegistryOwnershipError && error.rule === rule, label);
    }
    assert.doesNotThrow(() => assertProviderOwnership(fresh() as ProviderModules));
});

test('provider modules name no other provider and import only the shared core', () => {
    for (const provider of providers) {
        const file = path.join(extension, table.providers[provider].module), text = fs.readFileSync(file, 'utf8');
        const foreign = providerLiterals(file, text).filter(l => providers.some(p => p !== provider && mentions(l, p)));
        assert.deepEqual(foreign, [], provider);
        assert.deepEqual(imports(file).filter(s => !['../schema.js', '../policy-schema.js', '../graphql-policy.js', './shared.js'].includes(s)), [], provider);
        // A seeded foreign literal is detected.
        assert.ok(providerLiterals(file, text + `\nconst seeded = '${providers.find(p => p !== provider)}.home';`).some(l => !mentions(l, provider)));
    }
    assert.deepEqual(imports(path.join(connector, 'registry/shared.ts')), ['../schema.js', '../policy-schema.js', '../graphql-policy.js']);
    // Assemblers form no runtime cycle: url-policy reads security-registry, never the reverse.
    assert.ok(!imports(path.join(connector, 'security-registry.ts')).includes('./url-policy.js'));
    assert.ok(!imports(path.join(connector, 'graphql-registry.ts')).some(s => ['./security-registry.js', './url-policy.js'].includes(s)));
});

test('core files gain no provider-specific literals', () => {
    for (const [group, files] of Object.entries({core: table.core.files, pendingSplit: table.pendingSplit.files})) for (const [file, allowed] of Object.entries(files)) {
        const text = fs.readFileSync(path.join(extension, file), 'utf8');
        assert.deepEqual(providerLiterals(file, text), [...allowed].sort(), `${group} ${file}: update the ownership table only with the matching ownership change`);
        assert.ok(providerLiterals(file, text + "\nconst seeded = 'hilton.seeded-route';").includes('hilton.seeded-route'), 'seeded literal is detected in ' + file);
    }
    const listed = new Set([...Object.keys(table.core.files), ...Object.keys(table.pendingSplit.files)]);
    for (const file of fs.readdirSync(connector).filter(f => f.endsWith('.ts')).map(f => 'src/hotel/connector/' + f)) if (!['src/hotel/connector/pairing.ts'].includes(file)) assert.ok(listed.has(file), 'unlisted core file ' + file);
    for (const file of fs.readdirSync(path.join(connector, 'primitives')).filter(f => f.endsWith('.ts'))) assert.ok(listed.has('src/hotel/connector/primitives/' + file), 'unlisted primitive ' + file);
    // C1b-3/C1b-4: provider primitive lanes live in primitives/<kind>/<provider>.ts and are
    // recorded as the provider row's <kind>Module; generated/ is build output.
    for (const kind of fs.readdirSync(path.join(connector, 'primitives'), {withFileTypes: true}).filter(d => d.isDirectory() && d.name !== 'generated').map(d => d.name))
        for (const file of fs.readdirSync(path.join(connector, 'primitives', kind)))
            assert.ok(providers.some(p => [(table.providers[p] as unknown as Record<string, string>)[`${kind}Module`], ...(kind === 'capture' ? [table.providers[p].networkModule] : [])].includes(`src/hotel/connector/primitives/${kind}/${file}`)), `unlisted provider primitive ${kind}/${file}`);
});

/** Map §4.3 provider selectors/paths that must live only in provider primitive modules. */
const providerSelectors = ['.property-card', 'a.login-signin', 'input-text-Destination', 'data-marsha', 'useRewardsPoints', 'Showwithtaxesandfees', '.shop-pagination', 'rewardsclub', '/hotels/us/en/', '/sign-in.mi', '/search/findHotels.mi', '/reservation/rateListMenu.mi', '/search/availabilityCalendar.mi'];
/** Literal route paths of every registered route (regex escapes removed; patterns with alternation skipped). */
const routePaths = () => Object.values(registry.routeClasses).map(r => r.path.replace(/^\^|\$$/g, '').replace(/\\\./g, '.')).filter(p => p.length > 1 && !/[()[\]|?*+]/.test(p));

test('provider document modules name no other provider and carry only type imports; core primitives carry no provider route path or selector', () => {
    for (const provider of providers) {
        const file = path.join(extension, table.providers[provider].documentModule), text = fs.readFileSync(file, 'utf8');
        assert.deepEqual(providerLiterals(file, text).filter(l => providers.some(p => p !== provider && mentions(l, p))), [], provider);
        assert.deepEqual(imports(file), [], `${provider}: runtime imports would become free identifiers`);
    }
    assert.ok(routePaths().includes('/search/findHotels.mi') && routePaths().includes('/hotels/us/en/reservation'), routePaths().join(','));
    for (const file of Object.keys(table.core.files).filter(f => f.startsWith('src/hotel/connector/primitives/'))) {
        const text = fs.readFileSync(path.join(extension, file), 'utf8');
        for (const needle of [...routePaths(), ...providerSelectors]) assert.ok(!text.includes(needle), `${file} contains provider path/selector ${needle}`);
    }
    // Seeded: a provider path in a core primitive is detected.
    assert.ok(routePaths().some(needle => ('const x = "/search/findHotels.mi";').includes(needle)));
});

test('provider capture modules name no other provider and carry only type imports; capture core files carry no provider route, selector or page global', () => {
    for (const provider of providers) for (const module of [table.providers[provider].captureModule, ...(table.providers[provider].networkModule ? [table.providers[provider].networkModule!] : [])]) {
        const file = path.join(extension, module), text = fs.readFileSync(file, 'utf8');
        assert.deepEqual(providerLiterals(file, text).filter(l => providers.some(p => p !== provider && mentions(l, p))), [], provider);
        assert.deepEqual(imports(file), [], `${provider}: runtime imports would become free identifiers`);
    }
    // Registered literal route paths (regex escapes removed; patterns with alternation skipped), the
    // map 4.3 sign-in selectors and the provider page globals/cookies/paths the capture lanes read.
    const routes = Object.values(registry.routeClasses).map(r => r.path.replace(/^\^|\$$/g, '').replace(/\\\./g, '.')).filter(p => p.length > 1 && !/[()[\]|?*+]/.test(p));
    assert.ok(routes.includes('/hotels/us/en/reservation'), routes.join(','));
    const needles = [...routes, 'a.login-signin', 'a.login-signout', '/en/hilton-honors/login/', 'webGuestMetadata', 'ohwCacheId', 'authClient', 'guestInfoPromise', 'gigya', 'IHG_Page', 'APIGEE_', '__ENV'];
    for (const file of ['capture-core.ts', 'capture-page.ts', 'network-page.ts'].map(f => `src/hotel/connector/primitives/${f}`)) {
        assert.ok(Object.hasOwn(table.core.files, file), `${file} is a core file`);
        const text = fs.readFileSync(path.join(extension, file), 'utf8');
        for (const needle of needles) assert.ok(!text.includes(needle), `${file} contains provider route/selector/global ${needle}`);
    }
    assert.ok(needles.some(needle => 'const x = window.gigya;'.includes(needle)), 'a seeded provider global is detected');
    // The capture core imports types only; the facades re-export the generated dispatcher and the lane observer.
    assert.deepEqual(imports(path.join(connector, 'primitives/capture-core.ts')), []);
    assert.deepEqual(imports(path.join(connector, 'primitives/capture-page.ts')), ['./generated/injections.mjs']);
    assert.deepEqual(imports(path.join(connector, 'primitives/network-page.ts')), ['./capture/hilton.js']);
});

test('contract provider lookups refuse missing or foreign owners', async () => {
    const c = await import('../src/hotel/connector/contract.js');
    const {owner, id, handle} = await import('./fixtures/hotel-connector-wire.js');
    const binding = {resource: handle('retained-resource'), installationId: id, epoch: owner.epoch, provider: 'ihg', purpose: 'ihg-anchor', state: 'retained', continuityProven: true, previousLeaseEnded: true} as unknown as Parameters<typeof c.retainedResourceAdmissible>[0];
    assert.equal(c.retainedResourceAdmissible(binding, id, owner.epoch), true);
    for (const change of [{provider: undefined, purpose: undefined}, {provider: undefined, purpose: 'unregistered'}, {provider: 'marriott'}, {purpose: 'constructor', provider: undefined}]) assert.equal(c.retainedResourceAdmissible({...binding, ...change} as typeof binding, id, owner.epoch), false, JSON.stringify(change));
    const ctx = (method: keyof typeof c.methods, provider: Provider) => ({capabilities: c.connectorCapabilities, provider, now: 10000, operationDeadline: 1000000, owner, lane: c.methods[method].lane, lease: c.methods[method].lease});
    const command = (method: keyof typeof c.methods, params: unknown) => ({protocol: 1, requestId: id, owner, method, deadline: 1000000, params});
    for (const [fact, provider] of Object.entries(registry.wireOwnership.probeFacts)) for (const other of providers) {
        const result = c.validateCommand(command('document.probe', {document: handle('document'), facts: [fact], ...(registry.wireOwnership.contextProbeFacts.includes(fact) ? {context: {destination: 'Miami', checkIn: '2026-11-01', checkOut: '2026-11-03', adults: 2}} : {})}), ctx('document.probe', other));
        if (other === provider) assert.equal(result.ok, true, fact); else assert.deepEqual(result, {ok: false, code: other === 'marriott' || !registry.wireOwnership.contextProbeFacts.includes(fact) ? 'unauthorized-origin' : 'unauthorized-action'}, fact + ' ' + other);
    }
    for (const [source, rule] of Object.entries(urlObserveSources)) for (const other of providers.filter(p => p !== rule.provider)) assert.deepEqual(c.validateCommand(command('url.observe', {document: handle('document'), source, ...(source === 'ihg.redirect' ? {result: handle('private-result')} : {node: handle('node')})}), ctx('url.observe', other)), {ok: false, code: 'unauthorized-action'});
});

/** Seeds the real provider module objects in a fresh process, then loads the
 * production assemblers exactly as the connector does. */
function loadSeeded(seed: string): string {
    const root = path.resolve('.'), mod = (f: string) => JSON.stringify(path.join(connector, f));
    const script = `const {hilton} = await import(${mod('registry/hilton.ts')}); const {ihg} = await import(${mod('registry/ihg.ts')}); const {marriott} = await import(${mod('registry/marriott.ts')});
${seed}
try { await import(${mod('security-registry.ts')}); await import(${mod('graphql-registry.ts')}); await import(${mod('url-policy.ts')}); console.log('loaded'); }
catch (error) { console.log(error?.name === 'RegistryOwnershipError' || error?.constructor?.name === 'RegistryOwnershipError' ? 'refused:' + error.rule : 'error:' + error); }`;
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {cwd: root, encoding: 'utf8', timeout: 60000});
    return (run.stdout.trim().split('\n').pop() ?? '') || 'stderr:' + run.stderr.slice(0, 400);
}
export const productionSeeds: [string, string, string][] = [
    ['unmodified modules', '', 'loaded'],
    ['__proto__ probe fact registered by two providers', "hilton.probeFacts = ['__proto__']; ihg.probeFacts = [...ihg.probeFacts, '__proto__'];", 'refused:reserved ID'],
    ['foreign fact on a Hilton endpoint', "hilton.endpoints['hilton.catalog'] = {...hilton.endpoints['hilton.catalog'], facts: [...hilton.endpoints['hilton.catalog'].facts, 'ihg.header']};", 'refused:fact ownership'],
    ['foreign unprefixed fact on a Hilton SDK recipe', "hilton.sdkOperations['hilton.session'] = {...hilton.sdkOperations['hilton.session'], facts: [...hilton.sdkOperations['hilton.session'].facts, 'navigation.response-status']};", 'refused:fact ownership'],
    ['Hilton identity with an IHG embedded ID', "hilton.identityPaths['hilton.guest'] = {...hilton.identityPaths['hilton.guest'], id: 'ihg.uid'};", 'refused:embedded ID'],
    ['nested foreign ID in a Hilton private pair', "hilton.privatePairs['hilton.guest-id'] = {...hilton.privatePairs['hilton.guest-id'], source: {...hilton.privatePairs['hilton.guest-id'].source, id: 'marriott.session'}};", 'refused:foreign ID'],
    ['Object.prototype name as a Marriott predicate', "marriott.predicates.constructor = 'inherited';", 'refused:reserved ID'],
];
test('the production assemblers refuse seeded provider modules', () => {
    for (const [label, seed, expected] of productionSeeds) assert.equal(loadSeeded(seed), expected, label);
});
