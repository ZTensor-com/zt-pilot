import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GitStatus, TrashBatch, UndoSnapshot } from '../../shared/git';
import { InvalidName, repoPath, repoPaths, revision } from './names';
import { parseDiffRaw, type ParsedFile } from './parse';
import { hunkPatch, linePatch } from './patch';
import type { GitRepo, Tx } from './repo';
import { isPublished, status } from './reads';
import { requireConfirm, type Confirmation } from './safety';

const FROM_STDIN = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const nul = (paths: readonly string[]) => ({ stdin: `${paths.join('\0')}\0` });
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color'];

// ----- stage and unstage -----

export async function stage(repo: GitRepo, paths: unknown): Promise<void> {
  await repo.write(['add', '-A', ...FROM_STDIN], nul(repoPaths(paths)));
}

export async function unstage(repo: GitRepo, paths: unknown): Promise<void> {
  const list = repoPaths(paths);
  if (await hasCommits(repo)) await repo.write(['restore', '--staged', ...FROM_STDIN], nul(list));
  else await repo.write(['rm', '--cached', '-r', '-q', '--', ...list]);
}

export async function stageAll(repo: GitRepo): Promise<void> {
  await repo.write(['add', '-A']);
}

export async function unstageAll(repo: GitRepo): Promise<void> {
  if (await hasCommits(repo)) await repo.write(['reset', '-q']);
  else await repo.write(['rm', '--cached', '-r', '-q', '--', '.']);
}

const hasCommits = async (repo: GitRepo) => (await repo.try(['rev-parse', '--verify', '--quiet', 'HEAD'])) !== null;

// ----- hunks and lines -----

export type PartialTarget = 'stage' | 'unstage' | 'discard';

export interface PartialChange {
  path: string;
  hunk: number;
  /** Indexes into the hunk's lines. Without it, the whole hunk. */
  lines?: number[];
  target: PartialTarget;
}

async function fileDiff(repo: GitRepo, path: string, staged: boolean): Promise<ParsedFile> {
  const args = ['diff', ...(staged ? ['--cached'] : []), ...DIFF_FLAGS, '--', path];
  const [file] = parseDiffRaw((await repo.read(args)).stdout);
  if (!file) throw new InvalidName('That file has no changes there any more. Refresh and try again.');
  if (file.binary) throw new InvalidName('Binary files can only be staged whole.');
  return file;
}

/** Stage, unstage or discard one hunk, or some lines of it. */
export async function applyPartial(repo: GitRepo, change: PartialChange & Confirmation): Promise<void> {
  const path = repoPath(change.path);
  if (!Number.isInteger(change.hunk) || change.hunk < 0) throw new InvalidName('Choose a change.');
  const lines = change.lines?.length ? new Set(change.lines.filter((n) => Number.isInteger(n) && n >= 0)) : undefined;
  if (change.lines && !lines?.size) throw new InvalidName('Choose at least one changed line.');
  const mode = change.target === 'stage' ? 'forward' : 'reverse';

  if (change.target === 'discard') requireConfirm(change, 'Discard this change?', 'The lines you chose go back to how they are in the index. A copy is kept so you can undo it.');

  // A new file Git does not know yet must be made known (as empty) before it can be taken in pieces.
  if (change.target === 'stage' && (await repo.try(['ls-files', '--error-unmatch', '--', path])) === null) await repo.write(['add', '-N', '--', path]);

  const file = await fileDiff(repo, path, change.target === 'unstage');
  const patch = lines ? linePatch(file, change.hunk, lines, mode) : hunkPatch(file, [change.hunk]);
  const flags = ['apply', '--recount', '--whitespace=nowarn', ...(change.target === 'stage' ? ['--cached'] : change.target === 'unstage' ? ['--cached', '-R'] : ['-R']), '-'];
  await repo.exclusive(async (tx) => {
    if (change.target === 'discard') await snapshot(tx, `Before discarding part of ${path}`);
    await tx.run(flags, { stdin: patch });
  });
}

// ----- discard, with a way back -----

const UNDO = 'refs/zt-pilot/undo';
const KEEP_SNAPSHOTS = 50;

/** Saves the tracked changes (staged and not) to a hidden ref. Null when there was nothing to save. */
export async function snapshot(tx: Tx, label: string): Promise<UndoSnapshot | null> {
  const made = await tx.run(['stash', 'create', label], { allowFail: true });
  const sha = made.code === 0 ? made.stdout.trim() : '';
  if (!sha) return null;
  const ref = `${UNDO}/${Date.now()}`;
  await tx.run(['update-ref', '-m', label, ref, sha]);
  await prune(tx);
  return { ref, sha, message: label, date: new Date().toISOString() };
}

async function prune(tx: Tx): Promise<void> {
  const refs = (await listSnapshots(tx.repo)).slice(KEEP_SNAPSHOTS);
  for (const old of refs) await tx.run(['update-ref', '-d', old.ref]);
}

export async function listSnapshots(repo: GitRepo): Promise<UndoSnapshot[]> {
  const out = await repo.try(['for-each-ref', `--format=%(refname)%1f%(objectname)%1f%(contents:subject)%1f%(creatordate:iso-strict)`, '--sort=-creatordate', UNDO]);
  return (out ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, sha, message, date] = line.split('\x1f');
      return { ref, sha, message: message.replace(/^On [^:]+: /, ''), date };
    });
}

/** Puts a saved snapshot back on top of the working folder. Git refuses, and nothing changes, if that would overwrite newer work. */
export async function restoreSnapshot(repo: GitRepo, ref: string): Promise<void> {
  if (!ref.startsWith(`${UNDO}/`) || ref.includes('..')) throw new InvalidName('That is not a saved copy.');
  const sha = ((await repo.try(['rev-parse', '--verify', '--quiet', ref])) ?? '').trim();
  if (!sha) throw new InvalidName('That saved copy is gone.');
  await repo.write(['stash', 'apply', '--index', sha]);
}

const trashRoot = (repo: GitRepo) => join(repo.gitDir, 'zt-pilot', 'trash');

/** Moves untracked files out of the working folder into a folder inside .git, instead of deleting them. */
function moveToTrash(repo: GitRepo, paths: readonly string[]): number {
  if (!paths.length) return 0;
  const stamp = String(Date.now());
  for (const path of paths) {
    const from = join(repo.root, path);
    if (!existsSync(from)) continue;
    const to = join(trashRoot(repo), stamp, path);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
  }
  return paths.length;
}

export type { TrashBatch };

export function listTrash(repo: GitRepo): TrashBatch[] {
  const root = trashRoot(repo);
  if (!existsSync(root)) return [];
  const walk = (dir: string, prefix = ''): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));
  return readdirSync(root)
    .sort()
    .reverse()
    .map((id) => ({ id, date: new Date(Number(id)).toISOString(), files: walk(join(root, id)) }));
}

export function restoreTrash(repo: GitRepo, id: string): string[] {
  if (!/^\d+$/.test(id)) throw new InvalidName('That is not a saved batch.');
  const batch = listTrash(repo).find((b) => b.id === id);
  if (!batch) throw new InvalidName('That batch is gone.');
  const clash = batch.files.find((f) => existsSync(join(repo.root, f)));
  if (clash) throw new InvalidName(`${clash} exists again, so these files were not put back.`);
  for (const file of batch.files) {
    const to = join(repo.root, file);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(join(trashRoot(repo), id, file), to);
  }
  return batch.files;
}

export interface DiscardOptions extends Confirmation {
  /** Also throw away what is staged for these files. */
  includeStaged?: boolean;
}

/** Throws away changes to whole files. Tracked changes are saved first; untracked files go to a folder in .git. */
export async function discard(repo: GitRepo, paths: unknown, options: DiscardOptions = {}): Promise<{ snapshot: UndoSnapshot | null; trashed: number }> {
  const wanted = new Set(repoPaths(paths));
  const st: GitStatus = await status(repo);
  const picked = st.entries.filter((e) => wanted.has(e.path) && !e.conflict);
  const untracked = picked.filter((e) => e.worktree === 'untracked').map((e) => e.path);
  const stagedNew = options.includeStaged ? picked.filter((e) => e.index === 'added' && e.worktree !== 'untracked').map((e) => e.path) : [];
  const tracked = picked.filter((e) => e.worktree !== 'untracked' && !stagedNew.includes(e.path) && (e.worktree || (options.includeStaged && e.index))).map((e) => e.path);
  if (!untracked.length && !tracked.length && !stagedNew.length) return { snapshot: null, trashed: 0 };

  const total = untracked.length + tracked.length + stagedNew.length;
  requireConfirm(
    options,
    total === 1 ? 'Discard changes to this file?' : `Discard changes to ${total} files?`,
    `${untracked.length + stagedNew.length ? 'New files are moved to a folder inside .git, so you can put them back. ' : ''}${tracked.length ? 'Changes to the others are saved as a copy first, and you can restore it from the undo list.' : ''}`.trim(),
  );

  return repo.exclusive(async (tx) => {
    const snap = await snapshot(tx, `Before discarding ${total} file${total === 1 ? '' : 's'}`);
    if (stagedNew.length) await tx.run(['rm', '--cached', '-q', '--', ...stagedNew]);
    const trashed = moveToTrash(repo, [...untracked, ...stagedNew]);
    if (tracked.length) await tx.run(['restore', ...(options.includeStaged ? ['--source=HEAD', '--staged'] : []), '--worktree', ...FROM_STDIN], nul(tracked));
    return { snapshot: snap, trashed };
  });
}

// ----- commit -----

export interface CommitOptions extends Confirmation {
  message?: string;
  amend?: boolean;
  signoff?: boolean;
  allowEmpty?: boolean;
  /** Skip the pre-commit and commit-msg hooks. */
  noVerify?: boolean;
}

export async function commit(repo: GitRepo, options: CommitOptions): Promise<{ sha: string }> {
  const message = options.message?.trim() ?? '';
  if (!options.amend && !message) throw new InvalidName('Write a commit message.');
  if (options.amend && (await isPublished(repo))) {
    requireConfirm(options, 'Amend a commit that is already on the remote?', 'Changing it rewrites history other people may have. You will have to force-push afterwards, and anyone who pulled it will have to sort that out.');
  }
  const args = ['commit'];
  if (options.amend) args.push('--amend');
  if (options.signoff) args.push('--signoff');
  if (options.allowEmpty) args.push('--allow-empty');
  if (options.noVerify) args.push('--no-verify');
  if (message) args.push('-F', '-');
  else args.push('--no-edit');
  await repo.write(args, message ? { stdin: `${message}\n` } : {});
  return { sha: ((await repo.try(['rev-parse', 'HEAD'])) ?? '').trim() };
}

// ----- reset -----

export async function reset(repo: GitRepo, mode: 'soft' | 'mixed' | 'hard', target: string, options: Confirmation = {}): Promise<{ snapshot: UndoSnapshot | null }> {
  const to = revision(target);
  if (mode === 'hard') {
    requireConfirm(options, 'Reset and discard changes?', `Moves the branch to ${to} and throws away every change in the working folder. The tracked changes are saved as a copy first.`);
    return repo.exclusive(async (tx) => {
      const snap = await snapshot(tx, `Before reset --hard ${to}`);
      await tx.run(['reset', '--hard', to]);
      return { snapshot: snap };
    });
  }
  await repo.write(['reset', `--${mode}`, to]);
  return { snapshot: null };
}
