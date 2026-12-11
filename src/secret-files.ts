/**
 * The person's private files, as upstream checks them (`network-verb-support.ts` `assertSecretTarget`
 * and `writeSecretFile`, `vault/private-file.ts` `readPrivateFile`). A secret is written once, as a
 * 0600 file inside an existing `secrets` directory that is 0700, owned by this user and outside the
 * repository; it is read only from an absolute path, by a file that is regular, 0600, owned by this
 * user and small. A refusal names the kind of fault, never the path.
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

import { REPO_ROOT } from './daemon/start-args';

/** Why a secret file was refused, in upstream's codes. */
export class SecretFileRefused extends Error {
  constructor(readonly code: string) {
    super(`secret file refused (${code})`);
  }
}

const lstat = (path: string): Stats | null => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

/** The real path of the deepest part of `path` that exists. */
function deepestExisting(path: string): string {
  for (let p = path; ; p = dirname(p)) {
    try {
      return realpathSync(p);
    } catch {
      if (dirname(p) === p) return p;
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
 * Where a secret may be written, checked in upstream's order before anything is made: absolute;
 * outside the repository; the parent a real directory named `secrets`, 0700 and this user's; no
 * file there yet. Returns the normalised path.
 */
export function secretTarget(path: unknown): string {
  if (typeof path !== 'string' || !isAbsolute(path))
    throw new SecretFileRefused('secret-path-relative');
  const target = resolve(path);
  if (insideRepo(deepestExisting(target))) throw new SecretFileRefused('secret-path-in-repo');
  const parent = dirname(target);
  const st = lstat(parent);
  if (st === null || st.isSymbolicLink() || !st.isDirectory() || basename(parent) !== 'secrets')
    throw new SecretFileRefused('secret-path-parent');
  if ((st.mode & 0o077) !== 0) throw new SecretFileRefused('secret-path-mode');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid())
    throw new SecretFileRefused('secret-path-owner');
  if (lstat(target) !== null) throw new SecretFileRefused('secret-file-exists');
  return target;
}

/** `secretTarget`, then the text and a newline in a 0600 file made once. */
export function writeSecret(path: string, text: string): string {
  const target = secretTarget(path);
  try {
    writeFileSync(target, `${text}\n`, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as { code?: unknown }).code === 'EEXIST')
      throw new SecretFileRefused('secret-file-exists');
    throw e;
  }
  return target;
}

/** Why a private file could not be read: upstream's `PrivateFileError` codes. */
export type PrivateFault = 'mode' | 'owner' | 'not-file' | 'too-large';

/**
 * A private file's text, trimmed, or `null` when there is none. The file is opened without
 * following a link, and its kind, mode, owner and size are checked on what was opened.
 */
export function readPrivate(
  path: string,
  maxBytes: number,
): string | { fault: PrivateFault } | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === 'ENOENT') return null;
    if (code === 'ELOOP' || code === 'EISDIR') return { fault: 'not-file' };
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { fault: 'not-file' };
    if ((st.mode & 0o077) !== 0) return { fault: 'mode' };
    if (typeof process.getuid === 'function' && st.uid !== process.getuid())
      return { fault: 'owner' };
    if (st.size > maxBytes) return { fault: 'too-large' };
    const data = readFileSync(fd);
    try {
      return data.toString('utf8').trim();
    } finally {
      data.fill(0);
    }
  } finally {
    closeSync(fd);
  }
}
