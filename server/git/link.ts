import type { AccountInfo } from '../../shared/types';

export interface RemoteRef {
  host: string;
  /** "owner/name", or "group/subgroup/name" on GitLab. */
  fullName: string;
}

/** The host and repository path of a remote address, for https, ssh:// and git@host: forms. Null for a local folder. */
export function parseRemote(url: string): RemoteRef | null {
  const trim = (path: string) => path.replace(/^\/+/, '').replace(/\.git\/?$/, '').replace(/\/+$/, '');
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(url);
  if (scp && !url.includes('://')) return { host: scp[1].toLowerCase(), fullName: trim(scp[2]) };
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(parsed.protocol)) return null;
    const path = trim(decodeURIComponent(parsed.pathname));
    return path ? { host: parsed.hostname.toLowerCase(), fullName: path } : null;
  } catch {
    return null;
  }
}

/** A remote address that is safe to show: any user name or password in it is dropped. */
export function displayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return url;
  }
}

/** The host of the web site an account signs in to, such as "github.com", which is not the API's host. */
export function accountHost(account: Pick<AccountInfo, 'provider' | 'baseUrl'>): string {
  const url = new URL(account.baseUrl);
  if (account.provider === 'github' && url.hostname === 'api.github.com') return 'github.com';
  return url.hostname.toLowerCase();
}

/** The host with its port, as Git names it in a sign-in prompt, such as "gitlab.example.com:8443". */
export function accountAuthHost(account: Pick<AccountInfo, 'provider' | 'baseUrl'>): string {
  const url = new URL(account.baseUrl);
  if (account.provider === 'github' && url.hostname === 'api.github.com') return 'github.com';
  return url.host.toLowerCase();
}
