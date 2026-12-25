import assert from 'node:assert/strict';
import test from 'node:test';
import {beginPairing,finishPairing,pairingSignature,type PairingSession} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import type {IdentityStore,LocalIdentity} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import type {EndpointPin,PairingOffer} from '../../browser-extension/src/hotel/connector/pairing.js';
import type {PairingIngress} from '../../browser-extension/src/hotel/connector/release/pairing-ingress.js';
import {testPairingPeer} from '../../browser-extension/src/hotel/connector/release/test-pairing-peer.js';
import {validateJointHotelPin} from '../src/connector/installation.js';

const installationId='d'.repeat(64),authorization={mode:'trusted-deliberate-installation' as const,installationId};
/** The extension's side of the exchange, with the storage it keeps between installer runs. */
function connector(){
  let identity:LocalIdentity|undefined,pin:EndpointPin|undefined;
  const store:IdentityStore={readIdentity:async()=>identity,readPin:async()=>pin,writeIdentity:async value=>{identity=value;},writePin:async value=>{pin=value;}};
  const exchange=():Omit<Awaited<ReturnType<PairingIngress['accept']>>,'abort'>=>{
    let session:PairingSession,peer:PairingOffer,signature:string;
    return {
      begin:async bootstrapId=>(session=await beginPairing(store,'connector',authorization,bootstrapId)).offer,
      sign:async offer=>signature=await pairingSignature(session,peer=offer),
      finish:workerSignature=>finishPairing(store,session,peer,signature,workerSignature,authorization,true),
    };
  };
  return {exchange,pin:()=>pin};
}

test('the test peer yields a public pin the harness accepts, and a rerun replaces it',async()=>{
  const saved:EndpointPin[]=[],extension=connector();
  for(let run=0;run<2;run++){
    const acceptance=await testPairingPeer(pin=>{saved.push(pin);})(extension.exchange());
    const pin=await validateJointHotelPin(saved[run],installationId);
    assert.deepEqual(pin.local,acceptance.worker);
    assert.deepEqual(pin.peer,acceptance.connector);
    assert.deepEqual(extension.pin()?.peer,pin.local);
  }
  assert.notEqual(saved[0]!.local.keyId,saved[1]!.local.keyId);
  assert.ok(!JSON.stringify(saved).includes('rivateKey'));
});
