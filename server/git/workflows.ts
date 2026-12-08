import { parse } from 'yaml';
import type { Commit, PushPreview, WorkflowHit } from '../../shared/git';
import { defaultBranch, defaultRemote, log, status } from './reads';
import { LOG_FORMAT, parseLog } from './parse';
import type { GitRepo } from './repo';

/** A GitHub Actions filter pattern, as a regular expression. `*` stops at a slash, `**` does not. */
export function globToRegExp(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') {
          i++;
          out += '(?:.*/)?';
        } else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '+') out += '\\+';
    else if (c === '[') {
      const end = pattern.indexOf(']', i);
      if (end > i) {
        out += `[${pattern.slice(i + 1, end).replace(/\\/g, '\\\\')}]`;
        i = end;
      } else out += '\\[';
    } else out += c.replace(/[.^$(){}|\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** Patterns are tried in order; a `!` pattern takes a match back. True when the last pattern that matched was positive. */
export function matchesFilter(patterns: readonly string[], value: string): boolean {
  let matched = false;
  for (const raw of patterns) {
    const negate = raw.startsWith('!');
    if (globToRegExp(negate ? raw.slice(1) : raw).test(value)) matched = !negate;
  }
  return matched;
}

const list = (value: unknown): string[] | undefined => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined);

export const DEPLOY_WORDS = /(^|[^a-z])(deploy|deployment|release|prod|production|publish|ship)([^a-z]|$)/i;
const SKIP = /\[(skip ci|ci skip|no ci|skip actions|actions skip)\]/i;

export interface PushFacts {
  branch: string;
  /** Files the push changes, or null when that could not be worked out. */
  files: string[] | null;
  /** The newest commit's message, to honour "[skip ci]". */
  headMessage: string;
}

interface GithubTrigger {
  /** Does a push of a branch start it. */
  push: 'yes' | 'no' | 'may';
  pullRequest: boolean;
  why: string;
}

function pushTrigger(on: unknown, facts: PushFacts): GithubTrigger {
  const events: Record<string, any> = {};
  if (typeof on === 'string') events[on] = null;
  else if (Array.isArray(on)) for (const e of on) events[String(e)] = null;
  else if (on && typeof on === 'object') Object.assign(events, on);
  const pullRequest = 'pull_request' in events || 'pull_request_target' in events;
  if (!('push' in events)) return { push: 'no', pullRequest, why: '' };
  const cfg = events.push && typeof events.push === 'object' ? events.push : {};
  const branches = list(cfg.branches);
  const branchesIgnore = list(cfg['branches-ignore']);
  const tagsOnly = !branches && !branchesIgnore && (list(cfg.tags) || list(cfg['tags-ignore']));
  if (tagsOnly) return { push: 'no', pullRequest, why: '' };
  if (branches && !matchesFilter(branches, facts.branch)) return { push: 'no', pullRequest, why: '' };
  if (branchesIgnore && matchesFilter(branchesIgnore, facts.branch)) return { push: 'no', pullRequest, why: '' };
  const paths = list(cfg.paths);
  const pathsIgnore = list(cfg['paths-ignore']);
  const where = branches ? `pushes to ${facts.branch} (matches ${branches.join(', ')})` : `pushes to any branch`;
  if (paths || pathsIgnore) {
    if (!facts.files) return { push: 'may', pullRequest, why: `${where}, with path filters that could not be checked` };
    if (paths && !facts.files.some((f) => matchesFilter(paths, f))) return { push: 'no', pullRequest, why: '' };
    if (pathsIgnore && !facts.files.some((f) => !matchesFilter(pathsIgnore, f))) return { push: 'no', pullRequest, why: '' };
    return { push: 'yes', pullRequest, why: `${where}, and a changed file matches its path filter` };
  }
  return { push: 'yes', pullRequest, why: where };
}

/** Which workflows in these files a push would start. Best effort: the result says what it could not decide. */
export function evaluateWorkflows(files: { path: string; text: string }[], facts: PushFacts, defaultBranchName: string | null): { hits: WorkflowHit[]; notes: string[] } {
  const hits: WorkflowHit[] = [];
  const notes: string[] = [];
  if (SKIP.test(facts.headMessage)) {
    notes.push('The newest commit message contains a skip marker such as [skip ci], so GitHub will not start workflows for this push.');
    return { hits, notes };
  }
  for (const file of files) {
    let doc: any;
    try {
      doc = parse(file.text);
    } catch {
      notes.push(`${file.path} could not be read as YAML, so it was left out.`);
      continue;
    }
    if (!doc || typeof doc !== 'object') continue;
    if (file.path === '.gitlab-ci.yml') {
      hits.push(gitlabHit(doc));
      continue;
    }
    const name = typeof doc.name === 'string' ? doc.name : file.path.split('/').pop()!.replace(/\.ya?ml$/, '');
    // YAML 1.1 reads a bare `on` key as the boolean true; the yaml package keeps it as "on", but be safe.
    const on = doc.on ?? doc[true as unknown as string];
    const trigger = pushTrigger(on, facts);
    const environments = Object.values<any>(doc.jobs ?? {}).map((j) => (typeof j?.environment === 'string' ? j.environment : j?.environment?.name)).filter(Boolean);
    const looksLikeDeploy = DEPLOY_WORDS.test(`${name} ${file.path}`) || environments.some((e: string) => /prod/i.test(e));
    if (trigger.push !== 'no') hits.push({ name, file: file.path, provider: 'github', certainty: trigger.push === 'yes' ? 'will' : 'may', looksLikeDeploy, why: trigger.why });
    else if (trigger.pullRequest && facts.branch !== defaultBranchName) hits.push({ name, file: file.path, provider: 'github', certainty: 'may', looksLikeDeploy, why: 'runs for pull requests, so it starts if this branch has one open' });
  }
  return { hits, notes };
}

function gitlabHit(doc: any): WorkflowHit {
  const jobs = Object.entries<any>(doc).filter(([key, value]) => value && typeof value === 'object' && !['default', 'workflow', 'variables', 'stages', 'include', 'image', 'services', 'cache', 'before_script', 'after_script'].includes(key) && !key.startsWith('.'));
  const conditional = !!doc.workflow?.rules || jobs.some(([, job]) => job.rules || job.only || job.except);
  const deploy = jobs.some(([key, job]) => DEPLOY_WORDS.test(`${key} ${job.stage ?? ''}`) || /prod/i.test(typeof job.environment === 'string' ? job.environment : (job.environment?.name ?? '')));
  return {
    name: 'GitLab pipeline',
    file: '.gitlab-ci.yml',
    provider: 'gitlab',
    certainty: conditional ? 'may' : 'will',
    looksLikeDeploy: deploy,
    why: conditional ? 'its jobs use rules, only or except, which are not evaluated here' : 'a pipeline starts for every push',
  };
}

/** What a push of this branch would send and start. */
export async function pushPreview(repo: GitRepo, options: { remote?: string; branch?: string } = {}): Promise<PushPreview> {
  const st = await status(repo);
  const branch = options.branch ?? st.branch;
  const remote = options.remote ?? (await defaultRemote(repo, branch));
  const preview: PushPreview = { branch, remote, upstream: branch === st.branch ? st.upstream : null, commits: [], files: [], toDefaultBranch: false, workflows: [], notes: [] };
  if (!branch) {
    preview.notes.push('You are on a detached commit, so there is nothing to push.');
    return preview;
  }
  const defaultName = await defaultBranch(repo, remote);
  preview.toDefaultBranch = defaultName === branch;

  let commits: Commit[] = [];
  let range: string | null = null;
  if (preview.upstream && (await repo.try(['rev-parse', '--verify', '--quiet', preview.upstream]))) range = `${preview.upstream}..${branch}`;
  else if (remote) range = `${branch} --not --remotes=${remote}`;
  commits = range ? await rangeLog(repo, range.split(' ')) : await log(repo, { limit: 100, ref: branch });
  preview.commits = commits;

  let files: string[] | null = null;
  if (commits.length) {
    const base = preview.upstream ? ((await repo.try(['merge-base', preview.upstream, branch])) ?? '').trim() : '';
    const out = base ? await repo.try(['diff', '--name-only', '-z', base, branch]) : await repo.try(['ls-tree', '-r', '--name-only', '-z', branch]);
    files = out === null ? null : out.split('\0').filter(Boolean);
    if (files && !base && remote) {
      // A new branch: compare with where it forked from the remote's default branch, when that is known.
      const tip = defaultName ? ((await repo.try(['merge-base', `${remote}/${defaultName}`, branch])) ?? '').trim() : '';
      if (tip) {
        const diffed = await repo.try(['diff', '--name-only', '-z', tip, branch]);
        files = diffed === null ? files : diffed.split('\0').filter(Boolean);
      }
    }
  } else preview.notes.push('There is nothing new to push.');
  if (files && files.length > 2000) preview.notes.push(`This push changes ${files.length} files; only the first 2000 are listed.`);
  preview.files = (files ?? []).slice(0, 2000);

  if (!commits.length) return preview;
  const tree = await repo.try(['ls-tree', '-r', '--name-only', '-z', branch, '--', '.github/workflows', '.gitlab-ci.yml']);
  const paths = (tree ?? '').split('\0').filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p) || p === '.gitlab-ci.yml');
  const texts: { path: string; text: string }[] = [];
  for (const path of paths) {
    const text = await repo.try(['show', `${branch}:${path}`]);
    if (text !== null) texts.push({ path, text });
  }
  const { hits, notes } = evaluateWorkflows(texts, { branch, files, headMessage: commits[0]?.subject ?? '' }, defaultName);
  preview.workflows = hits;
  preview.notes.push(...notes);
  if (hits.length) preview.notes.push('This is read from the workflow files and is a best guess; GitHub and GitLab make the final decision.');
  return preview;
}

async function rangeLog(repo: GitRepo, rangeArgs: string[]): Promise<Commit[]> {
  const result = await repo.read(['log', `--format=${LOG_FORMAT}`, '--max-count=100', ...rangeArgs], { allowFail: true });
  return result.code === 0 ? parseLog(result.stdout, []) : [];
}
