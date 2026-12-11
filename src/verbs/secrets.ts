/**
 * Secret files the officer verbs write and read, checked as upstream checks them
 * (`vote-cli/src/network/network-verb-support.ts`, `vault/private-file.ts`): an invitation's share
 * file holds the invitation key's secret half, so it goes only into a create-once 0600 file in a
 * private `secrets` directory outside this repository, and is read only from a private file of
 * this user. A refusal names the check, and at most the file's base name, never its content.
 *
 * @module
 */

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';

import { REPO_ROOT } from '../daemon/start-args';
import { Refusal, networkVerbError } from './refusals';

/** Upstream's `SECRET_SOURCE_MAX_BYTES`. */
const MAX_BYTES = 16384;

const lstatOf = (path: string): Stats | null => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

/** The real path of the deepest ancestor of `path` that exists. */
function deepestExisting(path: string): string {
  let dir = path;
  for (;;) {
    try {
      return realpathSync(dir);
    } catch {
      const up = dirname(dir);
      if (up === dir) return dir;
      dir = up;
    }
  }
}

function insideRepo(real: string): boolean {
  let root: string;
  try {
    root = realpathSync(REPO_ROOT);
  } catch {
    root = resolve(REPO_ROOT);
  }
  root = root.endsWith(sep) ? root.slice(0, -1) : root;
  return real === root || real.startsWith(root + sep);
}

/**
 * Where a secret may be written: an absolute path outside this repository, in an existing private
 * directory named `secrets` this user owns, where no file is yet. Returns the normalised path.
 */
export function assertSecretTarget(path: string): string {
  if (!isAbsolute(path)) throw networkVerbError('secret-path-relative');
  const target = resolve(path);
  if (insideRepo(deepestExisting(target))) throw networkVerbError('secret-path-in-repo');
  const parent = dirname(target);
  const st = lstatOf(parent);
  if (st === null || st.isSymbolicLink() || !st.isDirectory() || basename(parent) !== 'secrets')
    throw networkVerbError('secret-path-parent');
  if ((st.mode & 0o077) !== 0) throw networkVerbError('secret-path-mode');
  const uid = process.getuid?.();
  if (uid !== undefined && st.uid !== uid) throw networkVerbError('secret-path-owner');
  if (lstatOf(target) !== null) throw networkVerbError('secret-file-exists');
  return target;
}

/** `assertSecretTarget`, then a create-once 0600 file holding `text` and a newline. */
export function writeSecretFile(path: string, text: string): string {
  const target = assertSecretTarget(path);
  try {
    writeFileSync(target, `${text}\n`, { mode: 0o600, flag: 'wx' });
  } catch {
    throw networkVerbError('secret-file-exists');
  }
  return target;
}

const privateFileError = (code: string, path: string): Refusal =>
  new Refusal('PrivateFileError', code, `private file refused (${code}, ${basename(path)})`);

/**
 * A secret read from an absolute private file of this user, not a link, at most 16 KiB: its text,
 * trimmed. A missing file is `secret-file-missing`.
 */
export function readSecretSource(path: string): string {
  if (!isAbsolute(path)) throw networkVerbError('secret-path-relative');
  const file = resolve(path);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === 'ENOENT') throw networkVerbError('secret-file-missing');
    if (code === 'ELOOP' || code === 'EMLINK') throw privateFileError('not-file', file);
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw privateFileError('not-file', file);
    if ((st.mode & 0o077) !== 0) throw privateFileError('mode', file);
    const uid = process.getuid?.();
    if (uid !== undefined && st.uid !== uid) throw privateFileError('owner', file);
    if (st.size > MAX_BYTES) throw privateFileError('too-large', file);
    const data = readFileSync(fd);
    if (data.length > MAX_BYTES) throw privateFileError('too-large', file);
    const text = data.toString('utf8').trim();
    data.fill(0);
    return text;
  } finally {
    closeSync(fd);
  }
}
