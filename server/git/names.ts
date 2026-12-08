/**
 * Names and paths that come from the page are checked here before they reach a Git command. Nothing is ever run
 * through a shell, but a name that starts with "-" would still be read by Git as an option, so it is refused.
 */

export class InvalidName extends Error {}

const CONTROL = /[\u0000-\u001f\u007f]/;

/** A new branch, tag or remote name. */
export function refName(value: unknown, what = 'name'): string {
  if (typeof value !== 'string' || !value.trim()) throw new InvalidName(`Give the ${what}.`);
  const name = value;
  if (name.length > 255) throw new InvalidName(`That ${what} is too long.`);
  if (name.startsWith('-')) throw new InvalidName(`A ${what} cannot start with "-".`);
  if (CONTROL.test(name) || /[\s~^:?*[\\]/.test(name)) throw new InvalidName(`A ${what} cannot contain spaces or any of ~ ^ : ? * [ \\.`);
  if (name.includes('..') || name.includes('@{') || name === '@') throw new InvalidName(`That is not a valid ${what}.`);
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//') || name.endsWith('.') || name.endsWith('.lock')) throw new InvalidName(`That is not a valid ${what}.`);
  if (name.split('/').some((part) => part.startsWith('.'))) throw new InvalidName(`A ${what} cannot have a part starting with ".".`);
  return name;
}

/** A commit-ish that already exists: a branch, tag, SHA, or something like HEAD~2. */
export function revision(value: unknown, what = 'commit'): string {
  if (typeof value !== 'string' || !value.trim()) throw new InvalidName(`Choose a ${what}.`);
  if (value.length > 255 || value.startsWith('-') || CONTROL.test(value) || /\s/.test(value) || value.includes(':') || value.includes('\\')) {
    throw new InvalidName(`That is not a valid ${what}.`);
  }
  return value;
}

export function sha(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{7,64}$/i.test(value)) throw new InvalidName('That is not a commit.');
  return value;
}

/** A path inside the repository, relative to its top folder. */
export function repoPath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\u0000')) throw new InvalidName('Choose a file.');
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) throw new InvalidName('Use a path inside the repository.');
  if (value.split(/[\\/]/).some((part) => part === '..')) throw new InvalidName('Use a path inside the repository.');
  return value;
}

export const repoPaths = (values: unknown): string[] => {
  if (!Array.isArray(values) || values.length === 0) throw new InvalidName('Choose at least one file.');
  return values.map(repoPath);
};

/** A remote address Git may be asked to fetch from. The ext:: and file-like transports can run commands, so only these forms pass. */
export function remoteUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || CONTROL.test(value) || /\s/.test(value)) throw new InvalidName('Give the repository address.');
  if (value.startsWith('-')) throw new InvalidName('That is not a repository address.');
  if (/^(https?|ssh|git):\/\//i.test(value)) {
    try {
      if (new URL(value).password) throw new InvalidName('Leave the password or token out of the address. Sign in under Settings, Accounts, and ZT Pilot supplies it only while Git runs.');
    } catch (error) {
      if (error instanceof InvalidName) throw error;
      throw new InvalidName('That is not a repository address.');
    }
    return value;
  }
  if (/^[\w.-]+@[\w.-]+:[^\s]+$/.test(value)) return value; // git@host:owner/name.git
  if (value.startsWith('/') || value.startsWith('./') || value.startsWith('~/')) return value; // a folder on this machine
  throw new InvalidName('Use an https://, ssh:// or git@host: address, or a folder on this machine.');
}
