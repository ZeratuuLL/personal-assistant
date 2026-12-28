import readline from 'node:readline';
import {beginPairing, finishPairing, pairingSignature, type PairingSession} from '../../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import {identitySchema} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import {fileIdentityStore, forgetWorkerIdentity, passwordIdentityDirectory, prepareIdentityDirectory, workerIdentityDirectory,prepareJointWorkerDirectory} from './store.js';
import {assertInstallationTarget,readInstallationConnection,type InstallationTarget} from '../../../browser-extension/src/installation-target.js';
const authorization = s.object({mode: s.literal('trusted-deliberate-installation'), installationId: s.installationId});
const offer = s.object({mode: s.literal('credential-free-pairing'), version: s.literal(1), bootstrapId: s.id, endpoint: identitySchema, challenge: s.digest, expiresAt: s.timestamp});
const start = s.object({action: s.literal('begin'), installation: s.enumeration(['first-install', 'upgrade']), authorization, bootstrapId: s.id});
const peer = s.object({action: s.literal('sign'), offer});
const finish = s.object({action: s.literal('finish'), connectorSignature: s.text(128, 128, /^[a-f0-9]+$/), workerSignature: s.text(128, 128, /^[a-f0-9]+$/), replacePin: s.boolean});
/** Invoked directly by the trusted deliberate installer against the verified
 * signed worker, never through `recover` or the native accessor. Public JSON
 * only; extra fields (including credential payloads) are rejected. */
export async function runHotelPairingMode(target:InstallationTarget={kind:'legacy'}): Promise<void> {
    assertInstallationTarget(target);
    target=Object.freeze({...target});
    const expected=target.kind==='joint'?JSON.stringify(readInstallationConnection(target)):undefined;
    const check=()=>{if(expected!==undefined&&JSON.stringify(readInstallationConnection(target))!==expected)throw Error();};
    await runPairing({firstPinOnly:target.kind==='joint',check,directory:(installationId,installation)=>{
        if(target.kind==='joint')return prepareJointWorkerDirectory(target,installationId);
        const directory=workerIdentityDirectory();
        // A fresh install has a new installation ID, so the previous worker pairing is obsolete.
        if(installation==='first-install')forgetWorkerIdentity(directory);
        return directory;
    }});
}
/** The same exchange for the password extension. It is bound to no browser installation, so it takes
 * no arguments and reads no connection; the extension's own offer brings the installation ID. */
export async function runPasswordPairingMode(): Promise<void> {
    await runPairing({firstPinOnly:true,check:()=>{},directory:installationId=>prepareIdentityDirectory(passwordIdentityDirectory(installationId))});
}
interface PairingPlace {firstPinOnly:boolean; check():void; directory(installationId:string,installation:'first-install'|'upgrade'):string}
async function runPairing({firstPinOnly,check,directory}:PairingPlace): Promise<void> {
    let bytes = 0;
    const cap = (chunk: Buffer) => { bytes += chunk.length; if (bytes > 24576) process.stdin.destroy(); };
    process.stdin.on('data', cap);
    const lines = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
    const timer = setTimeout(() => { lines.close(); process.stdin.destroy(); }, 60000);
    let store:ReturnType<typeof fileIdentityStore>|undefined;
    let session: PairingSession | undefined, other: s.Infer<typeof offer> | undefined, auth: s.Infer<typeof authorization> | undefined;
    try {
        for await (const line of lines) {
            if (line.length > 8192) throw Error();
            const value: unknown = JSON.parse(line);
            check();
            if (!session && start.check(value)) {
                auth = value.authorization;
                if(firstPinOnly&&value.installation!=='first-install')throw Error();
                store=fileIdentityStore(directory(auth.installationId,value.installation));
                session = await beginPairing(store, 'signed-worker', auth, value.bootstrapId);
                process.stdout.write(JSON.stringify(session.offer) + '\n');
            } else if (session && !other && peer.check(value)) {
                other = value.offer;
                process.stdout.write(JSON.stringify({signature: await pairingSignature(session, other)}) + '\n');
            } else if (session && other && auth && store && finish.check(value)) {
                if(firstPinOnly&&value.replacePin)throw Error();
                const result = await finishPairing(store, session, other, value.connectorSignature, value.workerSignature, auth, value.replacePin);
                check();
                process.stdout.write(JSON.stringify(result) + '\n'); return;
            } else throw Error();
        }
    } catch { process.stdout.write('failed\n'); process.exitCode = 1; }
    finally { process.stdin.off('data', cap); clearTimeout(timer); lines.close(); process.stdin.destroy(); }
}
