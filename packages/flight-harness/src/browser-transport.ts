import type {AccountHostOptions} from '../../credential-worker/src/extension-host.js';
import type {FirefoxRuntimeMode} from '../../browser-extension/src/firefox-mode.js';
import fs from 'node:fs';
import path from 'node:path';
import {readDeviceConnection,defaultStateRoot,type Connection} from '../../browser-extension/src/install.js';
import {readProfileBrowser,readFirefoxConnection,ensureFirefox,invalidateFirefoxRuntime} from '../../browser-extension/src/firefox-runtime.js';
import {readExtensionBinding,type ExtensionBinding} from './extension-binding.js';
import type {AccountSource} from '../../browser-extension/src/account-protocol.js';
export type AccountConnection=Connection & {origin?:string};
export function accountBrowser(connection:AccountConnection):'chrome'|'firefox' {return connection.origin?'firefox':'chrome';}
export function readAccountConnection(directory:string,chromeRoot=defaultStateRoot()):AccountConnection {
 return readProfileBrowser(directory)==='firefox'?readFirefoxConnection():readDeviceConnection(chromeRoot);
}
// Pass preparation to the host: a busy device port must fail before any restart.
export function accountHostOptions(connection:AccountConnection,mode:FirefoxRuntimeMode='headed',signal?:AbortSignal):AccountHostOptions {
 return accountBrowser(connection)==='firefox'?{firefoxMode:mode,onUncleanDisconnect:()=>invalidateFirefoxRuntime(),prepare:async()=>{await ensureFirefox(undefined,mode,signal);}}:{};
}
export function readAccountBinding(directory:string,source:AccountSource,profile:string,connection:AccountConnection):ExtensionBinding|undefined {
 return readExtensionBinding(directory,source,profile,connection.extensionId,accountBrowser(connection));
}
// A verified alias's account identity survives a transport change. This is an
// identity expectation only: it cannot satisfy a Firefox session/cache check.
export function readAccountIdentityAnchor(directory:string,source:AccountSource,profile:string,connection:AccountConnection):ExtensionBinding|undefined {
 if(accountBrowser(connection)!=='firefox'||!fs.lstatSync(path.join(directory,'.extension-account-binding.json'),{throwIfNoEntry:false}))return;
 const chrome=readDeviceConnection(defaultStateRoot());
 return readExtensionBinding(directory,source,profile,chrome.extensionId);
}
