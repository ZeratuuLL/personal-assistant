import {bounds, type CapturedObservationPolicy, type Handle, type Results} from '../contract.js';
import {type DataPath, type Projection, publicPathAllowed, structuralPathAllowed} from '../policy-schema.js';
import {canonicalTextPaths, identityPaths, projectionFacts, projectionGuards, publicValueAllowed, type EndpointId, type SdkOperation} from '../security-registry.js';
import {urlObserveSources} from '../url-policy.js';
import type {ProjectionHelpers, UrlObserveSourceRule} from '../registry/shared.js';
import {type ReadDocument} from '../graphql-policy.js';
import {atPath, own, publicValue, PrimitiveError} from './common.js';
import {jsonBytes} from '../schema.js';
import {capturedIdentityProof} from '../../proof.js';

export type Observation = Results<'fetch.read'>;
export interface CapturedRead {
    /** Private connector-internal data. Never use as a wire result. */
    value: unknown;
    href?: string; // Private same-Document URL observation; never projected.
    before?: unknown;
    after?: unknown;
    /** Only the registered single IHG destinations→catalog continuation. */
    configuration?: {endpoint:string;key:string;brand:string;language:string;country:string;locale:string};
    configurationExpiresAt?: number;
    /** Exact private values actually used by the fixed request recipe. */
    privateRequestValues?: string[];
    facts: Observation['facts'];
    complete: boolean;
    limit: Observation['limit'];
    capturedAt: number;
    bytes: number;
}
export interface ProjectionPolicy {
    source: EndpointId | SdkOperation;
    projection: Projection;
    identities: readonly string[];
    facts: readonly string[];
    graph?: ReadDocument;
    publicPaths?: DataPath[];
}
interface Leaf {path: DataPath; responsePath: DataPath; value: unknown}

/** Visits only registered paths, never arbitrary keys from account objects. Arrays
 * are bounded even when an empty/invalid element produces no public cell. */
function registeredLeaves(value: unknown, paths: readonly string[], graph: ReadDocument | undefined) {
    const leaves: Leaf[] = [], structure: Observation['structure'] = [], seen = new Set<string>();
    let visits = 0, exhausted = false, structureBytes = 0;
    const shape = (v: unknown): Observation['structure'][number]['kind'] => v === undefined ? 'absent' : v === null ? 'null' : Array.isArray(v) ? 'array' : ['string', 'number', 'boolean', 'object'].includes(typeof v) ? typeof v as 'string' | 'number' | 'boolean' | 'object' : 'other';
    const put = (v: unknown, path: DataPath, responsePath: DataPath) => {
        const key = JSON.stringify(responsePath);
        if (seen.has(key)) return true;
        if (++visits > bounds.domMaxNodes) { exhausted = true; return false; }
        seen.add(key);
        const kind = shape(v), length = Array.isArray(v) ? Math.min(v.length, bounds.domMaxNodes) : undefined;
        if (Array.isArray(v) && v.length > bounds.domMaxNodes) exhausted = true;
        const entry = {path, ...(graph && path.length ? {responsePath} : {}), kind, ...(length === undefined ? {} : {length})};
        structureBytes += jsonBytes(entry) + 1;
        if (structureBytes > bounds.outboundBytes - 1024) throw new PrimitiveError('oversized');
        structure.push(entry);
        return true;
    };
    put(value, [], []);
    for (const registered of paths) {
        const parts = registered.split('.');
        // Several registered aliases can address one canonical path. Preserve each
        // response coordinate, rather than silently overwriting conflicting reads.
        const canonical = parts.filter(p => p !== '*').slice(1).join('.');
        const aliases = graph ? graph.fields.filter(f => f.path === canonical).map(f => ['data', ...f.responsePath.split('.')]) : [parts.filter(p => p !== '*')];
        for (const alias of aliases) {
            const visit = (v: unknown, index: number, path: DataPath, responsePath: DataPath, fieldIndex: number): void => {
                if (exhausted || !put(v, path, responsePath)) return;
                if (index === parts.length) { leaves.push({path, responsePath, value: v}); return; }
                // de7e97e, ihg-public-contract-page list-cap fixtures: an empty
                // offer is one observed object, not dozens of invented absent
                // descendants. Its first missing ancestor proves that branch's
                // absence; retain it without spending the frozen node budget on
                // unreachable paths. Null/malformed ancestors retain their kind.
                if (v === undefined || v === null || typeof v !== 'object') return;
                const part = parts[index]!;
                if (part === '*') {
                    if (!Array.isArray(v)) return;
                    for (let i = 0; i < Math.min(v.length, bounds.domMaxNodes) && !exhausted; i++) visit(own(v, i), index + 1, [...path, i], [...responsePath, i], fieldIndex);
                } else visit(own(v, alias[fieldIndex]!), index + 1, [...path, part], [...responsePath, alias[fieldIndex]!], fieldIndex + 1);
            };
            visit(value, 0, [], [], 0);
        }
    }
    return {leaves, structure, exhausted};
}
/** Core helpers for provider projection hooks. */
const helpers: ProjectionHelpers = {own, atPath, maxNodes: bounds.domMaxNodes, incomplete: () => { throw new PrimitiveError('incomplete'); }};
const lookup = <T>(table: Readonly<Record<string, T>>, source: string): T | undefined => Object.hasOwn(table, source) ? table[source] : undefined;
/** Capture paths read only through url.observe, by capture source: never a public cell. */
const observedOnly = (source: string): string[] => Object.values(urlObserveSources as Readonly<Record<string, UrlObserveSourceRule>>).flatMap(rule => rule.kind === 'captured-result' && rule.endpoint === source ? [rule.path.join('.')] : []);

export async function projectCapture(capture: CapturedRead, policy: ProjectionPolicy, salt: string, result: Handle & {kind: 'private-result'}): Promise<{observation: Observation; policy: CapturedObservationPolicy}> {
    // Capture functions produce a detached, bounded own-data snapshot before this
    // async function is entered. No getter, re-fetch or SDK call is available here.
    const observed = registeredLeaves(capture.value, [...policy.projection.publicPaths, ...policy.projection.privatePaths], policy.graph);
    const identityValues = new Map<string, unknown[]>();
    for (const id of policy.identities) {
        const definition = identityPaths[id as keyof typeof identityPaths];
        if (!definition || !definition.source.split('|').includes(policy.source)) throw new PrimitiveError('unauthorized-projection');
        const values = definition.paths.flatMap(path => {
            const parts = path.split('.');
            if (parts[0] === '$before' || parts[0] === '$after') return [atPath(parts[0] === '$before' ? capture.before : capture.after, parts.slice(1))];
            if (!policy.graph) return [atPath(capture.value, parts)];
            const aliases = policy.graph.fields.filter(field => field.path === parts.slice(1).join('.'));
            return aliases.map(field => atPath(capture.value, ['data', ...field.responsePath.split('.')]));
        });
        identityValues.set(id, values);
    }
    const privateValues = [...identityValues.values()].flat().filter(v => typeof v === 'string' || typeof v === 'number').map(String);
    // Exclusion-only normalization prevents response display cleaning or HTTP
    // header trimming from laundering a private request value into public text.
    privateValues.push(...(capture.privateRequestValues??[]).flatMap(value=>[value,value.replace(/^ +| +$/g,''),value.normalize('NFKC').replace(/\s+/g,' ').trim()]).filter(Boolean));
    for (const leaf of observed.leaves) if (!publicPathAllowed(policy.projection, leaf.path) && (typeof leaf.value === 'string' || typeof leaf.value === 'number')) privateValues.push(String(leaf.value));
    const observation: {-readonly [K in keyof Observation]: Observation[K]} = {result, salt, capturedAt: capture.capturedAt, structure: observed.structure.filter(v => structuralPathAllowed(policy.projection, v.path)),
        public: [], identities: [], facts: capture.facts.filter(f => policy.facts.includes(f.id)), complete: capture.complete && !observed.exhausted, limit: observed.exhausted ? 'nodes' : capture.limit};
    const factHook = lookup(projectionFacts, policy.source);
    if (factHook) observation.facts.push(...factHook({identities: identityValues, before: capture.before}, helpers) as Observation['facts']);
    for (const [id, values] of identityValues) {
        const proof = await capturedIdentityProof(salt, values, identityPaths[id as keyof typeof identityPaths].validation);
        observation.identities.push({id: id as keyof typeof identityPaths, ...proof});
    }
    const exported = new Set<string>();
    let exportBytes = jsonBytes(observation);
    for (const leaf of observed.leaves) {
        if (!publicPathAllowed(policy.projection, leaf.path) || leaf.value === undefined) continue;
        if (policy.publicPaths && !policy.publicPaths.some(path => JSON.stringify(path) === JSON.stringify(leaf.path))) continue;
        if (observedOnly(policy.source).includes(leaf.path.join('.'))) continue; // Read through url.observe only.
        const guard = lookup(projectionGuards, policy.source);
        if (guard && !guard(capture.value, leaf.path, helpers)) continue;
        const rawValue=leaf.value;
        if (typeof rawValue === 'string' && privateValues.some(value=>value.length>0&&rawValue.includes(value))) { observation.complete=false; observation.limit??='bytes'; continue; }
        // Ruling 1: canonicalize registered provider public text only, before
        // privacy validation. Raw and normalized lengths are independently bounded.
        if (lookup(canonicalTextPaths, policy.source)?.includes(leaf.path.map(p=>typeof p==='number'?'*':p).join('.')) && typeof leaf.value === 'string') {
            if (leaf.value.length > policy.projection.maxTextLength) { observation.complete = false; observation.limit ??= 'bytes'; continue; }
            leaf.value = leaf.value.normalize('NFKC').replace(/\s+/g, ' ').trim();
        }
        if (!publicValue(leaf.value, privateValues) || typeof leaf.value === 'string' && leaf.value.length > policy.projection.maxTextLength || !publicValueAllowed(policy.source, leaf.path, leaf.value)) {
            observation.complete = false; observation.limit ??= 'bytes'; continue;
        }
        const key = JSON.stringify(leaf.responsePath);
        if (exported.has(key)) continue;
        if (observation.public.length >= policy.projection.maxEntries) { observation.complete = false; observation.limit = 'rows'; break; }
        exported.add(key);
        const cell = {path: leaf.path, ...(policy.graph ? {responsePath: leaf.responsePath} : {}), value: leaf.value};
        exportBytes += jsonBytes(cell) + 1;
        if (exportBytes > bounds.outboundBytes - 1024) throw new PrimitiveError('oversized');
        observation.public.push(cell);
    }
    // Leave room for the protocol envelope. Executor checks the exact final frame.
    if (jsonBytes(observation) > bounds.outboundBytes - 1024) throw new PrimitiveError('oversized');
    return {observation, policy: {projection: policy.projection, identities: policy.identities, facts: policy.facts, salt, result, observation}};
}
