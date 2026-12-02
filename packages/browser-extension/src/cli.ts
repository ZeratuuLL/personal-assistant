import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHost} from './host.js';
import {binding, legacyBinding, requestContext, commandPolicy, resourceSummary, sessionProbe, type ResourceSummary, type SessionProbe} from './protocol.js';
import {BridgeError, bridgeError} from './errors.js';
import {defaultStateRoot, install, readConnection, repositoryRoot} from './install.js';
import {updateFirefoxExtension} from './firefox-runtime.js';
/** Command names; `parseArgs` accepts these as the first word. */
export const commands = ['setup','check','probe-session'];
/** Option names; each takes a value. */
export const options = ['--source','--profile','--state-dir'];
export function parseArgs(args: string[]) {
  if (args.length === 0 || (args.length === 1 && args[0] === '--help')) return {kind:'help'} as const;
  const [kind,...rest] = args;
  if (!commands.includes(kind!)) throw new BridgeError('INVALID_INPUT');
  const flags = new Map<string,string>();
  for (let i=0;i<rest.length;i+=2) {
    const key=rest[i],value=rest[i+1];
    if (!options.includes(key!) || !value || value.startsWith('--') || flags.has(key!)) throw new BridgeError('INVALID_INPUT');
    flags.set(key!,value);
  }
  const source=flags.get('--source')??'',profile=flags.get('--profile')??'';
  if (kind !== 'setup' || source || profile) requestContext(source,profile);
  return {kind:kind as 'setup'|'check'|'probe-session',source,profile,root:flags.get('--state-dir')??defaultStateRoot()};
}
export function renderSummary(source: string, profile: string, summary: ResourceSummary): string {
  const rows = [`${source} background check — ${profile}`];
  for (const r of summary.resources) {
    const detail = r.content === 'html' ? `; static form markers ${r.formMarkers?'present':'absent'}` :
      r.content === 'json-object' ? `; ${r.keyCount} top-level ${r.keyCount === 1 ? 'key' : 'keys'}` : '';
    rows.push(`${r.label}: HTTP ${r.status}, ${r.content}${detail}; ${r.durationMs} ms`);
  }
  rows.push('Authentication unverified. The requested profile has not been authenticated by this check.');
  return rows.join('\n');
}
export function renderProbe(source: string, profile: string, result: SessionProbe): string {
  const descriptions: Record<SessionProbe['outcome'],string> = {
    'authorization-completed':'An authorization code was issued and discarded. The direct path worked for this invocation only; account identity, cookie transmission and future search access remain unverified.',
    'credentials-requested':'Delta requested credentials for this flow. This does not establish that Chrome is signed out.',
    'device-step-required':'Delta requested a device step. The probe stopped without submitting device data.',
    'verification-required':'Delta requested further verification. The probe stopped at that step.',
    'authorization-unavailable':'Delta did not complete authorization. This may reflect the request contract or session state.',
    'provider-changed':'Delta returned an unrecognized response. Its contents were not returned.',
    'configuration-changed':'Delta’s application configuration changed. No authorization request was sent.',
    'http-error':'Delta returned an HTTP error. This is not evidence of invalid credentials or sign-out.',
    'redirect-required':'Delta requested a redirect. It was not followed.',
    'unexpected-content':'Delta returned unexpected content instead of the required JSON.',
    'too-large':'Delta’s response exceeded the size limit. Reading stopped.',
    'timeout':'The background request exceeded its deadline. It was not retried.',
    'network-error':'The background request could not be completed. It was not retried.',
  };
  return [`${source} background authorization probe — ${profile}`,
    `${result.stage}: HTTP ${result.status}; ${result.providerState ?? result.outcome}; ${result.durationMs} ms`,
    descriptions[result.outcome],
    'Authentication unverified. The requested profile has not been authenticated by this probe.',
    'This active probe may create server flow or device-risk records. Avoid repeated probes without a diagnostic need.'].join('\n');
}
// `repository` is a test seam for the built bundles' location, never a CLI option.
export async function main(args: string[], dependencies: {repository?: () => string} = {}): Promise<number> {
  let log: string | undefined, scope = '';
  const events: string[] = [];
  const note = (event: string) => { events.push(event); if (log) fs.writeFileSync(log,JSON.stringify({events})+'\n',{mode:0o600}); };
  try {
    const command = parseArgs(args);
    if (command.kind === 'help') {
      console.log('Browser extension package\nSupported: delta resource checks and active authorization probes; authentication and flight search are unverified.\n  browser setup\n  browser check --source delta --profile NAME\n  browser probe-session --source delta --profile NAME\nThe probe issues one authorization request, may create server flow/device-risk records, and never submits credentials. Avoid repeated probing without a diagnostic need.\nFor multiple legacy installations, setup --source delta --profile NAME selects which one to migrate. New setup needs neither flag.\nOptional --state-dir selects a private directory outside Git (isolated tests or custom device setup).\nSetup requires build:browser-extension. Chrome 120+ must be running with the prepared extension loaded.');
      return 0;
    }
    scope = command.kind === 'setup' ? 'Browser extension: ' : `${command.source}/${command.profile}: `;
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(),'browser-extension-')); fs.chmodSync(scratch,0o700);
    log = path.join(scratch,'diagnostic.json'); note('start');
    if (command.kind === 'setup') {
      const repository = (dependencies.repository ?? repositoryRoot)();
      const bundle = path.join(repository,'dist/browser-extension');
      let assets: Map<string,string>;
      try {
        assets = new Map(['reload.html','reload.js'].map(name=>{
          const text=fs.readFileSync(path.join(bundle,name),'utf8');
          if(!text||text.length>65536)throw new BridgeError('BRIDGE_BUILD_REQUIRED');
          return [name,text];
        }));
      } catch { throw new BridgeError('BRIDGE_BUILD_REQUIRED'); }
      const result = await install(command.root,command.source || undefined,command.profile || undefined,bundle,assets);
      note(result.created ? 'prepared' : result.changed ? 'updated' : 'unchanged');
      console.log(`Browser extension: ${result.created?'prepared':result.changed?'updated; Chrome Reload required':'already prepared; connection identity preserved'}.`);
      console.log('Extension folder: '+result.extension+'\nInstallation instructions: '+result.instructions);
      console.log('Authentication unverified. Install separately on each device; do not copy connection state.');
      // The managed Firefox folder sits beside the state folder, so a --state-dir
      // run uses the firefox-browser folder beside that directory instead.
      const firefox = updateFirefoxExtension(path.join(path.dirname(command.root),'firefox-browser'),path.join(repository,'dist/firefox-extension'));
      if (firefox !== 'absent') note(`firefox:${firefox}`);
      if (firefox === 'updated') console.log('Firefox extension: updated; the managed Firefox restarts with the next flight command that uses it.');
      if (firefox === 'unchanged') console.log('Firefox extension: already current.');
      return 0;
    }
    const connection = readConnection(command.root,command.source,command.profile);
    const policy = commandPolicy(command.kind);
    const host = await createHost({token:connection.token,port:connection.port,origin:`chrome-extension://${connection.extensionId}`,
      binding:connection.version === 1 ? legacyBinding(command.source,command.profile) : binding(),operation:policy.require,result:policy.result,timeoutMs:policy.timeoutMs});
    const abort = new AbortController();
    const cancel = () => { abort.abort(); void host.close(); };
    process.once('SIGINT',cancel); process.once('SIGTERM',cancel);
    try {
      note('waiting'); console.log(`Waiting for the background extension for ${command.source}/${command.profile}…`);
      await host.waitForConnection(45000,abort.signal); note('connected');
      const result = await host.command(policy.operation,requestContext(command.source,command.profile)); note('completed');
      if (command.kind === 'probe-session') {
        const probe = sessionProbe(result);
        note(`probe:${probe.stage}:${probe.status}:${probe.outcome}:${probe.providerState ?? 'none'}`);
        console.log(renderProbe(command.source,command.profile,probe));
        if (probe.providerState === null) { console.error('Logs: '+log); return 1; }
      } else console.log(renderSummary(command.source,command.profile,resourceSummary(result)));
      return 0;
    } catch (error) { if (abort.signal.aborted) throw new BridgeError('CANCELLED'); throw error; }
    finally { process.off('SIGINT',cancel); process.off('SIGTERM',cancel); await host.close(); }
  } catch (error) {
    const safe = bridgeError(error);
    try { note(safe.code); } catch { log=undefined; }
    console.error(`${scope}${safe.code}: ${safe.message}${log?' Logs: '+log:' No diagnostic log available.'}`);
    return safe.code === 'INVALID_INPUT' ? 2 : 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode=await main(process.argv.slice(2));
