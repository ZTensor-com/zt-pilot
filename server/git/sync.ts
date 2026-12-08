import type { PushPreview } from '../../shared/git';
import { InvalidName, refName, revision } from './names';
import type { Credentials, GitRepo, Tx } from './repo';
import { defaultRemote, remoteNames, status } from './reads';
import { NeedsConfirm, requireConfirm, type Confirmation } from './safety';
import type { RunOptions } from './run';

interface Network {
  options: RunOptions;
  args: string[];
  creds: Credentials | null;
}

/** Everything one network command needs: the sign-in environment, the secrets to hide, and a switch that stops other helpers from answering first. */
async function network(repo: GitRepo, remote: string | null): Promise<Network> {
  const url = remote ? await repo.remoteUrl(remote) : '';
  const creds = url ? await repo.credentialsFor(url) : null;
  return {
    creds,
    args: creds ? ['-c', 'credential.helper='] : [],
    options: { timeoutMs: 10 * 60_000, ...(creds ? { env: creds.env, secrets: creds.secrets } : {}) },
  };
}

async function remoteOrThrow(repo: GitRepo, remote: string | undefined, branch: string | null): Promise<string> {
  if (remote) {
    const names = await remoteNames(repo);
    const name = refName(remote, 'remote name');
    if (!names.includes(name)) throw new InvalidName(`There is no remote called "${name}".`);
    return name;
  }
  const found = await defaultRemote(repo, branch);
  if (!found) throw new InvalidName('This repository has no remote. Add one first.');
  return found;
}

export interface FetchOptions {
  remote?: string;
  /** Every remote. */
  all?: boolean;
  prune?: boolean;
  tags?: boolean;
}

export async function fetch(repo: GitRepo, options: FetchOptions = {}): Promise<{ remotes: string[] }> {
  const st = await status(repo);
  const names = options.all ? await remoteNames(repo) : [await remoteOrThrow(repo, options.remote, st.branch)];
  if (!names.length) throw new InvalidName('This repository has no remote. Add one first.');
  for (const name of names) {
    const net = await network(repo, name);
    await repo.write([...net.args, 'fetch', ...(options.prune ? ['--prune'] : []), ...(options.tags ? ['--tags'] : []), name], net.options);
  }
  return { remotes: names };
}

export type PullStrategy = 'ff-only' | 'merge' | 'rebase';

export interface PullOptions {
  strategy?: PullStrategy;
  /** Stash local changes first and put them back after. */
  autostash?: boolean;
}

export async function pull(repo: GitRepo, options: PullOptions = {}): Promise<void> {
  const st = await status(repo);
  if (!st.branch) throw new InvalidName('Pulling needs a branch. You are on a detached commit.');
  if (!st.upstream) throw new InvalidName(`"${st.branch}" is not tracking a remote branch yet. Push it once, or set its upstream, then pull.`);
  const remote = await remoteOrThrow(repo, undefined, st.branch);
  const strategy = { 'ff-only': '--ff-only', merge: '--no-rebase', rebase: '--rebase' }[options.strategy ?? 'ff-only'];
  const net = await network(repo, remote);
  await repo.write([...net.args, 'pull', strategy, ...(options.autostash ? ['--autostash'] : [])], net.options);
}

export interface PushOptions extends Confirmation {
  remote?: string;
  branch?: string;
  force?: boolean;
  tags?: boolean;
  /** Called with what the push would start; the answer decides whether it needs confirming. */
  guard?: (info: { remote: string; branch: string }) => Promise<PushPreview | null>;
}

export async function push(repo: GitRepo, options: PushOptions = {}): Promise<{ remote: string; branch: string }> {
  const st = await status(repo);
  const branch = options.branch ? revision(options.branch, 'branch') : st.branch;
  if (!branch) throw new InvalidName('Pushing needs a branch. You are on a detached commit.');
  const remote = await remoteOrThrow(repo, options.remote, branch);

  if (options.force) {
    requireConfirm(options, 'Force-push over the remote branch?', `This replaces "${branch}" on ${remote} with your version. Commits that are only there are lost for everyone. It uses --force-with-lease, so it stops if someone pushed since you last fetched.`, branch);
  }
  if (options.guard && !options.confirmed) {
    const preview = await options.guard({ remote, branch });
    if (preview && preview.workflows.length) {
      const names = preview.workflows.map((w) => `${w.name}${w.looksLikeDeploy ? ' (looks like a deploy)' : ''}${w.certainty === 'may' ? ' (may start)' : ''}`).join(', ');
      throw new NeedsConfirm(preview.toDefaultBranch ? `Push to ${preview.branch}, the main branch, and start workflows?` : 'This push starts workflows.', `${names}. ${preview.notes.join(' ')}`.trim(), undefined, preview);
    }
  }

  const upstreamSet = branch === st.branch ? !!st.upstream : !!(await repo.try(['config', '--get', `branch.${branch}.remote`]));
  const net = await network(repo, remote);
  const args = [...net.args, 'push'];
  if (options.force) args.push('--force-with-lease');
  if (!upstreamSet) args.push('--set-upstream');
  if (options.tags) args.push('--tags');
  args.push(remote, branch);
  await repo.write(args, net.options);
  return { remote, branch };
}

/** Deletes a branch on the remote. */
export async function deleteRemoteBranch(repo: GitRepo, remote: string, branch: string, options: Confirmation = {}): Promise<void> {
  const name = remoteOrThrowSync(remote);
  const b = revision(branch, 'branch');
  requireConfirm(options, `Delete "${b}" on ${name}?`, 'The branch is removed from the remote for everyone. Commits only on it stay in your own repository if you have them locally.', b);
  const net = await network(repo, name);
  await repo.write([...net.args, 'push', name, '--delete', b], net.options);
}

const remoteOrThrowSync = (remote: string) => refName(remote, 'remote name');

export async function pushTag(repo: GitRepo, remote: string, tag: string): Promise<void> {
  const name = remoteOrThrowSync(remote);
  const net = await network(repo, name);
  await repo.write([...net.args, 'push', name, `refs/tags/${refName(tag, 'tag name')}`], net.options);
}

export type { Tx };
