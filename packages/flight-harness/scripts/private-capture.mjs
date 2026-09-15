import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function writePrivateCapture(body, root = path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'diagnostics'), {responseName = 'search-stream.txt', metadata} = {}) {
  if (!['search-stream.txt', 'response.txt'].includes(responseName)) throw Error('Unsupported private capture filename.');
  const metadataBody = metadata === undefined ? undefined : JSON.stringify(metadata, null, 2) + '\n';
  if (!path.isAbsolute(root)) throw Error('Private captures need a device directory outside Git checkouts.');
  let existing = root;
  while (!fs.existsSync(existing)) {
    if (fs.lstatSync(existing, {throwIfNoEntry: false})?.isSymbolicLink()) throw Error('Unsafe private capture directory.');
    existing = path.dirname(existing);
  }
  if (!fs.statSync(existing).isDirectory()) throw Error('Unsafe private capture directory.');
  let parent = fs.realpathSync(existing);
  const resolvedRoot = path.resolve(parent, path.relative(existing, root));
  const home = fs.realpathSync(os.homedir());
  const homeRelative = path.relative(home, resolvedRoot);
  const underHome = homeRelative === '' || (!path.isAbsolute(homeRelative) && homeRelative !== '..' && !homeRelative.startsWith(`..${path.sep}`));
  while (true) {
    if (underHome && parent === home) break;
    if (fs.lstatSync(path.join(parent, '.git'), {throwIfNoEntry: false})) throw Error('Private captures cannot be stored in a checkout.');
    const next = path.dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  for (const directory of [path.dirname(root), root]) {
    const info = fs.lstatSync(directory, {throwIfNoEntry: false});
    if (info && (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.())) throw Error('Unsafe private capture directory.');
    fs.mkdirSync(directory, {recursive:true, mode:0o700});
    fs.chmodSync(directory, 0o700);
  }
  const directory = fs.mkdtempSync(path.join(root, 'flight-capture-'));
  fs.chmodSync(directory, 0o700);
  const file = path.join(directory, responseName);
  fs.writeFileSync(file, body, {mode:0o600, flag:'wx'});
  if (metadataBody !== undefined) fs.writeFileSync(path.join(directory, 'metadata.json'), metadataBody, {mode:0o600, flag:'wx'});
  return file;
}
