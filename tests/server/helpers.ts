import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JobInfo, ProviderKind } from '../../shared/types';
import { ProviderError, type BranchBase, type CommitBrief, type Provider, type PullRequestBase, type RunBase } from '../../server/providers/types';
import type { GithubDeviceApi } from '../../server/oauth';
import { pickVersionFiles } from '../../server/manifest';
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
    /** Other files by commit, then by path, for the version files that are not pom.xml. */
    files?: Record<string, Record<string, string | ProviderError>>;
    /** The jobs of a run by run id. A run that is not listed has none; a ProviderError is thrown. */
    jobs?: Record<string, JobInfo[] | ProviderError>;
    /** Open pull requests by repository. A ProviderError is thrown. */
    pulls?: Record<string, PullRequestBase[] | ProviderError>;
    /** Every file path in a commit's tree, for finding version files in folders. A ProviderError is thrown. */
    tree?: Record<string, string[] | ProviderError>;
    /** The branches of a repository by repository id. A ProviderError is thrown. */
    branches?: Record<string, BranchBase[] | ProviderError>;
    /** What a commit says, by commit. A commit that is not listed is not found (null); a ProviderError is thrown. */
    commits?: Record<string, CommitBrief | ProviderError>;
    /** How far a commit is ahead and behind another, by "base...head". Not listed is not found (null); a ProviderError is thrown. */
    compares?: Record<string, { ahead: number; behind: number } | ProviderError>;
  } = {},
) {
  const calls = { verify: 0, listRepos: 0, listRuns: 0, getRun: 0, fileAt: [] as string[], paths: [] as string[], listPullRequests: 0, findVersionFiles: 0, listBranches: 0, getBranch: 0, getCommit: 0, compare: 0 };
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
    async findVersionFiles(_c, _repo, ref) {
      calls.findVersionFiles++;
      const answer = script.tree?.[ref] ?? [];
      if (answer instanceof ProviderError) throw answer;
      return pickVersionFiles(answer);
    },
    async listPullRequests(_c, repo) {
      calls.listPullRequests++;
      const answer = script.pulls?.[repo.id] ?? [];
      if (answer instanceof ProviderError) throw answer;
      return answer;
    },
    async listBranches(_c, repo, limit) {
      calls.listBranches++;
      const answer = script.branches?.[repo.id] ?? [];
      if (answer instanceof ProviderError) throw answer;
      return answer.slice(0, limit);
    },
    async getBranch(_c, repo, name) {
      calls.getBranch++;
      const answer = script.branches?.[repo.id] ?? [];
      if (answer instanceof ProviderError) throw answer;
      return answer.find((b) => b.name === name) ?? null;
    },
    async getCommit(_c, _repo, sha) {
      calls.getCommit++;
      const answer = script.commits?.[sha] ?? null;
      if (answer instanceof ProviderError) throw answer;
      return answer;
    },
    async compare(_c, _repo, base, head) {
      calls.compare++;
      const answer = script.compares?.[`${base}...${head}`] ?? null;
      if (answer instanceof ProviderError) throw answer;
      return answer;
    },
    async fileAt(_c, _repo, ref, path) {
      calls.fileAt.push(ref);
      calls.paths.push(`${ref}:${path}`);
      const answer = path === 'pom.xml' ? script.poms?.[ref] : script.files?.[ref]?.[path];
      if (answer instanceof ProviderError) throw answer;
      return answer ?? null;
    },
    async getRun(_c, repo, id) {
      calls.getRun++;
      const jobs = script.jobs?.[id] ?? [];
      if (jobs instanceof ProviderError) throw jobs;
      return { ...run({ id, repoId: repo.id, repoName: repo.fullName }), jobs };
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

export const pull = (over: Partial<PullRequestBase> = {}): PullRequestBase => ({
  id: '5',
  repoId: 'o/r',
  repoName: 'o/r',
  provider: 'github',
  number: 5,
  title: 'Add a thing',
  author: 'ada',
  branch: 'feat/thing',
  base: 'main',
  draft: false,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  url: 'https://github.com/o/r/pull/5',
  checks: 'passing',
  review: 'none',
  ...over,
});
