import type { ChecksState, JobInfo, ReviewState, RunStatus, StepInfo } from '../../shared/types';
import { pickVersionFiles } from '../manifest';
import { getJson, getPaged, getText, orNull, type HttpOptions } from './http';
import { ProviderError, type BranchBase, type CommitBrief, type Credentials, type Identity, type Provider, type PullRequestBase, type RepoBase, type RepoRef, type RunBase, type RunDetailBase } from './types';

export const GITHUB_API = 'https://api.github.com';

const headers = ({ token }: Credentials) => ({
  authorization: `Bearer ${token}`,
  'x-github-api-version': '2022-11-28',
  accept: 'application/vnd.github+json',
});

export function githubStatus(status: string | null | undefined, conclusion: string | null | undefined): RunStatus {
  if (status === 'completed') {
    switch (conclusion) {
      case 'success':
        return 'success';
      case 'failure':
      case 'timed_out':
      case 'startup_failure':
        return 'failed';
      case 'cancelled':
        return 'cancelled';
      case 'action_required':
        return 'waiting';
      default:
        return 'skipped';
    }
  }
  if (status === 'in_progress') return 'running';
  if (status === 'waiting') return 'waiting';
  return 'queued';
}

const ms = (from: string | null | undefined, to: string | null | undefined) => {
  if (!from || !to) return null;
  const value = Date.parse(to) - Date.parse(from);
  return Number.isFinite(value) && value >= 0 ? value : null;
};

/** GitHub cancels a run after 35 days, so a longer span between start and last update is the record being touched later, not the run. */
const LONGEST_RUN_MS = 35 * 24 * 3_600_000;
const plausible = (value: number | null) => (value !== null && value > LONGEST_RUN_MS ? null : value);

const firstLine = (text: string | null | undefined) => (text ?? '').split('\n')[0].trim();

export function normalizeGithubRun(raw: any, repo: RepoRef): RunBase {
  const status = githubStatus(raw.status, raw.conclusion);
  const startedAt: string | null = raw.run_started_at ?? raw.created_at ?? null;
  const finished = status === 'success' || status === 'failed' || status === 'cancelled' || status === 'skipped';
  return {
    id: String(raw.id),
    repoId: repo.id,
    repoName: repo.fullName,
    provider: 'github',
    workflow: raw.name ?? raw.path ?? 'Workflow',
    title: firstLine(raw.display_title) || firstLine(raw.head_commit?.message) || raw.name || 'Workflow run',
    branch: raw.head_branch ?? '',
    sha: raw.head_sha ?? '',
    event: raw.event ?? '',
    actor: raw.triggering_actor?.login ?? raw.actor?.login ?? '',
    status,
    createdAt: raw.created_at,
    startedAt,
    durationMs: finished ? plausible(ms(startedAt, raw.updated_at)) : null,
    attempt: raw.run_attempt ?? 1,
    url: raw.html_url,
  };
}

export function normalizeGithubJob(raw: any): JobInfo {
  const steps: StepInfo[] = (raw.steps ?? []).map((step: any) => ({
    name: step.name,
    status: githubStatus(step.status, step.conclusion),
    startedAt: step.started_at ?? null,
    durationMs: ms(step.started_at, step.completed_at),
  }));
  return {
    id: String(raw.id),
    name: raw.name,
    stage: null,
    status: githubStatus(raw.status, raw.conclusion),
    startedAt: raw.started_at ?? null,
    completedAt: raw.completed_at ?? null,
    steps,
    url: raw.html_url ?? null,
  };
}

/** What a commit's check runs add up to: any failure fails it, else anything unfinished keeps it pending. */
export function summariseChecks(runs: { status?: string; conclusion?: string | null }[]): ChecksState {
  if (runs.length === 0) return 'none';
  const failed = runs.some((r) => r.status === 'completed' && ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(r.conclusion ?? ''));
  if (failed) return 'failing';
  return runs.some((r) => r.status !== 'completed') ? 'pending' : 'passing';
}

/** Each reviewer's latest decision counts: a request for changes blocks, an approval helps, comments and dismissed reviews say nothing. */
export function summariseReviews(reviews: { user?: { login?: string } | null; state?: string }[], requested: number): ReviewState {
  const latest = new Map<string, string>();
  for (const r of reviews) {
    const who = r.user?.login ?? '';
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED') latest.set(who, r.state);
    else if (r.state === 'DISMISSED') latest.delete(who);
  }
  const states = [...latest.values()];
  if (states.includes('CHANGES_REQUESTED')) return 'changes-requested';
  if (states.includes('APPROVED')) return 'approved';
  return requested > 0 ? 'review-required' : 'none';
}

const PULL_BATCH = 5;

/** A commit as GitHub words it (`{ sha, commit: { message, author } }`) as the short form a list shows. */
const commitBrief = (raw: any): CommitBrief => ({
  author: raw?.commit?.author?.name ?? raw?.author?.login ?? '',
  subject: firstLine(raw?.commit?.message),
  committedAt: raw?.commit?.author?.date ?? null,
});

export function createGithubProvider(http: HttpOptions = {}): Provider {
  return {
    kind: 'github',
    defaultBaseUrl: GITHUB_API,

    async verify(credentials): Promise<Identity> {
      const { data, headers: responseHeaders } = await getJson<any>(`${credentials.baseUrl}/user`, headers(credentials), http);
      const scopes = responseHeaders.get('x-oauth-scopes');
      return {
        login: data.login,
        name: data.name ?? null,
        avatarUrl: data.avatar_url ?? null,
        scopes: scopes === null ? null : scopes.split(',').map((s) => s.trim()).filter(Boolean),
      };
    },

    async listRepos(credentials): Promise<RepoBase[]> {
      const url = `${credentials.baseUrl}/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member`;
      const repos = await getPaged<any>(url, headers(credentials), 500, { ...http, cache: credentials.cache });
      return repos.map((r) => ({
        id: r.full_name,
        fullName: r.full_name,
        description: r.description ?? null,
        private: Boolean(r.private),
        archived: Boolean(r.archived),
        defaultBranch: r.default_branch ?? 'main',
        pushedAt: r.pushed_at ?? null,
        url: r.html_url,
      }));
    },

    async listRuns(credentials, repo, limit): Promise<RunBase[]> {
      const { data } = await getJson<any>(`${credentials.baseUrl}/repos/${repo.id}/actions/runs?per_page=${limit}`, headers(credentials), { ...http, cache: credentials.cache });
      return (data.workflow_runs ?? []).map((run: any) => normalizeGithubRun(run, repo));
    },

    async getRun(credentials, repo, runId): Promise<RunDetailBase> {
      const base = `${credentials.baseUrl}/repos/${repo.id}/actions/runs/${encodeURIComponent(runId)}`;
      const [run, jobs] = await Promise.all([
        getJson<any>(base, headers(credentials), http),
        getJson<any>(`${base}/jobs?per_page=100`, headers(credentials), http),
      ]);
      return { ...normalizeGithubRun(run.data, repo), jobs: (jobs.data.jobs ?? []).map(normalizeGithubJob) };
    },

    async listPullRequests(credentials, repo, limit): Promise<PullRequestBase[]> {
      const options = { ...http, cache: credentials.cache };
      const { data } = await getJson<any[]>(`${credentials.baseUrl}/repos/${repo.id}/pulls?state=open&per_page=${limit}&sort=updated&direction=desc`, headers(credentials), options);
      const out: PullRequestBase[] = [];
      for (let i = 0; i < data.length; i += PULL_BATCH) {
        out.push(
          ...(await Promise.all(
            data.slice(i, i + PULL_BATCH).map(async (pr): Promise<PullRequestBase> => {
              // Checks and reviews are extras: a pull request is still worth listing when either cannot be read.
              const [checks, reviews] = await Promise.all([
                getJson<any>(`${credentials.baseUrl}/repos/${repo.id}/commits/${encodeURIComponent(pr.head?.sha ?? '')}/check-runs?per_page=100`, headers(credentials), options).catch(() => undefined),
                getJson<any[]>(`${credentials.baseUrl}/repos/${repo.id}/pulls/${pr.number}/reviews?per_page=100`, headers(credentials), options).catch(() => undefined),
              ]);
              return {
                id: String(pr.number),
                repoId: repo.id,
                repoName: repo.fullName,
                provider: 'github',
                number: pr.number,
                title: firstLine(pr.title) || `Pull request ${pr.number}`,
                author: pr.user?.login ?? '',
                branch: pr.head?.ref ?? '',
                base: pr.base?.ref ?? '',
                draft: Boolean(pr.draft),
                createdAt: pr.created_at,
                updatedAt: pr.updated_at ?? pr.created_at,
                url: pr.html_url,
                checks: checks ? summariseChecks(checks.data.check_runs ?? []) : 'none',
                review: reviews ? summariseReviews(reviews.data, (pr.requested_reviewers ?? []).length) : 'none',
              };
            }),
          )),
        );
      }
      return out;
    },

    async listBranches(credentials, repo, limit): Promise<BranchBase[]> {
      const branches = await getPaged<any>(`${credentials.baseUrl}/repos/${repo.id}/branches?per_page=100`, headers(credentials), limit, { ...http, cache: credentials.cache });
      return branches.map((b) => ({ name: b.name, sha: b.commit?.sha ?? '', protected: Boolean(b.protected), commit: null }));
    },

    async getBranch(credentials, repo, name): Promise<BranchBase | null> {
      const found = await orNull(() => getJson<any>(`${credentials.baseUrl}/repos/${repo.id}/branches/${encodeURIComponent(name)}`, headers(credentials), http));
      return found ? { name: found.data.name ?? name, sha: found.data.commit?.sha ?? '', protected: Boolean(found.data.protected), commit: commitBrief(found.data.commit) } : null;
    },

    async getCommit(credentials, repo, sha): Promise<CommitBrief | null> {
      const found = await orNull(() => getJson<any>(`${credentials.baseUrl}/repos/${repo.id}/commits/${encodeURIComponent(sha)}`, headers(credentials), http));
      return found ? commitBrief(found.data) : null;
    },

    async compare(credentials, repo, base, head): Promise<{ ahead: number; behind: number } | null> {
      const found = await orNull(() => getJson<any>(`${credentials.baseUrl}/repos/${repo.id}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=1`, headers(credentials), http));
      return found ? { ahead: Number(found.data.ahead_by) || 0, behind: Number(found.data.behind_by) || 0 } : null;
    },

    async findVersionFiles(credentials, repo, ref): Promise<string[]> {
      try {
        const { data } = await getJson<any>(`${credentials.baseUrl}/repos/${repo.id}/git/trees/${encodeURIComponent(ref)}?recursive=1`, headers(credentials), http);
        return pickVersionFiles((data.tree ?? []).filter((e: any) => e.type === 'blob').map((e: any) => String(e.path)));
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'not-found') return [];
        throw error;
      }
    },

    async fileAt(credentials, repo, ref, path): Promise<string | null> {
      const where = path.split('/').map(encodeURIComponent).join('/');
      return getText(`${credentials.baseUrl}/repos/${repo.id}/contents/${where}?ref=${encodeURIComponent(ref)}`, { ...headers(credentials), accept: 'application/vnd.github.raw+json' }, http);
    },
  };
}
