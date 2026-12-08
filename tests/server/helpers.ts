import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderKind } from '../../shared/types';
import { ProviderError, type Provider, type RunBase } from '../../server/providers/types';
import type { GithubDeviceApi } from '../../server/oauth';
import { Service } from '../../server/service';

export const tempHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zt-pilot-test-'));

export const run = (over: Partial<RunBase> = {}): RunBase => ({
  id: '1',
  repoId: 'o/r',
  repoName: 'o/r',
  provider: 'github',
  workflow: 'ci',
  title: 'Change',
  branch: 'main',
  sha: 'abc',
  event: 'push',
  actor: 'ada',
  status: 'success',
  createdAt: '2026-12-01T10:00:00.000Z',
  startedAt: '2026-12-01T10:00:00.000Z',
  durationMs: 60_000,
  attempt: 1,
  url: 'https://x.test/1',
  ...over,
});

/** A provider whose answers a test sets, and whose calls it can count. */
export function fakeProvider(
  kind: ProviderKind,
  script: {
    tokens?: Record<string, string>;
    runs?: Record<string, RunBase[] | ProviderError>;
    /** The text of pom.xml by commit. A commit that is not listed has no pom.xml; a ProviderError is thrown. */
    poms?: Record<string, string | ProviderError>;
  } = {},
) {
  const calls = { verify: 0, listRepos: 0, listRuns: 0, getRun: 0, fileAt: [] as string[] };
  const provider: Provider = {
    kind,
    defaultBaseUrl: `https://${kind}.test`,
    async verify({ token }) {
      calls.verify++;
      const login = script.tokens?.[token];
      if (!login) throw new ProviderError('unauthorized', 'nope');
      return { login, name: login.toUpperCase(), avatarUrl: null, scopes: ['repo'] };
    },
    async listRepos() {
      calls.listRepos++;
      return Object.keys(script.runs ?? {}).map((id) => ({ id, fullName: id, description: null, private: true, archived: false, defaultBranch: 'main', pushedAt: null, url: `https://x.test/${id}` }));
    },
    async listRuns(_c, repo) {
      calls.listRuns++;
      const answer = script.runs?.[repo.id] ?? [];
      if (answer instanceof ProviderError) throw answer;
      return answer;
    },
    async fileAt(_c, _repo, ref) {
      calls.fileAt.push(ref);
      const answer = script.poms?.[ref];
      if (answer instanceof ProviderError) throw answer;
      return answer ?? null;
    },
    async getRun(_c, repo, id) {
      calls.getRun++;
      return { ...run({ id, repoId: repo.id, repoName: repo.fullName }), jobs: [] };
    },
  };
  return { provider, calls };
}

export function makeService(over: { github?: ReturnType<typeof fakeProvider>; gitlab?: ReturnType<typeof fakeProvider>; now?: () => number; oauth?: GithubDeviceApi; githubClientId?: string; defaultGithubClientId?: string } = {}) {
  const github = over.github ?? fakeProvider('github', { tokens: { 'ghp-ada': 'ada', 'ghp-bob': 'bob' }, runs: { 'o/r': [run()], 'o/s': [run({ id: '2', repoId: 'o/s', repoName: 'o/s' })] } });
  const gitlab = over.gitlab ?? fakeProvider('gitlab', { tokens: { 'glpat-cy': 'cy' }, runs: { '7': [run({ id: '9', provider: 'gitlab', repoId: '7', repoName: 'g/p', createdAt: '2026-11-30T10:00:00.000Z' })] } });
  const home = tempHome();
  const service = new Service({ home, providers: { github: github.provider, gitlab: gitlab.provider }, now: over.now ?? (() => Date.parse('2026-12-08T12:00:00Z')), oauth: over.oauth, githubClientId: over.githubClientId, defaultGithubClientId: over.defaultGithubClientId });
  return { service, home, github, gitlab };
}
