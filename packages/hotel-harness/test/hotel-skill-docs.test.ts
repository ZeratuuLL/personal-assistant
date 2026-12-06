import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// The assistant's hotel skill describes the typed `hotel` task tool; the operator utilities
// (connector installation, credential setup) are documented for developers in the package guides.
const skill=fs.readFileSync('skills/hotel-search/SKILL.md','utf8');
const definition=JSON.parse(fs.readFileSync('packages/domain_api/definitions/hotel.json','utf8')) as {tool:string;selector:string;fields:Record<string,{properties?:Record<string,unknown>;items?:{properties?:Record<string,unknown>}}>;operations:Record<string,unknown>;errors:Record<string,string>};
const operatorGuide='packages/hotel-harness/README.md';
const guide=fs.readFileSync(operatorGuide,'utf8');
const accessorGuide='packages/credential-accessor/README.md';

test('hotel skill documents the tool, its four views, every provider, the one cache and no retired path',()=>{
 assert.match(skill,/Use the registered `hotel` tool\./);
 assert.equal(definition.tool,'hotel');
 // The numbered list names exactly the views the tool declares, each once.
 const listed=[...skill.matchAll(/^\d+\. `([a-z_]+)` /gm)].map(match=>match[1]);
 assert.deepEqual(listed,['hotels','details','rates','points']);
 assert.deepEqual([...listed].sort(),Object.keys(definition.operations).sort());
 // Every name the skill writes as code is one the tool declares: the tool, a view, a field, a
 // property of a field, or an error code.
 const nested=Object.values(definition.fields).flatMap(field=>[...Object.keys(field.properties??{}),...Object.keys(field.items?.properties??{})]);
 const declared=new Set([definition.tool,...Object.keys(definition.operations),...Object.keys(definition.fields),...nested,...Object.keys(definition.errors)]);
 const written=[...skill.matchAll(/`([^`]+)`/g)].map(match=>match[1]!.split(':')[0]!.trim());
 assert.ok(written.length>=10);
 for(const name of written)assert.ok(declared.has(name),`the skill names \`${name}\`, which the hotel tool does not declare`);
 for(const needed of ['accounts','query','verify','fresh','page_timeout_seconds','LOGIN_TIMEOUT'])assert.ok(written.includes(needed),needed);
 assert.match(skill,/Supported chains are IHG, Hilton and Marriott\./);
 assert.match(skill,/identical complete request can return its saved result for 60 minutes/);
 assert.match(skill,/Points are always live\./);
 // No command line and no retired path.
 assert.doesNotMatch(skill,/npm run|bin\/|run_cli|--[a-z]|layered (?:search|open|rooms|points)|LAYER_UNAVAILABLE|temporarily unavailable|hotel -- compare/);
});

test('hotel connector installation and restore are documented for operators, not in the assistant skill',()=>{
 // The skill leaves installation to the backend and its operator.
 assert.match(skill,/Do not start separate authentication,\s+installation or diagnostic operations\./);
 assert.doesNotMatch(skill,/hotel-connector|restore-backup|chrome:\/\/extensions/);
 // The operator guide names the deliberate commands, the rollback and the continuation after a Chrome step.
 assert.match(guide,/deliberate `npm run hotel-connector -- install\|upgrade` command/);
 assert.match(guide,/`restore-backup` rolls back\./);
 assert.match(guide,/When the installer returns exit 3 with a `Run again:` continuation for loading or\s+reloading the extension, complete that Chrome step first\./);
 assert.match(guide,/There is one installation per device, and tool runs never pair\./);
 assert.doesNotMatch(guide+skill,/It never opens Chrome|backup asks you to reload the extension/);
 // Automatic Chrome opening with its manual fallback is stated by the command's own help.
 const help=fs.readFileSync('packages/hotel-harness/src/connector-install.ts','utf8');
 assert.match(help,/On macOS it opens the reload and installation pages in Chrome itself; if that\nfails \(or the running build has no reload page\) it prints what to do and waits\./);
 assert.match(help,/Without a terminal it does not wait: it prints what to do and a "Run again:" line\nand ends with exit status 3\./);
});

/** Markdown headings as GitHub anchors. */
const anchors=(text:string)=>new Set([...text.matchAll(/^#{1,6} (.+)$/gm)].map(match=>match[1]!.trim().toLowerCase().replace(/[^a-z0-9 _-]/g,'').replace(/ /g,'-')));

test('the credential accessor links of the hotel operator guide resolve, and its packaging and upgrade sections exist',()=>{
 const links=[...guide.matchAll(/\]\(([^)\s]+)\)/g)].map(match=>match[1]!).filter(target=>!/^[a-z]+:|^#/.test(target));
 const accessor=links.filter(target=>target.includes('credential-accessor/'));
 assert.ok(accessor.length>=2,'the operator guide links the shared accessor for Keychain access and credential setup');
 for(const target of links){
  const [file,anchor]=target.split('#') as [string,string|undefined];
  const resolved=path.join(path.dirname(operatorGuide),file);
  assert.ok(fs.existsSync(resolved),`${target} does not exist`);
  if(anchor)assert.ok(anchors(fs.readFileSync(resolved,'utf8')).has(anchor),`${target}: no such heading`);
 }
 for(const target of accessor)assert.equal(path.normalize(path.join(path.dirname(operatorGuide),target.split('#')[0]!)),accessorGuide);
 // The sections the hotel error texts send the owner to.
 const readme=fs.readFileSync(accessorGuide,'utf8');
 assert.match(readme,/^## Packaging and installation$/m);
 assert.match(readme,/^### Deliberate native upgrade$/m);
 assert.ok(anchors(readme).has('packaging-and-installation'));
 const errors=fs.readFileSync('packages/hotel-harness/src/errors.ts','utf8');
 const cited=[...errors.matchAll(/packages\/[a-z-]+\/README\.md/g)].map(match=>match[0]);
 assert.ok(cited.includes(accessorGuide));
 for(const file of cited)assert.ok(fs.existsSync(file),`${file}, cited by a hotel error text, does not exist`);
});
