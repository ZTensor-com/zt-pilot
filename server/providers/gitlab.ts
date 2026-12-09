import type { ChecksState, JobInfo, ReviewState, RunStatus } from '../../shared/types';
import { pickVersionFiles } from '../manifest';
import { getJson, getPaged, getText, orNull, type HttpOptions } from './http';
import { ProviderError, type BranchBase, type CommitBrief, type Credentials, type Identity, type Provider, type PullRequestBase, type RepoBase, type RepoRef, type RunBase, type RunDetailBase } from './types';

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

/** What a merge request's pipeline says. A status this app does not know counts as saying nothing. */
export function pipelineChecks(status: string): ChecksState {
  if (status === 'success') return 'passing';
  if (status === 'failed' || status === 'canceled') return 'failing';
  if (['running', 'pending', 'created', 'manual', 'preparing', 'scheduled', 'waiting_for_resource'].includes(status)) return 'pending';
  return 'none';
}

/** Without a pipeline in the list, the merge status still hints at it. */
const mergeStatusChecks = (detailed: string): ChecksState => (detailed === 'ci_still_running' ? 'pending' : detailed === 'ci_must_pass' ? 'failing' : 'none');
/** The list does not say who approved, so the most it can say is that approval or changes are wanted. */
const mergeStatusReview = (detailed: string): ReviewState => (detailed === 'not_approved' ? 'review-required' : detailed === 'requested_changes' ? 'changes-requested' : 'none');

/** A commit as GitLab words it, as the short form a list shows. */
const commitBrief = (raw: any): CommitBrief => ({
  author: raw?.author_name ?? '',
  subject: (raw?.title ?? '').split('\n')[0].trim(),
  committedAt: raw?.committed_date ?? raw?.created_at ?? null,
});

const branchOf = (raw: any): BranchBase => ({ name: raw.name, sha: raw.commit?.id ?? '', protected: Boolean(raw.protected), commit: raw.commit ? commitBrief(raw.commit) : null });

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
      const projects = await getPaged<any>(url, headers(credentials), 500, { ...http, cache: credentials.cache });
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
      const { data } = await getJson<any[]>(`${api(credentials)}/projects/${repo.id}/pipelines?per_page=${limit}&order_by=id&sort=desc`, headers(credentials), { ...http, cache: credentials.cache });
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

    async listPullRequests(credentials, repo, limit): Promise<PullRequestBase[]> {
      const { data } = await getJson<any[]>(`${api(credentials)}/projects/${repo.id}/merge_requests?state=opened&per_page=${limit}&order_by=updated_at&sort=desc`, headers(credentials), { ...http, cache: credentials.cache });
      return data.map((mr): PullRequestBase => {
        const detailed: string = mr.detailed_merge_status ?? '';
        return {
          id: String(mr.iid),
          repoId: repo.id,
          repoName: repo.fullName,
          provider: 'gitlab',
          number: mr.iid,
          title: (mr.title ?? '').split('\n')[0].trim() || `Merge request ${mr.iid}`,
          author: mr.author?.username ?? '',
          branch: mr.source_branch ?? '',
          base: mr.target_branch ?? '',
          draft: Boolean(mr.draft || mr.work_in_progress),
          createdAt: mr.created_at,
          updatedAt: mr.updated_at ?? mr.created_at,
          url: mr.web_url,
          checks: mr.head_pipeline?.status ? pipelineChecks(mr.head_pipeline.status) : mergeStatusChecks(detailed),
          review: mergeStatusReview(detailed),
        };
      });
    },

    async listBranches(credentials, repo, limit): Promise<BranchBase[]> {
      const branches = await getPaged<any>(`${api(credentials)}/projects/${repo.id}/repository/branches?per_page=100`, headers(credentials), limit, { ...http, cache: credentials.cache });
      return branches.map(branchOf);
    },

    async getBranch(credentials, repo, name): Promise<BranchBase | null> {
      const found = await orNull(() => getJson<any>(`${api(credentials)}/projects/${repo.id}/repository/branches/${encodeURIComponent(name)}`, headers(credentials), http));
      return found ? branchOf(found.data) : null;
    },

    async getCommit(credentials, repo, sha): Promise<CommitBrief | null> {
      const found = await orNull(() => getJson<any>(`${api(credentials)}/projects/${repo.id}/repository/commits/${encodeURIComponent(sha)}`, headers(credentials), http));
      return found ? commitBrief(found.data) : null;
    },

    async compare(credentials, repo, base, head): Promise<{ ahead: number; behind: number } | null> {
      // GitLab lists the commits between two refs but does not count them, so each direction is one request.
      const between = (from: string, to: string) => getJson<any>(`${api(credentials)}/projects/${repo.id}/repository/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, headers(credentials), http);
      const found = await orNull(() => Promise.all([between(base, head), between(head, base)]));
      return found ? { ahead: (found[0].data.commits ?? []).length, behind: (found[1].data.commits ?? []).length } : null;
    },

    async findVersionFiles(credentials, repo, ref): Promise<string[]> {
      try {
        const entries = await getPaged<any>(`${api(credentials)}/projects/${repo.id}/repository/tree?recursive=true&per_page=100&ref=${encodeURIComponent(ref)}`, headers(credentials), 1000, http);
        return pickVersionFiles(entries.filter((e) => e.type === 'blob').map((e) => String(e.path)));
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'not-found') return [];
        throw error;
      }
    },

    async fileAt(credentials, repo, ref, path): Promise<string | null> {
      return getText(`${api(credentials)}/projects/${repo.id}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`, headers(credentials), http);
    },
  };
}
