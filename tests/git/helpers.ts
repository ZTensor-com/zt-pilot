import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// The tests must not depend on, or be changed by, the developer's own Git setup (signing, hooks, templates).
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_SYSTEM = '/dev/null';

const made: string[] = [];

export const sh = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', LC_ALL: 'C' } });

export function tempDir(prefix = 'ztp-'): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

export function cleanup(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function write(repo: string, file: string, content: string): void {
  const full = join(repo, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** A repository with an identity, no signing and `main` as the first branch. */
export function makeRepo(options: { commits?: boolean } = {}): string {
  const dir = tempDir();
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.name', 'Test User');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  sh(dir, 'config', 'core.autocrlf', 'false');
  if (options.commits !== false) {
    write(dir, 'a.txt', 'one\ntwo\nthree\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'first');
  }
  return dir;
}

/** A repository whose `origin` is a local bare repository, with `main` pushed and tracking. */
export function makeRepoWithOrigin(): { repo: string; origin: string } {
  const repo = makeRepo();
  const origin = tempDir('ztp-origin-');
  sh(origin, 'init', '-q', '--bare', '-b', 'main');
  sh(repo, 'remote', 'add', 'origin', origin);
  sh(repo, 'push', '-q', '-u', 'origin', 'main');
  return { repo, origin };
}

export function commitFile(repo: string, file: string, content: string, message: string): string {
  write(repo, file, content);
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', message);
  return sh(repo, 'rev-parse', 'HEAD').trim();
}

/** A second clone of `origin`, used to make commits "from someone else". */
export function cloneOf(origin: string): string {
  const dir = tempDir('ztp-clone-');
  sh(dir, 'clone', '-q', origin, '.');
  sh(dir, 'config', 'user.name', 'Other User');
  sh(dir, 'config', 'user.email', 'other@example.com');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}
