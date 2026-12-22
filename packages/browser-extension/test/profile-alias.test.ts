import test from 'node:test';
import assert from 'node:assert/strict';
import {validProfile} from '../src/protocol.js';


test('a profile alias is name segments joined by single dots, 32 characters at most',()=>{
 const longest='a'.repeat(15)+'.'+'b'.repeat(16);
 for(const profile of ['a','-','default','fixture','lifeng_wei','abc-123','a'.repeat(32),'lifeng.wei','a.b-c.d_e',longest])assert.equal(validProfile(profile),true,profile);
 for(const profile of ['','.','..','.a','a.','a..b','../x','a/b','a b','A','a.B','a.ä','a\u0000b','a\n','lifeng.wei\n','\nlifeng.wei','a'.repeat(33),'a'+longest,null,undefined,7,['a']])
  assert.equal(validProfile(profile),false,JSON.stringify(profile));
});
