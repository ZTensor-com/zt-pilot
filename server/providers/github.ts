import type { JobInfo, RunStatus, StepInfo } from '../../shared/types';
import { getJson, getPaged, getText, type HttpOptions } from './http';
import type { Credentials, Identity, Provider, RepoBase, RepoRef, RunBase, RunDetailBase } from './types';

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
    durationMs: finished ? ms(startedAt, raw.updated_at) : null,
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
      const repos = await getPaged<any>(url, headers(credentials), 500, http);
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
      const { data } = await getJson<any>(`${credentials.baseUrl}/repos/${repo.id}/actions/runs?per_page=${limit}`, headers(credentials), http);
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

    async fileAt(credentials, repo, ref, path): Promise<string | null> {
      const where = path.split('/').map(encodeURIComponent).join('/');
      return getText(`${credentials.baseUrl}/repos/${repo.id}/contents/${where}?ref=${encodeURIComponent(ref)}`, { ...headers(credentials), accept: 'application/vnd.github.raw+json' }, http);
    },
  };
}
