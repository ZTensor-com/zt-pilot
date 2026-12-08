import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Operation } from '../../shared/git';
import { GitError, runGit, type RunOptions, type RunResult } from './run';

/** What a network command needs to sign in. The values are only ever in the environment of that one command. */
export interface Credentials {
  env: Record<string, string>;
  secrets: string[];
  /** A sentence for the operation log, such as "signed in as the octocat account". */
  via: string;
}

export type CredentialProvider = (remoteUrl: string) => Promise<Credentials | null>;

const MAX_LOG = 300;
const MAX_TEXT = 20_000;
const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… (${text.length - MAX_TEXT} more characters)` : text);

export class NotARepository extends Error {}

/** Work done inside the repository's write queue. `run` is the only way to change the repository. */
export interface Tx {
  run(args: readonly string[], options?: RunOptions): Promise<RunResult>;
  readonly repo: GitRepo;
}

/**
 * One local repository. Reads run at once and never take Git's optional locks. Writes go through a queue, so two of
 * them never race for the index lock, and each one is recorded, with its exact command, in the operation log.
 */
export class GitRepo {
  /** Goes up on every write, and when the page reports an outside change. The page polls it to know when to refresh. */
  version = 0;
  private operations: Operation[] = [];
  private nextId = 1;
  private tail: Promise<unknown> = Promise.resolve();
  private subscribers = new Set<() => void>();

  private constructor(
    readonly root: string,
    readonly gitDir: string,
    private readonly credentials?: CredentialProvider,
  ) {}

  /** Opens a working folder. The path may be anywhere inside it; the top folder is what is kept. */
  static async open(path: string, credentials?: CredentialProvider): Promise<GitRepo> {
    if (!existsSync(path)) throw new NotARepository('That folder does not exist.');
    const bare = await runGit(path, ['rev-parse', '--is-bare-repository'], { read: true, allowFail: true, timeoutMs: 15_000 });
    if (bare.code !== 0) throw new NotARepository('That folder is not a Git repository.');
    if (bare.stdout.trim() === 'true') throw new NotARepository('That is a bare repository, which has no working folder to show.');
    const probe = await runGit(path, ['rev-parse', '--show-toplevel', '--absolute-git-dir'], { read: true, allowFail: true, timeoutMs: 15_000 });
    const [top, gitDir] = probe.stdout.trim().split('\n');
    if (probe.code !== 0 || !top) throw new NotARepository('That folder is not inside a Git working folder.');
    return new GitRepo(realpathSync(top), gitDir, credentials);
  }

  /** A read. Not recorded in the log. */
  read(args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
    return runGit(this.root, args, { timeoutMs: 60_000, ...options, read: true });
  }

  /** The whole of stdout, or null when Git said no. Handy for "does this exist". */
  async try(args: readonly string[], options: RunOptions = {}): Promise<string | null> {
    const result = await this.read(args, { ...options, allowFail: true });
    return result.code === 0 ? result.stdout : null;
  }

  /** One recorded, queued write. */
  write(args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
    return this.exclusive((tx) => tx.run(args, options));
  }

  /** Several steps that must not be interleaved with another write, such as "save a snapshot, then reset". */
  exclusive<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const tx: Tx = { repo: this, run: (args, options) => this.record(args, options) };
    const next = this.tail.then(
      () => work(tx),
      () => work(tx),
    );
    this.tail = next.catch(() => undefined).then(() => this.changed());
    return next;
  }

  private async record(args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
    const id = this.nextId++;
    const at = new Date().toISOString();
    const started = Date.now();
    const log = (partial: Pick<Operation, 'ok' | 'code' | 'stdout' | 'stderr'>, command: string) => {
      this.operations.push({ id, at, command, ms: Date.now() - started, write: true, ...partial, stdout: clip(partial.stdout), stderr: clip(partial.stderr) });
      if (this.operations.length > MAX_LOG) this.operations.splice(0, this.operations.length - MAX_LOG);
    };
    try {
      const result = await runGit(this.root, args, { timeoutMs: 5 * 60_000, ...options, allowFail: false });
      log({ ok: true, code: result.code, stdout: result.stdout, stderr: result.stderr }, result.command);
      return result;
    } catch (error) {
      if (error instanceof GitError) {
        log({ ok: false, code: error.code, stdout: error.stdout, stderr: error.stderr || error.message }, error.command);
        // `allowFail` writes (a merge that stops on conflicts) come back as a result, not an error.
        if (options.allowFail && error.code !== null) return { stdout: error.stdout, stderr: error.stderr, code: error.code, command: error.command, ms: Date.now() - started, truncated: false };
      }
      throw error;
    }
  }

  /** Sign-in for a remote, when the app has an account for its host. */
  async credentialsFor(remoteUrl: string): Promise<Credentials | null> {
    return this.credentials ? this.credentials(remoteUrl) : null;
  }

  /** The URL of a remote, or the text itself when it already looks like one. */
  async remoteUrl(remoteOrUrl: string): Promise<string> {
    if (/[:/]/.test(remoteOrUrl)) return remoteOrUrl;
    return ((await this.try(['remote', 'get-url', remoteOrUrl])) ?? '').trim();
  }

  log(): Operation[] {
    return [...this.operations];
  }

  /** Called when something outside the app changed the repository (the watcher), or after a write. */
  changed(): void {
    this.version++;
    for (const notify of this.subscribers) notify();
  }

  onChange(callback: () => void): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  /** The repository is in the middle of something Git calls a state. Reads files in the .git folder. */
  inProgress(): { kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | null; step?: { current: number; total: number } } {
    const has = (name: string) => existsSync(join(this.gitDir, name));
    const num = (file: string) => Number(readFileSync(join(this.gitDir, file), 'utf8').trim()) || 0;
    if (has('rebase-merge')) return { kind: 'rebase', step: { current: has('rebase-merge/msgnum') ? num('rebase-merge/msgnum') : 0, total: has('rebase-merge/end') ? num('rebase-merge/end') : 0 } };
    if (has('rebase-apply')) return { kind: 'rebase', step: { current: has('rebase-apply/next') ? num('rebase-apply/next') : 0, total: has('rebase-apply/last') ? num('rebase-apply/last') : 0 } };
    if (has('MERGE_HEAD')) return { kind: 'merge' };
    if (has('CHERRY_PICK_HEAD')) return { kind: 'cherry-pick' };
    if (has('REVERT_HEAD')) return { kind: 'revert' };
    if (has('BISECT_LOG')) return { kind: 'bisect' };
    return { kind: null };
  }
}
