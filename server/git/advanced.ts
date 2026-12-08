import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { Commit, ConflictVersions, InProgress, LfsInfo, StepOutcome } from '../../shared/git';
import { GitError, type RunResult } from './run';
import { InvalidName, refName, remoteUrl, repoPath, revision, sha as checkSha } from './names';
import { LOG_FORMAT, parseLog } from './parse';
import type { GitRepo } from './repo';
import { status } from './reads';
import { requireConfirm, type Confirmation } from './safety';

export type { StepOutcome };

/** Runs a command that may stop on conflicts. A real failure still throws. */
async function stepping(repo: GitRepo, args: readonly string[], options: { stdin?: string; env?: Record<string, string> } = {}): Promise<StepOutcome> {
  const result: RunResult = await repo.write(args, { ...options, allowFail: true });
  const text = (result.stdout + result.stderr).trim();
  if (result.code === 0) return { stopped: repo.inProgress().kind !== null, message: text };
  if (repo.inProgress().kind !== null || /CONFLICT|Automatic merge failed|could not apply|fix conflicts/i.test(text)) return { stopped: true, message: text };
  throw new GitError(result.stderr.trim().split('\n')[0] || result.stdout.trim().split('\n')[0] || `git exited with ${result.code}`, result.code, result.stderr, result.stdout, result.command);
}

// ----- merge -----

export interface MergeOptions {
  /** `ff` fast-forwards when it can, `no-ff` always makes a merge commit, `ff-only` refuses otherwise, `squash` stages the combined changes without committing. */
  mode?: 'ff' | 'no-ff' | 'ff-only' | 'squash';
  message?: string;
}

export async function merge(repo: GitRepo, branch: unknown, options: MergeOptions = {}): Promise<StepOutcome> {
  const name = revision(branch, 'branch');
  const flag = { ff: [], 'no-ff': ['--no-ff'], 'ff-only': ['--ff-only'], squash: ['--squash'] }[options.mode ?? 'ff'];
  const message = options.message?.trim();
  return stepping(repo, ['merge', ...flag, ...(message && options.mode !== 'squash' ? ['-m', message] : []), name]);
}

// ----- the common controls for a merge, rebase, cherry-pick, revert or bisect in progress -----

const NAME: Record<InProgress, string> = { merge: 'merge', rebase: 'rebase', 'cherry-pick': 'cherry-pick', revert: 'revert', bisect: 'bisect' };

function currentKind(repo: GitRepo, expected?: InProgress): InProgress {
  const kind = repo.inProgress().kind;
  if (!kind || (expected && kind !== expected)) throw new InvalidName('Nothing like that is in progress.');
  return kind;
}

export async function continueOperation(repo: GitRepo): Promise<StepOutcome> {
  const kind = currentKind(repo);
  if (kind === 'bisect') throw new InvalidName('A bisect is continued by marking commits good or bad.');
  const unresolved = (await status(repo)).entries.filter((e) => e.conflict);
  if (unresolved.length) throw new InvalidName(`${unresolved.length} file${unresolved.length === 1 ? ' is' : 's are'} still in conflict. Resolve ${unresolved.length === 1 ? 'it' : 'them'} first.`);
  if (kind === 'merge') return stepping(repo, ['commit', '--no-edit']);
  return stepping(repo, [kind, '--continue']);
}

export async function skipStep(repo: GitRepo): Promise<StepOutcome> {
  const kind = currentKind(repo);
  if (kind !== 'rebase' && kind !== 'cherry-pick' && kind !== 'revert') throw new InvalidName('That cannot be skipped.');
  return stepping(repo, [kind, '--skip']);
}

/** Gives up on what is in progress and puts things back the way they were before it started. */
export async function abortOperation(repo: GitRepo, options: Confirmation = {}): Promise<void> {
  const kind = currentKind(repo);
  requireConfirm(options, `Abort the ${NAME[kind]}?`, kind === 'bisect' ? 'Goes back to the branch you started on.' : 'Everything done so far, including conflicts you resolved, is thrown away, and the branch goes back to how it was before.');
  await repo.write(kind === 'bisect' ? ['bisect', 'reset'] : [kind, '--abort']);
}

// ----- conflicts -----

export type { ConflictVersions };

export async function conflictVersions(repo: GitRepo, path: string): Promise<ConflictVersions> {
  const clean = repoPath(path);
  const stage = async (n: number) => repo.try(['show', `:${n}:${clean}`]);
  const full = join(repo.root, clean);
  const working = existsSync(full) ? readFileSync(full) : null;
  const binary = !!working && working.subarray(0, 8000).includes(0);
  return { path: clean, base: await stage(1), current: await stage(2), incoming: await stage(3), working: binary ? null : (working?.toString('utf8') ?? null), binary };
}

/**
 * Where a file may be written inside the working tree. A repository someone else made can hold a symlink where a
 * folder or file is expected, and writing through it would change a file outside the repository, so no part of the
 * path, the file itself included, may be a symlink.
 */
function safeTarget(root: string, relative: string): string {
  let walked = realpathSync(root);
  for (const part of relative.split(/[\\/]/).filter(Boolean)) {
    walked = join(walked, part);
    try {
      if (lstatSync(walked).isSymbolicLink()) throw new InvalidName('That path goes through a symbolic link, so it cannot be written safely.');
    } catch (error) {
      if (error instanceof InvalidName) throw error;
      break; // Nothing exists from here on, so there is nothing to follow.
    }
  }
  return join(realpathSync(root), relative);
}

export type Resolution = { use: 'current' } | { use: 'incoming' } | { use: 'text'; text: string } | { use: 'deleted' };

/** Settles one conflicted file, and stages it. */
export async function resolveConflict(repo: GitRepo, path: string, resolution: Resolution): Promise<void> {
  const clean = repoPath(path);
  const entry = (await status(repo)).entries.find((e) => e.path === clean && e.conflict);
  if (!entry) throw new InvalidName('That file is not in conflict.');
  await repo.exclusive(async (tx) => {
    if (resolution.use === 'deleted') {
      await tx.run(['rm', '-q', '--', clean], { allowFail: true });
      return;
    }
    if (resolution.use === 'text') {
      const full = safeTarget(repo.root, clean);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, resolution.text);
      await tx.run(['add', '--', clean]);
      return;
    }
    const side = resolution.use === 'current' ? '--ours' : '--theirs';
    const picked = await tx.run(['checkout', side, '--', clean], { allowFail: true });
    // That side deleted the file: the resolution is the deletion.
    if (picked.code !== 0) await tx.run(['rm', '-q', '--', clean]);
    else await tx.run(['add', '--', clean]);
  });
}

// ----- rebase -----

/** Commits on this branch that are not on `onto`, oldest first: the list an interactive rebase edits. */
export async function rebasePlan(repo: GitRepo, onto: string): Promise<Commit[]> {
  const result = await repo.read(['log', `--format=${LOG_FORMAT}`, '--reverse', '--topo-order', '--no-merges', `${revision(onto, 'branch')}..HEAD`]);
  return parseLog(result.stdout, []);
}

async function publishedInRange(repo: GitRepo, onto: string): Promise<boolean> {
  const all = ((await repo.try(['rev-list', '--count', `${onto}..HEAD`])) ?? '0').trim();
  const local = ((await repo.try(['rev-list', '--count', `${onto}..HEAD`, '--not', '--remotes'])) ?? '0').trim();
  return all !== local;
}

export interface RebaseOptions extends Confirmation {
  autostash?: boolean;
}

export async function rebase(repo: GitRepo, onto: unknown, options: RebaseOptions = {}): Promise<StepOutcome> {
  const target = revision(onto, 'branch');
  if (await publishedInRange(repo, target)) requireConfirm(options, 'Rebase commits that are already on the remote?', 'Rebasing rewrites them. You will have to force-push afterwards, and anyone who pulled the old ones will have to sort that out.');
  return stepping(repo, ['rebase', ...(options.autostash ? ['--autostash'] : []), target]);
}

export type TodoAction = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';

export interface TodoItem {
  action: TodoAction;
  sha: string;
  /** The new message for `reword`. */
  message?: string;
}

const shq = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** An interactive rebase, driven without an editor: the plan is written to a file and put in place by a helper script. */
export async function rebaseInteractive(repo: GitRepo, onto: unknown, items: TodoItem[], options: Confirmation = {}): Promise<StepOutcome> {
  const target = revision(onto, 'branch');
  const plan = await rebasePlan(repo, target);
  if (!plan.length) throw new InvalidName('There are no commits to rearrange.');
  const known = new Map(plan.map((c) => [c.sha, c]));
  const seen = new Set<string>();
  for (const item of items) {
    const id = checkSha(item.sha);
    const full = [...known.keys()].find((k) => k.startsWith(id));
    if (!full || seen.has(full)) throw new InvalidName('The plan does not match the branch any more. Reload it and try again.');
    seen.add(full);
    item.sha = full;
    if (!['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'].includes(item.action)) throw new InvalidName('Unknown step.');
    if (item.action === 'reword' && !item.message?.trim()) throw new InvalidName('Write the new message for the commit you are rewording.');
  }
  const kept = items.filter((i) => i.action !== 'drop');
  if (!kept.length) throw new InvalidName('Keep at least one commit.');
  if (kept[0].action === 'squash' || kept[0].action === 'fixup') throw new InvalidName('The first commit cannot be squashed into anything before it.');
  if (await publishedInRange(repo, target)) requireConfirm(options, 'Rewrite commits that are already on the remote?', 'This changes their history. You will have to force-push afterwards, and anyone who pulled the old ones will have to sort that out.');

  const dir = join(repo.gitDir, 'zt-pilot', `rebase-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const lines: string[] = [];
  items.forEach((item, i) => {
    if (item.action === 'drop') return lines.push(`drop ${item.sha}`);
    if (item.action === 'reword') {
      const file = join(dir, `message-${i}.txt`);
      writeFileSync(file, `${item.message!.trim()}\n`);
      lines.push(`pick ${item.sha}`, `exec git commit --amend -q -F ${shq(file)}`);
    } else lines.push(`${item.action} ${item.sha}`);
  });
  const todo = join(dir, 'todo.txt');
  writeFileSync(todo, `${lines.join('\n')}\n`);
  const editor = join(dir, 'sequence-editor.sh');
  writeFileSync(editor, `#!/bin/sh\ncp ${shq(todo)} "$1"\n`, { mode: 0o700 });
  return stepping(repo, ['rebase', '--interactive', target], { env: { GIT_SEQUENCE_EDITOR: editor } });
}

// ----- cherry-pick and revert -----

export async function cherryPick(repo: GitRepo, commits: unknown, options: { noCommit?: boolean } = {}): Promise<StepOutcome> {
  if (!Array.isArray(commits) || !commits.length) throw new InvalidName('Choose a commit.');
  const ids = commits.map((c) => checkSha(c));
  const merge = ids.length === 1 && ((await repo.try(['rev-list', '--parents', '-n', '1', ids[0]])) ?? '').trim().split(' ').length > 2;
  return stepping(repo, ['cherry-pick', ...(options.noCommit ? ['--no-commit'] : []), ...(merge ? ['-m', '1'] : []), ...ids]);
}

export async function revert(repo: GitRepo, commit: unknown, options: { noCommit?: boolean } = {}): Promise<StepOutcome> {
  const id = checkSha(commit);
  const merge = ((await repo.try(['rev-list', '--parents', '-n', '1', id])) ?? '').trim().split(' ').length > 2;
  return stepping(repo, ['revert', '--no-edit', ...(options.noCommit ? ['--no-commit'] : []), ...(merge ? ['-m', '1'] : []), id]);
}

// ----- tags -----

export async function createTag(repo: GitRepo, name: unknown, options: { target?: string; message?: string; force?: boolean } = {}): Promise<void> {
  const tag = refName(name, 'tag name');
  const message = options.message?.trim();
  const args = ['tag', ...(options.force ? ['--force'] : []), ...(message ? ['-a', '-m', message] : []), tag];
  if (options.target) args.push(revision(options.target, 'commit'));
  await repo.write(args);
}

export async function deleteTag(repo: GitRepo, name: unknown): Promise<void> {
  await repo.write(['tag', '-d', refName(name, 'tag name')]);
}

// ----- remotes -----

export async function addRemote(repo: GitRepo, name: unknown, url: unknown): Promise<void> {
  await repo.write(['remote', 'add', refName(name, 'remote name'), remoteUrl(url)]);
}

export async function removeRemote(repo: GitRepo, name: unknown, options: Confirmation = {}): Promise<void> {
  const remote = refName(name, 'remote name');
  requireConfirm(options, `Remove the remote "${remote}"?`, 'Its remote-tracking branches are removed from this repository too. Nothing on the remote itself changes.');
  await repo.write(['remote', 'remove', remote]);
}

export async function renameRemote(repo: GitRepo, from: unknown, to: unknown): Promise<void> {
  await repo.write(['remote', 'rename', refName(from, 'remote name'), refName(to, 'remote name')]);
}

export async function setRemoteUrl(repo: GitRepo, name: unknown, url: unknown): Promise<void> {
  await repo.write(['remote', 'set-url', refName(name, 'remote name'), remoteUrl(url)]);
}

// ----- settings -----

/** The settings the Code view lets the person change. Anything else is refused, so a page cannot set core.sshCommand or a hook path. */
export const CONFIG_KEYS = ['user.name', 'user.email', 'pull.rebase', 'push.autoSetupRemote', 'init.defaultBranch', 'core.autocrlf', 'commit.gpgsign', 'core.ignorecase'] as const;
export type ConfigKey = (typeof CONFIG_KEYS)[number];

export async function setConfig(repo: GitRepo, key: unknown, value: unknown, scope: 'local' | 'global'): Promise<void> {
  if (!CONFIG_KEYS.includes(key as ConfigKey)) throw new InvalidName('That setting cannot be changed here.');
  if (typeof value !== 'string' || /[\u0000-\u001f]/.test(value) || value.length > 200) throw new InvalidName('That value is not allowed.');
  const where = scope === 'global' ? '--global' : '--local';
  if (value === '') await repo.write(['config', where, '--unset', key as string], { allowFail: true });
  else await repo.write(['config', where, key as string, value]);
}

export async function readConfig(repo: GitRepo): Promise<Record<string, { local: string | null; effective: string | null }>> {
  const out: Record<string, { local: string | null; effective: string | null }> = {};
  for (const key of CONFIG_KEYS) {
    const local = ((await repo.try(['config', '--local', '--get', key])) ?? '').trim() || null;
    const effective = ((await repo.try(['config', '--get', key])) ?? '').trim() || null;
    out[key] = { local, effective };
  }
  return out;
}

// ----- submodules, worktrees, LFS, ignore, bisect -----

export async function submoduleUpdate(repo: GitRepo, path?: string): Promise<void> {
  await repo.write(['submodule', 'update', '--init', '--recursive', ...(path ? ['--', repoPath(path)] : [])], { timeoutMs: 15 * 60_000 });
}

export async function submoduleAdd(repo: GitRepo, url: unknown, path: unknown): Promise<void> {
  await repo.write(['submodule', 'add', '--', remoteUrl(url), repoPath(path)], { timeoutMs: 15 * 60_000 });
}

export async function addWorktree(repo: GitRepo, input: { path: unknown; branch?: string; create?: boolean }): Promise<void> {
  if (typeof input.path !== 'string' || !isAbsolute(input.path) || input.path.includes('\0')) throw new InvalidName('Give a full folder path for the new working folder.');
  if (existsSync(input.path)) throw new InvalidName('That folder already exists. Choose a new one.');
  const branch = input.branch ? (input.create ? refName(input.branch, 'branch name') : revision(input.branch, 'branch')) : undefined;
  const args = ['worktree', 'add'];
  if (branch && input.create) args.push('-b', branch, input.path);
  else args.push(input.path, ...(branch ? [branch] : []));
  await repo.write(args);
}

export async function removeWorktree(repo: GitRepo, path: unknown, options: Confirmation & { force?: boolean } = {}): Promise<void> {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new InvalidName('Choose a working folder.');
  if (options.force) requireConfirm(options, 'Remove this working folder even with changes?', 'Uncommitted work in it is lost.');
  await repo.write(['worktree', 'remove', ...(options.force ? ['--force'] : []), path]);
}

export async function pruneWorktrees(repo: GitRepo): Promise<void> {
  await repo.write(['worktree', 'prune']);
}

export type { LfsInfo };

export async function lfsInfo(repo: GitRepo): Promise<LfsInfo> {
  const version = await repo.try(['lfs', 'version']);
  if (version === null) return { installed: false, patterns: [] };
  const out = (await repo.try(['lfs', 'track'])) ?? '';
  const patterns = out
    .split('\n')
    .map((l) => /^\s+(\S+) \(/.exec(l)?.[1])
    .filter((p): p is string => !!p);
  return { installed: true, patterns };
}

export async function lfsTrack(repo: GitRepo, pattern: unknown, track: boolean): Promise<void> {
  if (typeof pattern !== 'string' || !pattern.trim() || pattern.startsWith('-') || /[\u0000-\u001f]/.test(pattern)) throw new InvalidName('Give a file pattern, such as *.psd.');
  await repo.write(['lfs', track ? 'track' : 'untrack', pattern.trim()]);
}

export async function lfsPull(repo: GitRepo): Promise<void> {
  await repo.write(['lfs', 'pull'], { timeoutMs: 30 * 60_000 });
}

/** Adds a pattern to .gitignore, once. */
export async function ignore(repo: GitRepo, pattern: unknown): Promise<void> {
  if (typeof pattern !== 'string' || !pattern.trim() || /[\u0000-\u001f]/.test(pattern)) throw new InvalidName('Give a file or pattern to ignore.');
  const file = safeTarget(repo.root, '.gitignore');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const line = pattern.trim();
  if (text.split('\n').some((l) => l.trim() === line)) return;
  writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`);
  repo.changed();
}

export async function bisectStart(repo: GitRepo, bad: unknown, good: unknown): Promise<StepOutcome> {
  if (repo.inProgress().kind) throw new InvalidName('Finish what is in progress first.');
  const result = await repo.write(['bisect', 'start', revision(bad, 'bad commit'), revision(good, 'good commit')]);
  return { stopped: true, message: (result.stdout + result.stderr).trim() };
}

export async function bisectMark(repo: GitRepo, mark: 'good' | 'bad' | 'skip'): Promise<StepOutcome> {
  currentKind(repo, 'bisect');
  const result = await repo.write(['bisect', mark]);
  return { stopped: true, message: (result.stdout + result.stderr).trim() };
}
