import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { LogQuery, BlameLine, Branch, Commit, CommitDetail, Diff, GitInfo, GitStatus, Identity, ReflogEntry, Remote, Stash, Submodule, Tag, Worktree } from '../../shared/git';
import { InvalidName, repoPath, revision, sha as checkSha } from './names';
import { LOG_FORMAT, parseBlame, parseBranches, parseDiff, parseLog, parseReflog, parseRemotes, parseStashes, parseStatus, parseSubmodules, parseTags, parseWorktrees } from './parse';
import { GitRepo } from './repo';
import { runGit } from './run';

const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color'];
const MAX_DIFF_BYTES = 2 * 1024 * 1024;

export async function gitInfo(): Promise<GitInfo> {
  try {
    const v = await runGit(process.cwd(), ['--version'], { timeoutMs: 10_000 });
    const lfs = await runGit(process.cwd(), ['lfs', 'version'], { timeoutMs: 10_000, allowFail: true });
    return { version: v.stdout.trim().replace(/^git version /, ''), lfs: lfs.code === 0 };
  } catch {
    return { version: null, lfs: false };
  }
}

export async function status(repo: GitRepo, limit = 5000): Promise<GitStatus> {
  const result = await repo.read(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  const parsed = parseStatus(result.stdout, limit);
  const state = repo.inProgress();
  return { ...parsed, hasCommits: parsed.head !== null, inProgress: state.kind, ...(state.step ? { step: state.step } : {}) };
}

export async function remoteNames(repo: GitRepo): Promise<string[]> {
  return ((await repo.try(['remote'])) ?? '').split('\n').filter(Boolean);
}

export async function log(repo: GitRepo, query: LogQuery = {}): Promise<Commit[]> {
  const limit = Math.min(Math.max(query.limit ?? 100, 1), 1000);
  const args = ['log', `--format=${LOG_FORMAT}`, '--topo-order', `--max-count=${limit}`, `--skip=${Math.max(query.skip ?? 0, 0)}`];
  if (query.all) args.push('--all');
  if (query.search) args.push('-i', '--fixed-strings', `--grep=${query.search}`);
  if (query.author) args.push('-i', `--author=${query.author}`);
  if (query.ref && !query.all) args.push(revision(query.ref, 'branch'));
  // A repository with no commits has nothing to list; that is not an error.
  if (query.path) args.push('--follow', '--', repoPath(query.path));
  const result = await repo.read(args, { allowFail: true });
  if (result.code !== 0) {
    if (/does not have any commits yet|unknown revision/.test(result.stderr)) return [];
    throw new Error(result.stderr.trim() || 'Could not read the history.');
  }
  return parseLog(result.stdout, await remoteNames(repo));
}

const DETAIL_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%s%x1f%b%x1f%cn%x1f%cI%x1e';

export async function commitDetail(repo: GitRepo, commit: string): Promise<CommitDetail> {
  const id = checkSha(commit);
  const shown = await repo.read(['show', '-s', `--format=${DETAIL_FORMAT}`, id]);
  const [head] = parseLog(shown.stdout, await remoteNames(repo));
  if (!head) throw new InvalidName('That commit was not found.');
  const fields = shown.stdout.split('\x1e')[0].replace(/^\n/, '').split('\x1f');
  const diff = await commitDiff(repo, head);
  return { ...head, body: (fields[7] ?? '').trim(), committer: fields[8] ?? head.author, committedAt: fields[9] ?? head.date, diff };
}

async function commitDiff(repo: GitRepo, commit: Commit): Promise<Diff> {
  const args = commit.parents.length === 0 ? ['show', '--format=', '-M', '--patch', ...DIFF_FLAGS, commit.sha] : ['diff', '-M', ...DIFF_FLAGS, commit.parents[0], commit.sha];
  const result = await repo.read(args, { maxBytes: MAX_DIFF_BYTES });
  return parseDiff(result.stdout, result.truncated);
}

export interface DiffQuery {
  /** The staged changes (index against HEAD) rather than the unstaged ones. */
  staged?: boolean;
  path?: string;
}

/** Whether a file looks like text: no NUL in its first 8000 bytes, the same test Git uses. */
function looksBinary(file: string): boolean {
  const buffer = readFileSync(file).subarray(0, 8000);
  return buffer.includes(0);
}

/** The diff of one new, untracked file, as if it were added. */
export async function untrackedDiff(repo: GitRepo, path: string): Promise<Diff> {
  const clean = repoPath(path);
  const full = join(repo.root, clean);
  let size = 0;
  try {
    size = statSync(full).size;
  } catch {
    return { files: [], truncated: false };
  }
  if (!statSync(full).isFile()) return { files: [], truncated: false };
  if (size > MAX_DIFF_BYTES || looksBinary(full)) return { files: [{ path: clean, status: 'added', binary: true, additions: 0, deletions: 0, hunks: [] }], truncated: size > MAX_DIFF_BYTES };
  const result = await repo.read(['diff', '--no-index', ...DIFF_FLAGS, '--', '/dev/null', clean], { allowFail: true, maxBytes: MAX_DIFF_BYTES });
  return parseDiff(result.stdout, result.truncated);
}

export async function diff(repo: GitRepo, query: DiffQuery = {}): Promise<Diff> {
  const args = ['diff', ...(query.staged ? ['--cached', '-M'] : []), ...DIFF_FLAGS];
  if (query.path) args.push('--', repoPath(query.path));
  const result = await repo.read(args, { maxBytes: MAX_DIFF_BYTES });
  return parseDiff(result.stdout, result.truncated);
}

export async function branches(repo: GitRepo): Promise<Branch[]> {
  const format = ['%(refname)', '%(objectname)', '%(upstream:short)', '%(upstream:track)', '%(HEAD)', '%(contents:subject)', '%(committerdate:iso-strict)'].join('%1f');
  const result = await repo.read(['for-each-ref', `--format=${format}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes']);
  return parseBranches(result.stdout);
}

export async function tags(repo: GitRepo): Promise<Tag[]> {
  const format = ['%(refname:short)', '%(objectname)', '%(objecttype)', '%(*objectname)', '%(contents:subject)'].join('%1f');
  const result = await repo.read(['for-each-ref', `--format=${format}`, '--sort=-creatordate', 'refs/tags']);
  return parseTags(result.stdout);
}

export async function stashes(repo: GitRepo): Promise<Stash[]> {
  const result = await repo.read(['stash', 'list', '--format=%gd%x1f%H%x1f%gs%x1f%cI']);
  return parseStashes(result.stdout);
}

export async function stashDiff(repo: GitRepo, index: number): Promise<Diff> {
  if (!Number.isInteger(index) || index < 0) throw new InvalidName('That stash is not there.');
  const result = await repo.read(['stash', 'show', '-p', '--include-untracked', ...DIFF_FLAGS, `stash@{${index}}`], { maxBytes: MAX_DIFF_BYTES });
  return parseDiff(result.stdout, result.truncated);
}

export async function remotes(repo: GitRepo): Promise<Remote[]> {
  return parseRemotes((await repo.read(['remote', '-v'])).stdout);
}

export async function reflog(repo: GitRepo, limit = 100): Promise<ReflogEntry[]> {
  const result = await repo.read(['reflog', `--max-count=${limit}`, '--format=%H%x1f%gd%x1f%gs%x1f%cI'], { allowFail: true });
  return result.code === 0 ? parseReflog(result.stdout) : [];
}

export async function blame(repo: GitRepo, path: string, ref?: string): Promise<BlameLine[]> {
  const args = ['blame', '--line-porcelain'];
  if (ref) args.push(revision(ref));
  args.push('--', repoPath(path));
  return parseBlame((await repo.read(args, { maxBytes: MAX_DIFF_BYTES })).stdout);
}

export async function submodules(repo: GitRepo): Promise<Submodule[]> {
  return parseSubmodules((await repo.read(['submodule', 'status'], { allowFail: true })).stdout);
}

export async function worktrees(repo: GitRepo): Promise<Worktree[]> {
  return parseWorktrees((await repo.read(['worktree', 'list', '--porcelain'])).stdout);
}

export async function identity(repo: GitRepo): Promise<Identity> {
  const get = async (key: string) => ((await repo.try(['config', '--get', key])) ?? '').trim() || null;
  return { name: await get('user.name'), email: await get('user.email') };
}

/** The remote a branch pushes to: its configured remote, else `origin`, else the only one. */
export async function defaultRemote(repo: GitRepo, branch: string | null): Promise<string | null> {
  if (branch) {
    const configured = ((await repo.try(['config', '--get', `branch.${branch}.remote`])) ?? '').trim();
    if (configured && configured !== '.') return configured;
  }
  const names = await remoteNames(repo);
  return names.includes('origin') ? 'origin' : (names[0] ?? null);
}

/** The branch the remote calls its default, such as "main". Null when it cannot be told. */
export async function defaultBranch(repo: GitRepo, remote: string | null): Promise<string | null> {
  if (remote) {
    const head = ((await repo.try(['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`])) ?? '').trim();
    if (head) return head.slice(remote.length + 1);
  }
  for (const guess of ['main', 'master']) if (await repo.try(['rev-parse', '--verify', '--quiet', `refs/heads/${guess}`])) return guess;
  return null;
}

/** Is this commit already on any remote branch? Used to warn before rewriting it. */
export async function isPublished(repo: GitRepo, commit = 'HEAD'): Promise<boolean> {
  const out = await repo.try(['branch', '--remotes', '--contains', commit]);
  return !!out && out.split('\n').some((line) => line.trim() && !line.includes('->'));
}
