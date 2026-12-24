import test from 'node:test';
import assert from 'node:assert/strict';
import {stripUnitedParserDiagnostic,unitedParserFailures} from '../src/providers/united/parser-diagnostic.js';
import {validUnitedPageResult} from '../src/providers/united/protocol.js';

test('only exact internal failure metadata is accepted, and the v4 validator still rejects it',()=>{
 for(const label of unitedParserFailures){
  const internal={state:'error',reason:'page-unrecognized',parserFailure:label};
  assert.equal(validUnitedPageResult(internal),false);
  const stripped=stripUnitedParserDiagnostic(internal)!;
  assert.deepEqual(stripped,{value:{state:'error',reason:'page-unrecognized'},label});
  assert.ok(validUnitedPageResult(stripped.value));
 }
 for(const value of [{state:'error',reason:'page-unrecognized',parserFailure:'PRIVATE'}, {state:'rows',parserFailure:'aria'}, {state:'error',reason:'page-unrecognized',parserFailure:'aria',account:'PRIVATE'}])assert.equal(stripUnitedParserDiagnostic(value),undefined);
});
