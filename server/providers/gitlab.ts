import type { JobInfo, RunStatus } from '../../shared/types';
import { getJson, getPaged, getText, type HttpOptions } from './http';
import type { Credentials, Identity, Provider, RepoBase, RepoRef, RunBase, RunDetailBase } from './types';

export const GITLAB_BASE = 'https://gitlab.com';

const api = ({ baseUrl }: Credentials) => `${baseUrl.replace(/\/+$/, '')}/api/v4`;
const headers = ({ token }: Credentials) => ({ 'private-token': token });

export function gitlabStatus(status: string | null | undefined): RunStatus {
  switch (status) {
    case 'success':
      return 'success';
    case 'failed':
      return 'failed';
    case 'canceled':
    case 'canceling':
      return 'cancelled';
    case 'skipped':
      return 'skipped';
    case 'running':
      return 'running';
    case 'manual':
      return 'waiting';
    default:
      return 'queued';
  }
}

const finished = (status: RunStatus) => status === 'success' || status === 'failed' || status === 'cancelled' || status === 'skipped';

const ms = (from: string | null | undefined, to: string | null | undefined) => {
  if (!from || !to) return null;
  const value = Date.parse(to) - Date.parse(from);
  return Number.isFinite(value) && value >= 0 ? value : null;
};

export function normalizeGitlabPipeline(raw: any, repo: RepoRef, extra: { title?: string; actor?: string } = {}): RunBase {
  const status = gitlabStatus(raw.status);
  const number = raw.iid ?? raw.id;
  const started: string | null = raw.started_at ?? raw.created_at ?? null;
  const done = finished(status);
  return {
    id: String(raw.id),
    repoId: repo.id,
    repoName: repo.fullName,
    provider: 'gitlab',
    workflow: raw.name || 'Pipeline',
    title: extra.title || `Pipeline #${number} on ${raw.ref}`,
    branch: raw.ref ?? '',
    sha: raw.sha ?? '',
    event: raw.source ?? '',
    actor: extra.actor ?? raw.user?.username ?? '',
    status,
    createdAt: raw.created_at,
    startedAt: started,
    // The list has no finish time: when it is the last update, so queue time is counted.
    durationMs: done ? (typeof raw.duration === 'number' ? raw.duration * 1000 : ms(started, raw.finished_at ?? raw.updated_at)) : null,
    attempt: 1,
    url: raw.web_url,
  };
}

export function normalizeGitlabJob(raw: any): JobInfo {
  return {
    id: String(raw.id),
    name: raw.name,
    stage: raw.stage ?? null,
    status: gitlabStatus(raw.status),
    startedAt: raw.started_at ?? null,
    completedAt: raw.finished_at ?? null,
    steps: [],
    url: raw.web_url ?? null,
  };
}

export function createGitlabProvider(http: HttpOptions = {}): Provider {
  return {
    kind: 'gitlab',
    defaultBaseUrl: GITLAB_BASE,

    async verify(credentials): Promise<Identity> {
      const { data } = await getJson<any>(`${api(credentials)}/user`, headers(credentials), http);
      return { login: data.username, name: data.name ?? null, avatarUrl: data.avatar_url ?? null, scopes: null };
    },

    async listRepos(credentials): Promise<RepoBase[]> {
      const url = `${api(credentials)}/projects?membership=true&simple=true&archived=false&order_by=last_activity_at&per_page=100`;
      const projects = await getPaged<any>(url, headers(credentials), 500, http);
      return projects.map((p) => ({
        id: String(p.id),
        fullName: p.path_with_namespace,
        description: p.description ?? null,
        private: p.visibility !== 'public',
        archived: Boolean(p.archived),
        defaultBranch: p.default_branch ?? 'main',
        pushedAt: p.last_activity_at ?? null,
        url: p.web_url,
      }));
    },

    async listRuns(credentials, repo, limit): Promise<RunBase[]> {
      const { data } = await getJson<any[]>(`${api(credentials)}/projects/${repo.id}/pipelines?per_page=${limit}&order_by=id&sort=desc`, headers(credentials), http);
      return data.map((pipeline) => normalizeGitlabPipeline(pipeline, repo));
    },

    async getRun(credentials, repo, runId): Promise<RunDetailBase> {
      const base = `${api(credentials)}/projects/${repo.id}/pipelines/${encodeURIComponent(runId)}`;
      const [pipeline, jobs] = await Promise.all([
        getJson<any>(base, headers(credentials), http),
        getPaged<any>(`${base}/jobs?per_page=100`, headers(credentials), 200, http),
      ]);
      // The subject of the commit is a nicety: a pipeline is still worth showing without it.
      const commit = await getJson<any>(`${api(credentials)}/projects/${repo.id}/repository/commits/${pipeline.data.sha}`, headers(credentials), http).catch(() => undefined);
      return {
        ...normalizeGitlabPipeline(pipeline.data, repo, { title: commit?.data?.title, actor: pipeline.data.user?.username }),
        jobs: jobs.map(normalizeGitlabJob),
      };
    },

    async fileAt(credentials, repo, ref, path): Promise<string | null> {
      return getText(`${api(credentials)}/projects/${repo.id}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`, headers(credentials), http);
    },
  };
}
