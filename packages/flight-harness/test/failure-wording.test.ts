// The failure texts a person or the agent reads (the CLI's report, its summary without a source
// and the diagnostic log's explanation) never send anyone to a command this harness no longer has.
// errors.ts keeps its worker-bundled text; diagnostics.ts renders the current wording.
import {scratch} from './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {exitCodes,FlightError,IdentityRequiredError,type ErrorCode} from '../src/errors.js';
import {reportFailure,renderFailure} from '../src/diagnostics.js';

const removed=/auth setup|auth login|login\/setup|initial account setup|explicit login step|profile migrate/i;
const codes=Object.keys(exitCodes) as ErrorCode[];

test('no rendered failure names a removed sign-in or setup command, for any code or source',()=>{
 const root=scratch('failure-wording');
 for(const code of codes){
  assert.doesNotMatch(renderFailure(new FlightError(code)).text,removed,code);
  for(const context of [{},{source:'delta' as const},{source:'alaska' as const,profile:'synthetic',operation:'search'},{source:'expedia' as const,profile:'synthetic',operation:'search'}]){
   const report=reportFailure(new FlightError(code),context,root);
   assert.doesNotMatch(report.text,removed,`${code} ${JSON.stringify(context)}`);
   assert.equal(report.exitCode,exitCodes[code],code);
   // The diagnostic log's explanation is rendered the same way.
   if(report.logPath)assert.doesNotMatch(JSON.parse(fs.readFileSync(report.logPath,'utf8')).explanation,removed,code);
  }
 }
 const setup=reportFailure(new IdentityRequiredError(),{source:'united',profile:'synthetic',operation:'search'},root).text;
 assert.doesNotMatch(setup,removed);
 assert.match(setup,/goes on signed out/);assert.match(setup,/Error detail: ACCOUNT_SETUP_REQUIRED/);
});
