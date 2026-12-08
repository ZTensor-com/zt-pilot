import { spawn } from 'node:child_process';

/** A Git command that did not succeed, with what Git said. */
export class GitError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly stderr: string,
    readonly stdout: string,
    readonly command: string,
  ) {
    super(message);
  }
}

export interface RunOptions {
  stdin?: string;
  /** Extra environment for this one command, such as the askpass variables. */
  env?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Values that must never appear in what is returned or logged. */
  secrets?: string[];
  /** Do not fail on a non-zero exit; the caller reads `code`. */
  allowFail?: boolean;
  /** A read: Git takes no optional locks, so looking never blocks or is blocked by a write. */
  read?: boolean;
  maxBytes?: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
  command: string;
  ms: number;
  truncated: boolean;
}

const quote = (arg: string) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`);

export const redact = (text: string, secrets: readonly string[] | undefined): string => {
  let out = text;
  for (const secret of secrets ?? []) if (secret.length >= 4) out = out.split(secret).join('***');
  return out;
};

export const displayCommand = (args: readonly string[], secrets?: readonly string[]) => redact(['git', ...args].map(quote).join(' '), secrets);

/** Options that make Git behave the same on every machine and never wait for a person. */
const BASE_ARGS = ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'color.ui=false'];

const baseEnv = (extra: Record<string, string> | undefined, literal: boolean): NodeJS.ProcessEnv => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  GIT_EDITOR: 'true',
  GIT_MERGE_AUTOEDIT: 'no',
  LC_ALL: 'C',
  // File names are names, not patterns: no globs and no ":(top)"-style magic from a file called that.
  // `git stash` builds magic pathspecs of its own to find untracked files, so it is the one command that cannot have this.
  ...(literal ? { GIT_LITERAL_PATHSPECS: '1' } : {}),
  ...extra,
});

/**
 * Runs the installed `git` with an argument list, never through a shell. Resolves with its output even on a
 * non-zero exit when `allowFail` is set; otherwise throws a GitError.
 */
export function runGit(cwd: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  const command = displayCommand(args, options.secrets);
  const full = [...(options.read ? ['--no-optional-locks'] : []), ...BASE_ARGS, ...args];
  const limit = options.maxBytes ?? 64 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn('git', full, { cwd, env: baseEnv(options.env, args[0] !== 'stash' && !args.includes('stash')), stdio: ['pipe', 'pipe', 'pipe'], signal: options.signal });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    const timer = options.timeoutMs ? setTimeout(() => ((timedOut = true), child.kill('SIGKILL')), options.timeoutMs) : undefined;

    child.stdout.on('data', (chunk: Buffer) => {
      if (size < limit) {
        out.push(chunk);
        size += chunk.length;
      } else truncated = true;
    });
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      if (error.code === 'ENOENT') reject(new GitError('Git is not installed, or is not on the PATH. Install it from https://git-scm.com and reopen ZT Pilot.', null, '', '', command));
      else if (error.name === 'AbortError') reject(new GitError('The command was cancelled.', null, '', '', command));
      else reject(new GitError(error.message, null, '', '', command));
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const stdout = redact(Buffer.concat(out).toString('utf8'), options.secrets);
      const stderr = redact(Buffer.concat(err).toString('utf8'), options.secrets);
      const result: RunResult = { stdout, stderr, code: code ?? -1, command, ms: Date.now() - started, truncated };
      if (timedOut) return reject(new GitError('Git took too long and was stopped. Check the network, or a hook that is waiting for input.', null, stderr, stdout, command));
      if (code !== 0 && !options.allowFail) return reject(new GitError(stderr.trim().split('\n')[0] || stdout.trim().split('\n')[0] || `git exited with ${code}`, code, stderr, stdout, command));
      resolve(result);
    });
    if (options.stdin !== undefined) child.stdin.end(options.stdin);
    else child.stdin.end();
    child.stdin.on('error', () => undefined);
  });
}

/** Git's own words for what went wrong, turned into what to do about it. */
export function explain(error: GitError): string {
  const text = `${error.stderr}\n${error.stdout}\n${error.message}`;
  const rules: [RegExp, string][] = [
    [/not a git repository/i, 'That folder is not a Git repository.'],
    [/index\.lock/i, 'Another Git process is using this repository (there is a .git/index.lock file). Wait for it to finish, or close the other tool. If nothing else is running, that file is left over and can be removed.'],
    [/Authentication failed|could not read Username|could not read Password|terminal prompts disabled|HTTP 40[13]|The requested URL returned error: 40[13]/i, 'Git could not sign in to the remote. Sign in with the right account under Settings, Accounts, or set up your credentials the way you do in a terminal.'],
    [/Permission denied \(publickey\)|Host key verification failed/i, 'The remote refused your SSH key, or its host key is not known yet. Connect once from a terminal (ssh -T git@host) to add it, and check that your key is loaded.'],
    [/Could not resolve host|Failed to connect|Connection timed out|unable to access/i, 'Could not reach the remote. Check the network.'],
    [/non-fast-forward|failed to push some refs|Updates were rejected|fetch first/i, 'The remote has commits you do not have. Pull first, then push again.'],
    [/Your local changes to the following files would be overwritten|would be overwritten by (merge|checkout)/i, 'You have changes that would be overwritten. Commit or stash them first.'],
    [/Not possible to fast-forward|divergent branches/i, 'The branches have diverged, so this cannot simply fast-forward. Pull again with Merge or Rebase.'],
    [/CONFLICT|Automatic merge failed|fix conflicts/i, 'There are conflicts. Resolve them, then continue.'],
    [/unable to auto-detect email|Please tell me who you are|empty ident name/i, 'Git does not know who you are. Set your name and email under Code, Settings.'],
    [/nothing to commit|no changes added to commit/i, 'There is nothing staged to commit.'],
    [/not possible because you have unmerged files|unresolved conflict/i, 'There are unresolved conflicts. Resolve them first.'],
    [/refusing to merge unrelated histories/i, 'These two histories are unrelated, so they will not merge.'],
    [/already exists/i, 'That name already exists.'],
    [/not fully merged/i, 'That branch has commits that are not merged anywhere. Delete it anyway only if you are sure.'],
  ];
  for (const [pattern, message] of rules) if (pattern.test(text)) return message;
  return error.message;
}
