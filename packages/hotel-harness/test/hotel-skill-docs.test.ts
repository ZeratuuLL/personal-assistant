import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const skill=fs.readFileSync('skills/hotel-search/SKILL.md','utf8');

test('hotel skill documents the commands, every provider, the one cache and no retired path',()=>{
 for(const command of ['search','open','rooms','points'])assert.match(skill,new RegExp(`npm run hotel -- ${command} --source`));
 assert.match(skill,/Providers: `ihg`, `hilton` and `marriott`\./);
 assert.match(skill,/identical command within 60 minutes is answered from the cache/);
 assert.doesNotMatch(skill,/layered (?:search|open|rooms|points)|LAYER_UNAVAILABLE|temporarily unavailable|npm run hotel -- compare|--all-rates/);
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
