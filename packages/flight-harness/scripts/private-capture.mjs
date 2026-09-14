import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function writePrivateCapture(body, root = path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'diagnostics')) {
  if (!path.isAbsolute(root)) throw Error('Private captures need a device directory outside Git checkouts.');
  let existing = root;
  while (!fs.existsSync(existing)) {
    if (fs.lstatSync(existing, {throwIfNoEntry: false})?.isSymbolicLink()) throw Error('Unsafe private capture directory.');
    existing = path.dirname(existing);
  }
  let parent = fs.realpathSync(existing);
  while (true) {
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
  const file = path.join(directory, 'search-stream.txt');
  fs.writeFileSync(file, body, {mode:0o600, flag:'wx'});
  return file;
}
