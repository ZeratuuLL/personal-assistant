/** Internal operator-selected routing only. No default lookup and no device read
 * during argument parsing; Expedia-only requests do not require Chrome state. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {installationInstance,selectTestInstance,type InstallationInstance} from '../../../browser-extension/src/installation-instance.mjs';
import {assertInstallationTarget,readInstallationConnection,testPinDirectory,type InstallationTarget} from '../../../browser-extension/src/installation-target.js';
import {assertCompletedJointDevice} from '../../../browser-extension/src/device/writer.js';
import {directory,privateRead,type Connection} from '../../../browser-extension/src/install.js';
import {pinSchema,validIdentity} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import type {EndpointPin} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {readTransition,transitionMarkerName} from '../../../browser-extension/src/hotel/connector/release/transition.js';
import type {Discovery} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {createHotelBridgeState,hotelBridgeRoot} from '../../../hotel-state/src/bridge.js';
import {workerIdentityDirectory} from '../../../credential-worker/src/hotel-credential-channel/store.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';
import {readConnectorDiscovery,connectorSidecarName} from './client-discovery.js';
import {HotelError} from '../errors.js';

export type JointHotelTarget=Extract<InstallationTarget,{kind:'joint'}>;
/** `--installation test` moves this process to the test installation, which keeps the joint kind. */
export function hotelInstallationArguments(argv:readonly string[]):{args:string[];target?:JointHotelTarget;instance:InstallationInstance}{
    const selected=new Map<string,string>(),args:string[]=[];
    for(let index=0;index<argv.length;index++){
        const flag=argv[index]!;
        if(flag!=='--installation'&&flag!=='--extension-id'){args.push(flag);continue;}
        const value=argv[++index];
        if(selected.has(flag)||value===undefined||value.startsWith('--'))throw new HotelError('INVALID_INPUT');
        selected.set(flag,value);
    }
    if(!selected.size)return {args,instance:installationInstance()};
    const installation=selected.get('--installation');
    if(selected.size!==2||installation!=='joint'&&installation!=='test')throw new HotelError('INVALID_INPUT');
    const target={kind:'joint' as const,extensionId:selected.get('--extension-id')!};
    try{assertInstallationTarget(target);}catch{throw new HotelError('INVALID_INPUT');}
    if(installation==='test')selectTestInstance();
    return {args,target:Object.freeze(target),instance:installationInstance()};
}

/** Private immutable continuity proof, never a tool result or log. Only public
 * endpoint pins are read; worker identity/private keys are never opened here. */
export interface JointHotelProof {
    target:JointHotelTarget;
    device:Connection;
    connection:Connection;
    discovery:Discovery;
    pin:EndpointPin;
    markerDigest:string;
    sidecarDigest:string;
}
const hash=(bytes:string)=>createHash('sha256').update(bytes).digest('hex');
function invalid():never{throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
function publicPin(target:JointHotelTarget,installationId:string):unknown{
    const root=installationInstance().id==='test'?testPinDirectory(installationId):workerIdentityDirectory(target,installationId);
    if(fs.realpathSync(root)!==root)invalid();
    for(const item of [path.dirname(path.dirname(root)),path.dirname(root),root])directory(item);
    return JSON.parse(privateRead(path.join(root,'pin.json'),65536));
}
export async function validateJointHotelPin(value:unknown,installationId:string):Promise<EndpointPin>{
    if(!pinSchema.check(value)||value.local.role!=='signed-worker'||value.peer.role!=='connector'||value.local.installationId!==installationId||value.peer.installationId!==installationId||!await validIdentity(value.local)||!await validIdentity(value.peer))invalid();
    return immutableAccountSnapshot(value);
}
export async function readJointHotelProof(profilesRoot:string,profile:string,target:JointHotelTarget):Promise<JointHotelProof>{
    try{
        assertInstallationTarget(target);
        const selected=Object.freeze({...target}),device=readInstallationConnection(selected);
        assertCompletedJointDevice(selected);
        const root=hotelBridgeRoot(profilesRoot,profile,selected),connection=createHotelBridgeState().readHotelBridge(profilesRoot,profile,selected);
        const markerDigest=hash(privateRead(path.join(root,transitionMarkerName),65536)),marker=readTransition(root);
        if(marker?.kind!=='install'||marker.phase!=='complete'||marker.extensionId!==selected.extensionId||!marker.publication||marker.pairingInventory)invalid();
        const sidecarDigest=hash(privateRead(path.join(root,connectorSidecarName),32768));
        const {connection:discovered,discovery}=await readConnectorDiscovery(root);
        if(!isDeepStrictEqual(discovered,connection)||discovery.extensionId!==selected.extensionId||discovery.installationId!==marker.publication.installationId||discovery.connector.build!==marker.target.build||discovery.connector.release!==marker.target.release)invalid();
        const pin=await validateJointHotelPin(publicPin(selected,discovery.installationId),discovery.installationId);
        const proof=immutableAccountSnapshot({target:selected,device,connection,discovery,pin,markerDigest,sidecarDigest});
        assertJointHotelProof(profilesRoot,profile,proof);
        return proof;
    }catch{invalid();}
}
/** Exact bytes/values already validated above; no browser, pin repair or re-pair. */
export function assertJointHotelProof(profilesRoot:string,profile:string,proof:JointHotelProof):void{
    try{
        assertCompletedJointDevice(proof.target);
        const root=hotelBridgeRoot(profilesRoot,profile,proof.target);
        if(!isDeepStrictEqual(readInstallationConnection(proof.target),proof.device)||
            !isDeepStrictEqual(createHotelBridgeState().readHotelBridge(profilesRoot,profile,proof.target),proof.connection)||
            !isDeepStrictEqual(publicPin(proof.target,proof.discovery.installationId),proof.pin)||
            hash(privateRead(path.join(root,transitionMarkerName),65536))!==proof.markerDigest||
            hash(privateRead(path.join(root,connectorSidecarName),32768))!==proof.sidecarDigest)invalid();
    }catch{invalid();}
}
