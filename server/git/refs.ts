import { GitError } from './run';
import { InvalidName, refName, repoPath, revision } from './names';
import type { GitRepo } from './repo';
import { branches } from './reads';
import { requireConfirm, type Confirmation } from './safety';

export async function createBranch(repo: GitRepo, name: unknown, options: { from?: string; checkout?: boolean } = {}): Promise<void> {
  const branch = refName(name, 'branch name');
  const from = options.from ? [revision(options.from, 'starting point')] : [];
  if (options.checkout === false) await repo.write(['branch', branch, ...from]);
  else await repo.write(['switch', '-c', branch, ...from]);
}

export interface CheckoutOptions {
  /** Carry uncommitted changes over to the other branch when Git can merge them in. */
  carry?: boolean;
}

/** Switches to a local branch, makes a local branch from a remote one, or detaches at a commit or tag. */
export async function checkout(repo: GitRepo, target: unknown, options: CheckoutOptions = {}): Promise<{ detached: boolean }> {
  const name = revision(target, 'branch');
  const merge = options.carry ? ['--merge'] : [];
  const all = await branches(repo);
  const local = all.find((b) => !b.remote && b.name === name);
  if (local) {
    await repo.write(['switch', ...merge, name]);
    return { detached: false };
  }
  const remote = all.find((b) => b.remote && b.name === name);
  if (remote) {
    const short = name.slice(name.indexOf('/') + 1);
    const taken = all.some((b) => !b.remote && b.name === short);
    if (taken) await repo.write(['switch', ...merge, short]);
    else await repo.write(['switch', ...merge, '--track', name]);
    return { detached: false };
  }
  await repo.write(['switch', ...merge, '--detach', name]);
  return { detached: true };
}

export async function renameBranch(repo: GitRepo, from: unknown, to: unknown): Promise<void> {
  await repo.write(['branch', '-m', revision(from, 'branch'), refName(to, 'branch name')]);
}

export async function setUpstream(repo: GitRepo, branch: unknown, upstream: string | null): Promise<void> {
  const name = revision(branch, 'branch');
  if (upstream === null) await repo.write(['branch', '--unset-upstream', name]);
  else await repo.write(['branch', `--set-upstream-to=${revision(upstream, 'upstream')}`, name]);
}

/** Deletes a local branch. One with commits that are not merged anywhere needs a confirmation that names its tip. */
export async function deleteBranch(repo: GitRepo, name: unknown, options: Confirmation = {}): Promise<void> {
  const branch = revision(name, 'branch');
  try {
    await repo.write(['branch', '-d', branch]);
  } catch (error) {
    if (!(error instanceof GitError) || !/not fully merged/.test(error.stderr)) throw error;
    const tip = ((await repo.try(['rev-parse', '--short', `refs/heads/${branch}`])) ?? '').trim();
    requireConfirm(options, `Delete "${branch}" without merging it?`, `It has commits that are not on any other branch. Its tip is ${tip}; you can bring the branch back from the reflog by making a branch at that commit.`);
    await repo.write(['branch', '-D', branch]);
  }
}

// ----- stash -----

export interface StashOptions {
  message?: string;
  includeUntracked?: boolean;
  keepIndex?: boolean;
  paths?: string[];
}

export async function stashPush(repo: GitRepo, options: StashOptions = {}): Promise<void> {
  const args = ['stash', 'push'];
  if (options.includeUntracked) args.push('--include-untracked');
  if (options.keepIndex) args.push('--keep-index');
  if (options.message?.trim()) args.push('-m', options.message.trim());
  if (options.paths?.length) args.push('--pathspec-from-file=-', '--pathspec-file-nul');
  const result = await repo.write(args, options.paths?.length ? { stdin: `${options.paths.map((p) => `:(literal)${repoPath(p)}`).join('\0')}\0` } : {});
  if (/No local changes to save/.test(result.stdout + result.stderr)) throw new InvalidName('There are no changes to stash.');
}

const stashRef = (index: unknown) => {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) throw new InvalidName('That stash is not there.');
  return `stash@{${index}}`;
};

export async function stashApply(repo: GitRepo, index: unknown, options: { pop?: boolean; restoreIndex?: boolean } = {}): Promise<void> {
  await repo.write(['stash', options.pop ? 'pop' : 'apply', ...(options.restoreIndex ? ['--index'] : []), stashRef(index)]);
}

/** Dropping a stash keeps it reachable from a hidden ref, so it can still be found. */
export async function stashDrop(repo: GitRepo, index: unknown, options: Confirmation = {}): Promise<void> {
  const ref = stashRef(index);
  requireConfirm(options, 'Drop this stash?', 'The changes in it are removed from the stash list. A hidden copy is kept so it can be recovered.');
  await repo.exclusive(async (tx) => {
    const sha = ((await tx.repo.try(['rev-parse', '--verify', ref])) ?? '').trim();
    if (!sha) throw new InvalidName('That stash is not there.');
    await tx.run(['update-ref', '-m', 'Dropped stash', `refs/zt-pilot/undo/${Date.now()}`, sha]);
    await tx.run(['stash', 'drop', ref]);
  });
}

export async function stashBranch(repo: GitRepo, index: unknown, name: unknown): Promise<void> {
  await repo.write(['stash', 'branch', refName(name, 'branch name'), stashRef(index)]);
}
