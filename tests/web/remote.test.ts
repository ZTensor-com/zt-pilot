import { describe, expect, it } from 'vitest';
import { pullRequestUrl } from '../../web/src/lib/remote';

describe('pullRequestUrl', () => {
  it.each([
    ['https://github.com/octo/pilot.git', 'https://github.com/octo/pilot/compare/feat/x?expand=1'],
    ['https://github.com/octo/pilot', 'https://github.com/octo/pilot/compare/feat/x?expand=1'],
    ['git@github.com:octo/pilot.git', 'https://github.com/octo/pilot/compare/feat/x?expand=1'],
    ['ssh://git@github.com/octo/pilot.git', 'https://github.com/octo/pilot/compare/feat/x?expand=1'],
    ['https://ghp_secret@github.com/octo/pilot.git/', 'https://github.com/octo/pilot/compare/feat/x?expand=1'],
  ])('opens a GitHub compare page for %s', (remote, url) => expect(pullRequestUrl(remote, 'feat/x')).toBe(url));

  it.each([
    ['https://gitlab.com/group/pilot.git', 'https://gitlab.com/group/pilot/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx'],
    ['git@gitlab.com:group/sub/pilot.git', 'https://gitlab.com/group/sub/pilot/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx'],
    ['https://gitlab.example.org/group/pilot.git', 'https://gitlab.example.org/group/pilot/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx'],
  ])('opens a new merge request on GitLab for %s', (remote, url) => expect(pullRequestUrl(remote, 'feat/x')).toBe(url));

  it('encodes a branch name with odd characters, so it cannot change the address', () => {
    expect(pullRequestUrl('https://github.com/o/r.git', 'a b#c?d')).toBe('https://github.com/o/r/compare/a%20b%23c%3Fd?expand=1');
  });

  it('is null for a host it does not know, a local path, or something that is not an address', () => {
    for (const remote of ['https://example.com/o/r.git', '/Users/me/origin.git', '../origin', 'not a url', '', 'file:///tmp/x.git', 'https://github.com/only-one-part']) {
      expect(pullRequestUrl(remote, 'feat/x'), remote).toBeNull();
    }
  });

  it('is null without a branch', () => expect(pullRequestUrl('https://github.com/o/r.git', '')).toBeNull());

  it('is null for a path that tries to leave the repository', () => {
    expect(pullRequestUrl('https://github.com/o/../r.git', 'x')).toBeNull();
  });
});
