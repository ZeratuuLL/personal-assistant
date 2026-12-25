/** Joint bootstrap and explicit same-identity updates only. Never adopts or
 * updates an incumbent installation. The completed marker is retained. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,createPublicKey} from 'node:crypto';
import {directory, extensionId, flightLanesBytes, newConnection, outsideCheckout, readDeviceConnectionRecord, withInstallLock, type Connection} from '../install.js';
import {parseFlightLanes} from '../flight/lanes-config.js';
import {flightLaneSources} from '../../../flight-transport/src/lane-sources.js';
import {assertInstallationTarget, installationRoot, jointExtensionName, type InstallationTarget} from '../installation-target.js';
import {exactKeys} from '../protocol.js';
import {encodeFlightBridgeConfig} from '../flight/bridge-config.js';
import {DeviceError} from './errors.js';
import {extensionFileName, maxExtensionFileBytes, verifyReleaseFiles, type DeviceRelease} from './release.js';
import type {DeviceResult, HotelMirror} from './writer.js';
import * as st from './state.js';

const markerName = 'joint-bootstrap.json';
type File = st.Entry & {data: string};
interface Bootstrap {
  version: 1; transaction: string; owner: string; phase: 'writing' | 'ready' | 'complete';
  release: string; build: string; connection: Connection; previous: st.Entry[]; intended: File[];
  update?: {transaction: string; completion: string; release: string; build: string; files: st.Entry[]};
}
function fail(): never { throw new DeviceError('transaction-invalid'); }
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const entries = (files: File[]): st.Entry[] => files.map(({name, sha256, role}) => ({name, sha256, role}));
function releaseOK(release: DeviceRelease): void {
  if (!(release?.files instanceof Map) || verifyReleaseFiles(release.files, release.build) !== release.release) fail();
  if((JSON.parse(release.files.get('manifest.json')!.toString('utf8')) as {name?:unknown}).name!==jointExtensionName)fail();
}
function validConnection(value: unknown): value is Connection {
  if (!exactKeys(value, ['version','token','port','publicKey','extensionId','extensionDirectory']) || value.version !== 2 ||
      typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token) || !Number.isInteger(value.port) ||
      Number(value.port) < 1024 || Number(value.port) > 65535 || value.extensionDirectory !== 'extension' || typeof value.publicKey !== 'string') return false;
  try { createPublicKey({key: Buffer.from(value.publicKey, 'base64'), format: 'der', type: 'spki'}); return extensionId(value.publicKey) === value.extensionId; } catch { return false; }
}
function read(root: string): Bootstrap {
  let v: unknown;
  try { v = JSON.parse(st.readPrivate(path.join(root, markerName), 192 * 1024 * 1024).toString('utf8')); } catch { return fail(); }
  const updating = !!v && typeof v === 'object' && Object.hasOwn(v, 'update');
  if (!exactKeys(v, ['version','transaction','owner','phase','release','build','connection','previous','intended',...(updating?['update']:[])]) || v.version !== 1 ||
      typeof v.transaction !== 'string' || !/^[a-f0-9]{32}$/.test(v.transaction) || !st.validOwner(v.owner) || v.owner === null ||
      !['writing','ready','complete'].includes(v.phase as string) || typeof v.release !== 'string' || typeof v.build !== 'string' ||
      !/^[a-f0-9]{64}$/.test(v.build) || !validConnection(v.connection) || !st.validEntries(v.previous) ||
      !Array.isArray(v.intended) || v.intended.length > 80) fail();
  const value = v as unknown as Bootstrap;
  if (updating) {
    const update = value.update;
    if (!exactKeys(update, ['transaction','completion','release','build','files']) || typeof update.transaction !== 'string' ||
        !/^[a-f0-9]{32}$/.test(update.transaction) || typeof update.completion !== 'string' || !/^[a-f0-9]{64}$/.test(update.completion) ||
        typeof update.release !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(update.release) || update.release.length > 32 ||
        typeof update.build !== 'string' || !/^[a-f0-9]{64}$/.test(update.build) || !st.validEntries(update.files)) fail();
  }
  for (const file of value.intended) {
    if (!exactKeys(file, ['name','sha256','role','data']) || typeof file.data !== 'string' || file.data.length > Math.ceil(maxExtensionFileBytes / 3) * 4 ||
        Buffer.from(file.data, 'base64').toString('base64') !== file.data || st.sha256(Buffer.from(file.data, 'base64')) !== file.sha256) fail();
  }
  if (!st.validEntries(entries(value.intended))) fail();
  const released = new Map(value.intended.filter(f => f.role === 'release').map(f => [f.name, Buffer.from(f.data, 'base64')]));
  if (verifyReleaseFiles(released, value.build) !== value.release) fail();
  const manifest = JSON.parse(released.get('manifest.json')!.toString('utf8')) as {key?: unknown};
  // Flight configuration: exactly this connection's bridge file and, on builds with lanes, one valid lanes file.
  const flight = value.intended.filter(f => f.role === 'flight-config'), lanes = savedLanes(value);
  if (manifest.key !== value.connection.publicKey || flight.length !== (lanes ? 2 : 1) ||
      flight.find(f => f.name === st.flightBridgeFile)?.data !== Buffer.from(encodeFlightBridgeConfig(value.connection)).toString('base64') ||
      lanes && !parseFlightLanes(lanes.toString('utf8'), value.connection.port, flightLaneSources)) fail();
  return value;
}
function savedLanes(value: Pick<Bootstrap, 'intended'>): Buffer | undefined {
  const file = value.intended.find(f => f.role === 'flight-config' && f.name === st.flightLanesFile);
  return file && Buffer.from(file.data, 'base64');
}
function save(root: string, value: Bootstrap): void { st.replacePrivate(path.join(root, markerName), st.encode(value)); }
function fileBytes(file: string, protectedOnly = false): Buffer {
  let fd: number | undefined;
  try {
    if (fs.lstatSync(file).isSymbolicLink()) fail();
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const info = fs.fstatSync(fd), mode = info.mode & 0o7777;
    if (!info.isFile() || info.size > maxExtensionFileBytes || process.getuid && info.uid !== process.getuid() ||
        (protectedOnly ? mode !== 0o400 : mode !== 0o400 && mode !== 0o600)) fail();
    return fs.readFileSync(fd);
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function inspectTree(root: string, value: Bootstrap, protectedOnly = false): Map<string, string> {
  const location = path.join(root, 'extension'), result = new Map<string, string>();
  if (!st.exists(location)) { if (value.phase !== 'writing' || value.previous.length) fail(); return result; }
  directory(location, false, protectedOnly ? [0o500] : [0o700, 0o500]);
  const directoryMode = fs.lstatSync(location).mode & 0o7777;
  if(protectedOnly ? directoryMode!==0o500 : directoryMode!==0o500&&directoryMode!==0o700)fail();
  const protectedDirectory = directoryMode === 0o500;
  const prior = new Map(value.previous.map(f => [f.name, f.sha256])), intended = new Map(value.intended.map(f => [f.name, f.sha256]));
  for (const name of fs.readdirSync(location)) {
    if (!extensionFileName.test(name)) fail();
    const hash = st.sha256(fileBytes(path.join(location, name), protectedOnly || protectedDirectory));
    if (hash !== intended.get(name) && (value.phase !== 'writing' || hash !== prior.get(name))) fail();
    result.set(name, hash);
  }
  for (const name of prior.keys()) if (!result.has(name) && intended.has(name)) fail();
  if (value.phase !== 'writing' && (result.size !== intended.size || [...intended].some(([name, hash]) => result.get(name) !== hash))) fail();
  return result;
}
function identity(root: string, value: Bootstrap): void {
  if (st.exists(path.join(root, 'connection.json'))) {
    if (!equal(readDeviceConnectionRecord(root), value.connection)) fail();
  } else if (value.phase !== 'writing' || value.previous.length) fail();
}
/** Inventory publication may precede the ready marker. Only the exact recorded
 * previous or intended inventory is admissible while writing an update. */
function updateInventory(root: string, value: Bootstrap): void {
  if (!value.update) return;
  const inventory = st.readInventory(root);
  if (!inventory || st.readOwner(root) !== value.owner || inventory.extensionId !== value.connection.extensionId || inventory.extensionDirectory !== 'extension') fail();
  const current = inventory.build === value.build && inventory.release === value.release && equal(inventory.files, entries(value.intended));
  const first = equal(value.previous, value.update.files);
  const previous = value.phase === 'writing' && equal(inventory.files, value.previous) &&
    inventory.build === (first ? value.update.build : value.build) && inventory.release === (first ? value.update.release : value.release);
  if (!current && !previous) fail();
}
function finishWrite(root: string, value: Bootstrap): Bootstrap {
  identity(root, value);
  updateInventory(root, value);
  const tree = inspectTree(root, value);
  if (value.phase !== 'writing') return value;
  const extension = path.join(root, 'extension');
  if (!st.exists(extension)) fs.mkdirSync(extension, {mode: 0o700});
  if (value.update) {
    // Atomic replacement needs a writable directory, not writable old files.
    // Keep unchanged records (especially flight-bridge.json) protected.
    const fd=fs.openSync(extension,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      const before=fs.fstatSync(fd),mode=before.mode&0o7777;
      if(!before.isDirectory()||before.isSymbolicLink()||process.getuid&&before.uid!==process.getuid()||
          mode!==0o500&&mode!==0o700)fail();
      if(mode===0o500)fs.fchmodSync(fd,0o700);
      const after=fs.fstatSync(fd);
      if(!after.isDirectory()||after.isSymbolicLink()||process.getuid&&after.uid!==process.getuid()||(after.mode&0o7777)!==0o700)fail();
    } finally { fs.closeSync(fd); }
  }
  st.privateDirectory(extension);
  if (!st.exists(path.join(root, 'connection.json'))) st.createPrivate(path.join(root, 'connection.json'), st.encode(value.connection));
  for (const file of value.intended) {
    if (tree.get(file.name) === file.sha256) continue;
    st.writeExtensionFile(path.join(extension, file.name), Buffer.from(file.data, 'base64'));
  }
  const intended = new Set(value.intended.map(f => f.name));
  for (const file of value.previous) if (!intended.has(file.name) && tree.has(file.name)) {
    // An update can retire an exact previously managed release file too.
    if (!['transient','hotel-config'].includes(file.role) && !(value.update && file.role === 'release')) fail();
    if (st.sha256(fileBytes(path.join(extension, file.name))) !== file.sha256) fail();
    fs.unlinkSync(path.join(extension, file.name));
  }
  st.syncDirectory(extension);
  const ready: Bootstrap = {...value, phase: 'ready'};
  inspectTree(root, ready);
  const inventory: st.DeviceInventory = {version: 1, release: value.release, build: value.build, extensionId: value.connection.extensionId,
    extensionDirectory: 'extension', files: entries(value.intended)};
  st.replacePrivate(path.join(root, st.releaseFile), st.encode(inventory));
  st.replacePrivate(path.join(root, st.ownerFile), st.encode({version: 1, owner: value.owner}));
  save(root, ready); st.syncDirectory(root);
  return ready;
}
function compatible(value: Bootstrap, release: DeviceRelease, owner: string, expected?: string): void {
  if (value.owner !== owner || value.release !== release.release || value.build !== release.build ||
      expected !== undefined && value.connection.extensionId !== expected) fail();
}
function result(root: string, value: Bootstrap, created: boolean, changed: boolean): DeviceResult {
  return {created, migrated: false, changed, extension: path.join(root, 'extension'), extensionId: value.connection.extensionId,
    release: value.release, build: value.build, backup: null};
}
function makeFiles(release: DeviceRelease, connection: Connection, lanes: Buffer, hotel?: HotelMirror): File[] {
  const files = new Map<string, {bytes: Buffer; role: st.Role}>();
  for (const [name, bytes] of release.files) files.set(name, {role: 'release', bytes: name === 'manifest.json'
    ? Buffer.from(JSON.stringify({...JSON.parse(bytes.toString('utf8')) as object, key: connection.publicKey}) + '\n') : bytes});
  if (files.has(st.flightLanesFile)) fail();
  files.set(st.flightBridgeFile, {role: 'flight-config', bytes: Buffer.from(encodeFlightBridgeConfig(connection))});
  files.set(st.flightLanesFile, {role: 'flight-config', bytes: lanes});
  if (hotel) {
    if (!(hotel.configuration instanceof Map) || hotel.configuration.size > 16 || (hotel.transient ?? []).some(name => !hotel.configuration.has(name))) fail();
    for (const [name, contents] of hotel.configuration) {
      if (files.has(name) || !extensionFileName.test(name) || typeof contents !== 'string' || Buffer.byteLength(contents) > maxExtensionFileBytes) fail();
      files.set(name, {role: hotel.transient?.includes(name) ? 'transient' : 'hotel-config', bytes: Buffer.from(contents)});
    }
  }
  return [...files].sort(([a], [b]) => a < b ? -1 : 1).map(([name, {bytes, role}]) => ({name, role, data: bytes.toString('base64'), sha256: st.sha256(bytes)}));
}
async function underLock<T>(create: boolean, action: (root: string) => Promise<T> | T): Promise<T> {
  const root = installationRoot('joint'); outsideCheckout(root);
  if (!st.exists(root)) {
    if (!create) fail();
    fs.mkdirSync(root, {recursive: true, mode: 0o700});
  }
  st.privateDirectory(root);
  return withInstallLock(root, () => action(root));
}
export async function prepareJointDevice(release: DeviceRelease, owner: string, excludedPorts: readonly number[]): Promise<DeviceResult> {
  releaseOK(release);
  if (!st.validOwner(owner) || owner === null || !Array.isArray(excludedPorts) || excludedPorts.some(p => !Number.isInteger(p) || p < 1024 || p > 65535)) fail();
  return underLock(true, async root => {
    if (st.exists(path.join(root, markerName))) {
      const saved = read(root); compatible(saved, release, owner);
      if (saved.update || saved.phase === 'complete' || excludedPorts.includes(saved.connection.port)) fail();
      return result(root, finishWrite(root, saved), false, saved.phase === 'writing');
    }
    if (fs.readdirSync(root).some(name => name !== '.extension-install-lock')) fail();
    let connection: Connection | undefined;
    for (let attempt = 0; attempt < 16; attempt++) { const next = await newConnection(); if (!excludedPorts.includes(next.port)) { connection = next; break; } }
    if (!connection) return fail();
    const value: Bootstrap = {version: 1, transaction: st.newTransactionId(), owner, phase: 'writing', release: release.release, build: release.build,
      connection, previous: [], intended: makeFiles(release, connection, await flightLanesBytes(undefined, connection.port, excludedPorts))};
    st.createPrivate(path.join(root, markerName), st.encode(value)); st.syncDirectory(root);
    return result(root, finishWrite(root, value), true, true);
  });
}
export interface JointDeviceUpdate {
  release: DeviceRelease; owner: string; expectedExtensionId: string;
  /** Required at first admission; resume may use the recorded prior stamp. */
  expectedCompletion?: string;
  /** The enclosing hotel transition, distinct from the original bootstrap. */
  transaction: string;
}
/** Called under the profile and hotel install locks; takes only the inner device
 * lock. The durable writing marker invalidates admission before unprotection. */
export async function beginJointDeviceUpdate(input: JointDeviceUpdate): Promise<DeviceResult> {
  releaseOK(input.release);
  if (!st.validOwner(input.owner) || input.owner === null || !/^[a-f0-9]{32}$/.test(input.transaction) ||
      input.expectedCompletion !== undefined && !/^[a-f0-9]{64}$/.test(input.expectedCompletion)) fail();
  return underLock(false, async root => {
    let saved = read(root);
    if (saved.owner !== input.owner || saved.connection.extensionId !== input.expectedExtensionId) fail();
    // The same unfinished update turned back to the build it replaced (installer.ts turnBack): the interrupted write
    // ends first, then the previous build is written as any other update.
    const turnedBack = saved.update?.transaction === input.transaction && saved.phase !== 'complete' && saved.build !== input.release.build &&
      saved.update.build === input.release.build && saved.update.release === input.release.release && saved.update.completion === input.expectedCompletion;
    if (turnedBack) saved = finishWrite(root, saved);
    else if (saved.update?.transaction === input.transaction) {
      compatible(saved, input.release, input.owner, input.expectedExtensionId);
      if (input.expectedCompletion !== undefined && input.expectedCompletion !== saved.update.completion) fail();
      if (saved.phase === 'complete') {
        completedJointDeviceStamp({kind:'joint',extensionId:input.expectedExtensionId});
        return result(root, saved, false, false);
      }
      return result(root, finishWrite(root, saved), false, saved.phase === 'writing');
    }
    // A device already complete on this build is written again: `completeJointDevice` accepts only the transaction recorded
    // here. That is an update turned back before its first file write; repeating a finished upgrade never comes here.
    if (input.expectedCompletion === undefined || !turnedBack && (saved.phase !== 'complete' ||
        completedJointDeviceStamp({kind:'joint',extensionId:input.expectedExtensionId}) !== input.expectedCompletion)) fail();
    const hotel: HotelMirror = {owner:input.owner,expectedOwner:input.owner,configuration:new Map(saved.intended
      .filter(file=>file.role==='hotel-config').map(file=>[file.name,Buffer.from(file.data,'base64').toString('utf8')]))};
    const writing: Bootstrap = {...saved, phase:'writing', release:input.release.release, build:input.release.build,
      previous:entries(saved.intended), intended:makeFiles(input.release,saved.connection,await flightLanesBytes(savedLanes(saved),saved.connection.port),hotel),
      update:{transaction:input.transaction,completion:input.expectedCompletion,release:saved.release,build:saved.build,files:entries(saved.intended)}};
    save(root, writing); st.syncDirectory(root);
    return result(root, finishWrite(root, writing), false, true);
  });
}
function updateTransaction(value: Bootstrap, transaction?: string): void {
  if (value.update ? transaction !== value.update.transaction : transaction !== undefined) fail();
}
export async function syncJointDevice(input: {release: DeviceRelease; hotel: HotelMirror; expectedExtensionId: string; transaction?: string}): Promise<DeviceResult> {
  releaseOK(input.release);
  return underLock(false, async root => {
    let saved = read(root); compatible(saved, input.release, input.hotel.owner, input.expectedExtensionId);
    updateTransaction(saved, input.transaction);
    if (saved.phase === 'complete' || input.hotel.expectedOwner !== input.hotel.owner) fail();
    saved = finishWrite(root, saved);
    const intended = makeFiles(input.release, saved.connection, await flightLanesBytes(savedLanes(saved), saved.connection.port), input.hotel);
    if (equal(saved.intended, intended)) return result(root, saved, false, false);
    const writing: Bootstrap = {...saved, phase: 'writing', previous: entries(saved.intended), intended};
    save(root, writing);
    return result(root, finishWrite(root, writing), false, true);
  });
}
/** H calls only after authenticated loaded hello and durable protected hotel completion.
 * An exact repeated completion validates but never writes, mirrors, pairs or reloads. */
export async function completeJointDevice(input: {release: DeviceRelease; owner: string; expectedExtensionId: string; transaction?: string}): Promise<void> {
  releaseOK(input.release);
  await underLock(false, root => {
    const saved = read(root); compatible(saved, input.release, input.owner, input.expectedExtensionId);
    updateTransaction(saved, input.transaction);
    if (saved.phase === 'writing' || saved.intended.some(f => f.role === 'transient')) fail();
    identity(root, saved); inspectTree(root, saved, true);
    const inventory = st.readInventory(root);
    if (!inventory || inventory.build !== saved.build || inventory.release !== saved.release || inventory.extensionId !== saved.connection.extensionId ||
        inventory.extensionDirectory !== 'extension' || !equal(inventory.files, entries(saved.intended)) || st.readOwner(root) !== saved.owner) fail();
    if (saved.phase !== 'complete') save(root, {...saved, phase: 'complete'});
  });
}

/** Read-only admission evidence. No lock acquisition, completion or repair. */
export function assertCompletedJointDevice(target: InstallationTarget): void {
  completedJointDeviceStamp(target);
}
/** Opaque continuity evidence from exactly the same protected completion checks. */
export function completedJointDeviceStamp(target: InstallationTarget): string {
  return readCompletedJointDevice(target).completion;
}
/** One coherent protected snapshot for ordinary joint admission. */
export function readCompletedJointDevice(target: InstallationTarget): {inventory: st.DeviceInventory; completion: string} {
  assertInstallationTarget(target);
  if(target.kind!=='joint')return fail();
  const root=installationRoot('joint');outsideCheckout(root);st.privateDirectory(root);
  const saved=read(root);
  if(saved.phase!=='complete'||saved.connection.extensionId!==target.extensionId)fail();
  const inventory=validatedInventory(root,saved,true);
  return {inventory,completion:createHash('sha256').update(st.encode(saved)).digest('hex')};
}
/** Installer-only view: partial protection is allowed, never ordinary admission.
 * Only bootstrap omits the transaction; every update must name its exact journal. */
export function readJointDeviceForProtection(input: {release: DeviceRelease; owner: string; expectedExtensionId: string; transaction?: string}): st.DeviceInventory {
  releaseOK(input.release);
  const root=installationRoot('joint');outsideCheckout(root);st.privateDirectory(root);
  const saved=read(root);
  compatible(saved,input.release,input.owner,input.expectedExtensionId);
  updateTransaction(saved,input.transaction);
  return validatedInventory(root,saved,false);
}
function validatedInventory(root: string, saved: Bootstrap, protectedOnly: boolean): st.DeviceInventory {
  if(saved.phase==='writing'||saved.intended.some(file=>file.role==='transient'))fail();
  identity(root,saved);inspectTree(root,saved,protectedOnly);
  const inventory=st.readInventory(root);
  if(!inventory||inventory.build!==saved.build||inventory.release!==saved.release||inventory.extensionId!==saved.connection.extensionId||
      inventory.extensionDirectory!=='extension'||!equal(inventory.files,entries(saved.intended))||st.readOwner(root)!==saved.owner)fail();
  // Reject a journal replacement across this read-only snapshot as well.
  if(!equal(read(root),saved))fail();
  return {...inventory,files:inventory.files.map(file=>({...file}))};
}
