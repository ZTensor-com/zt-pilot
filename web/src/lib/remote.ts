/** The address and path of a remote written as https://host/path, ssh://git@host/path or git@host:path. Anything else is not a place a pull request can be opened. */
function parseRemote(remote: string): { host: string; path: string } | null {
  const text = remote.trim();
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)([^\s]+)$/.exec(text);
  let host: string;
  let path: string;
  if (/^(https?|ssh):\/\//i.test(text)) {
    try {
      const url = new URL(text);
      host = url.hostname;
      path = url.pathname;
    } catch {
      return null;
    }
  } else if (scp && !text.startsWith('/') && !text.startsWith('.')) {
    host = scp[1];
    path = scp[2];
  } else return null;
  path = path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = path.split('/');
  if (parts.length < 2 || parts.some((p) => !/^[\w.-]+$/.test(p) || p === '.' || p === '..')) return null;
  return { host: host.toLowerCase(), path: parts.join('/') };
}

/**
 * Where to start a pull request (GitHub) or merge request (GitLab) for a pushed branch, on the provider's own site. Null for a
 * host that is not clearly one of the two, so the app never guesses at an address. Nothing is sent: the page just opens.
 */
export function pullRequestUrl(remote: string, branch: string): string | null {
  const parsed = parseRemote(remote);
  if (!parsed || !branch) return null;
  if (parsed.host === 'github.com') {
    if (parsed.path.split('/').length !== 2) return null;
    return `https://github.com/${parsed.path}/compare/${branch.split('/').map(encodeURIComponent).join('/')}?expand=1`;
  }
  if (parsed.host === 'gitlab.com' || parsed.host.startsWith('gitlab.')) {
    return `https://${parsed.host}/${parsed.path}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`;
  }
  return null;
}
