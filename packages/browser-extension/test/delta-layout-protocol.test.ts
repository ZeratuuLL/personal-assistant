import test from 'node:test';
import assert from 'node:assert/strict';
import {validDeltaLayoutDiagnostic,validDeltaDomPageResult,validDeltaDomSearchResult} from '../src/delta-dom-search-protocol.js';
const scope={phase:'outbound',action:'state',rowIndex:0,rowCount:3,truncated:false};
const product={code:'NEWCODE',header:'delta-one',brands:['delta-one']};
const products={...scope,kind:'products',products:[product]};
const dialog={kind:'shopping-product',segmentHosts:0,visibleSegmentNumbers:0};
const details={...scope,action:'read-details',kind:'details',dialogs:[dialog],responseRefusal:'details-response-unavailable'};
test('layout diagnostics accept only bounded known shapes and never arbitrary labels',()=>{
 for(const valid of [products,details,{...products,products:[{...product,code:null}]},{...details,rowCount:50,rowIndex:49,truncated:true,dialogs:Array(4).fill({...dialog,segmentHosts:16,visibleSegmentNumbers:16})}])assert.ok(validDeltaLayoutDiagnostic(valid));
 const invalid=[null,[],{...products,private:'PRIVATE'},{...products,phase:'PRIVATE'},{...products,action:'PRIVATE'},{...products,rowCount:51},{...products,rowCount:0},{...products,rowIndex:3},{...products,rowIndex:-1},{...products,rowIndex:0.5},{...products,truncated:1},{...products,products:[]},{...products,products:Array(9).fill(product)},...['','private','PRIVATE_SECRET','A'.repeat(17),'1ABC'].map(code=>({...products,products:[{...product,code}]})),{...products,products:[{...product,header:'PRIVATE'}]},{...products,products:[{...product,brands:['PRIVATE']}]},{...products,products:[{...product,brands:Array(5).fill('main')}]},{...products,products:[{...product,private:'PRIVATE'}]},{...details,action:'state'},{...details,dialogs:[]},{...details,dialogs:Array(5).fill(dialog)},{...details,dialogs:[{...dialog,kind:'PRIVATE'}]},{...details,dialogs:[{...dialog,segmentHosts:17}]},{...details,dialogs:[{...dialog,visibleSegmentNumbers:-1}]},{...details,dialogs:[{...dialog,private:'PRIVATE'}]},{...details,responseRefusal:'details-response-PRIVATE'},{...details,responseRefusal:'query-mismatch'}];
 for(const value of invalid)assert.equal(validDeltaLayoutDiagnostic(value),false,JSON.stringify(value));
});
test('layout evidence is restricted to its matching page/search failure',()=>{
 for(const [layout,reason] of [[products,'unsupported-products'],[details,'details-modal-unsupported']] as const){
  assert.ok(validDeltaDomPageResult({state:'error',reason,layout}));assert.ok(validDeltaDomSearchResult({status:'search-error',reason,layout}));
  for(const state of ['acted','waiting','rows','details','fares'])assert.equal(validDeltaDomPageResult({state,reason,layout}),false);
  for(const other of ['query-mismatch','invalid-response',reason==='unsupported-products'?'details-modal-unsupported':'unsupported-products']){
   assert.equal(validDeltaDomPageResult({state:'error',reason:other,layout}),false);assert.equal(validDeltaDomSearchResult({status:'search-error',reason:other,layout}),false);
  }
  assert.equal(validDeltaDomSearchResult({status:'account-required',layout}),false);
 }
});
