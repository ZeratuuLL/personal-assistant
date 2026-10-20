import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const skill=fs.readFileSync('skills/hotel-search/SKILL.md','utf8');

test('hotel skill documents distance caps and profile-bound Hilton cache reuse',()=>{
 assert.match(skill,/IHG and Hilton allow at most 100 mi \(160\.9344 km\); Marriott\s+allows at most 50 mi \(80\.4672 km\)/);
 assert.match(skill,/profile-bound quotes for 15 minutes/);
 assert.match(skill,/Switching Hilton accounts in the same Chrome profile\s+during that window can reuse the previous account's quotes/);
 assert.doesNotMatch(skill,/account-bound quotes/);
});

test('hotel connector setup and restore documentation matches automatic Chrome opening with manual fallback',()=>{
 assert.match(skill,/On macOS it opens its reload and installation\s+pages in Chrome when possible/);
 assert.match(skill,/restoring a 1\.0\s+backup opens its reload page when possible, falls back to asking for a manual\s+reload/);
 assert.doesNotMatch(skill,/It never opens Chrome|backup asks you to reload the extension/);
});

test('the credential accessor packaging link targets the existing heading',()=>{
 assert.match(skill,/packages\/credential-accessor\/README\.md#packaging-and-installation/);
 const readme=fs.readFileSync('packages/credential-accessor/README.md','utf8');
 assert.match(readme,/^## Packaging and installation$/m);
});
