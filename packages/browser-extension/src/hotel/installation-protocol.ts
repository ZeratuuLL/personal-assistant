import {exactKeys} from '../protocol.js';

export const installationProtocolVersion=2;
export const validInstallationId=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export interface InstallationProbe {type:'hotel-installation';id:string}
export interface InstallationAck {type:'hotel-installation-ack';id:string;version:2}
export interface InstallationReply extends InstallationProbe {version:2;installationId:string}
export function validInstallationProbe(value:unknown):value is InstallationProbe {
 return exactKeys(value,['type','id'])&&value.type==='hotel-installation'&&typeof value.id==='string'&&/^[a-f0-9]{32}$/.test(value.id);
}
export function installationReplyMatches(value:unknown,id:string):value is InstallationReply {
 return /^[a-f0-9]{32}$/.test(id)&&exactKeys(value,['type','id','version','installationId'])&&value.type==='hotel-installation'&&value.id===id&&value.version===installationProtocolVersion&&validInstallationId(value.installationId);
}
export function installationAckMatches(value:unknown,id:string):value is InstallationAck {
 return /^[a-f0-9]{32}$/.test(id)&&exactKeys(value,['type','id','version'])&&value.type==='hotel-installation-ack'&&value.id===id&&value.version===installationProtocolVersion;
}
