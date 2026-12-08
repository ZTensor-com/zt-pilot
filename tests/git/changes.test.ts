import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPartial, commit, discard, listSnapshots, listTrash, reset, restoreSnapshot, restoreTrash, stage, stageAll, unstage, unstageAll } from '../../server/git/changes';
import { InvalidName } from '../../server/git/names';
import { diff, identity, isPublished, log, status, untrackedDiff } from '../../server/git/reads';
import { GitRepo, NotARepository } from '../../server/git/repo';
import { NeedsConfirm } from '../../server/git/safety';
import { cleanup, commitFile, makeRepo, makeRepoWithOrigin, sh, tempDir, write } from './helpers';

afterEach(cleanup);
const open = (dir: string) => GitRepo.open(dir);

describe('opening a repository', () => {
  it('finds the top folder from inside it', async () => {
    const dir = makeRepo();
    write(dir, 'deep/er/x.txt', 'x');
    const repo = await open(join(dir, 'deep/er'));
    expect(repo.root).toBe(dir);
  });
  it('refuses a folder that is not a repository, and one that does not exist', async () => {
    await expect(open(tempDir())).rejects.toBeInstanceOf(NotARepository);
    await expect(open('/definitely/not/here')).rejects.toBeInstanceOf(NotARepository);
  });
  it('refuses a bare repository', async () => {
    const dir = tempDir();
    sh(dir, 'init', '-q', '--bare');
    await expect(open(dir)).rejects.toThrow(/bare/);
  });
});

describe('status', () => {
  it('works in a repository with no commits', async () => {
    const dir = makeRepo({ commits: false });
    write(dir, 'x.txt', 'x');
    const s = await status(await open(dir));
    expect(s.hasCommits).toBe(false);
    expect(s.branch).toBe('main');
    expect(s.entries).toMatchObject([{ path: 'x.txt', worktree: 'untracked' }]);
  });
  it('shows staged and unstaged parts of one file, and a detached head', async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', 'one\nTWO\nthree\n');
    sh(dir, 'add', 'a.txt');
    write(dir, 'a.txt', 'one\nTWO\nthree\nfour\n');
    const repo = await open(dir);
    expect((await status(repo)).entries[0]).toMatchObject({ index: 'modified', worktree: 'modified' });
    sh(dir, 'stash', '-q');
    sh(dir, 'checkout', '-q', '--detach');
    expect(await status(repo)).toMatchObject({ detached: true, branch: null });
  });
  it('reports a merge in progress with its conflict', async () => {
    const dir = makeRepo();
    sh(dir, 'checkout', '-q', '-b', 'side');
    commitFile(dir, 'a.txt', 'side\n', 'side');
    sh(dir, 'checkout', '-q', 'main');
    commitFile(dir, 'a.txt', 'main\n', 'main');
    try {
      sh(dir, 'merge', 'side');
    } catch {
      /* conflicts are the point */
    }
    const s = await status(await open(dir));
    expect(s.inProgress).toBe('merge');
    expect(s.entries[0]).toMatchObject({ path: 'a.txt', conflict: true });
  });
});

describe('stage, unstage and commit', () => {
  it('stages and unstages files, also in a repository with no commits', async () => {
    const dir = makeRepo({ commits: false });
    write(dir, 'x.txt', 'x');
    write(dir, 'y.txt', 'y');
    const repo = await open(dir);
    await stage(repo, ['x.txt']);
    expect((await status(repo)).entries.find((e) => e.path === 'x.txt')?.index).toBe('added');
    await unstage(repo, ['x.txt']);
    expect((await status(repo)).entries.find((e) => e.path === 'x.txt')?.index).toBeNull();
    await stageAll(repo);
    await unstageAll(repo);
    expect((await status(repo)).entries.every((e) => e.index === null)).toBe(true);
  });
  it('treats names as names: spaces, a leading dash and glob characters', async () => {
    const dir = makeRepo();
    write(dir, '-dash.txt', 'd');
    write(dir, 'sp ace.txt', 's');
    write(dir, 'star*.txt', 'g');
    write(dir, 'other.txt', 'o');
    const repo = await open(dir);
    await stage(repo, ['-dash.txt', 'sp ace.txt', 'star*.txt']);
    const entries = (await status(repo)).entries;
    expect(entries.filter((e) => e.index === 'added').map((e) => e.path).sort()).toEqual(['-dash.txt', 'sp ace.txt', 'star*.txt']);
    expect(entries.find((e) => e.path === 'other.txt')?.index).toBeNull();
  });
  it('refuses paths that climb out of the repository', async () => {
    const repo = await open(makeRepo());
    await expect(stage(repo, ['../outside'])).rejects.toBeInstanceOf(InvalidName);
    await expect(stage(repo, ['/etc/passwd'])).rejects.toBeInstanceOf(InvalidName);
  });
  it('commits with a message that has quotes and a leading dash', async () => {
    const dir = makeRepo();
    write(dir, 'b.txt', 'b');
    const repo = await open(dir);
    await stage(repo, ['b.txt']);
    const { sha } = await commit(repo, { message: '-m "quoted" $(not run)' });
    expect(sh(dir, 'log', '-1', '--format=%s')).toBe('-m "quoted" $(not run)\n');
    expect(sha).toBe(sh(dir, 'rev-parse', 'HEAD').trim());
  });
  it('needs a message, and says so when nothing is staged', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    await expect(commit(repo, { message: '  ' })).rejects.toBeInstanceOf(InvalidName);
    await expect(commit(repo, { message: 'x' })).rejects.toThrow();
  });
  it('amends the last commit without a message', async () => {
    const dir = makeRepo();
    write(dir, 'b.txt', 'b');
    const repo = await open(dir);
    await stage(repo, ['b.txt']);
    await commit(repo, { amend: true });
    expect(sh(dir, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(sh(dir, 'show', '--stat', '--format=%s', 'HEAD')).toContain('b.txt');
  });
  it('asks before amending a commit that is already on the remote', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    const repo = await open(dir);
    expect(await isPublished(repo)).toBe(true);
    await expect(commit(repo, { amend: true, message: 'new' })).rejects.toBeInstanceOf(NeedsConfirm);
    await commit(repo, { amend: true, message: 'new', confirmed: true });
    expect(sh(dir, 'log', '-1', '--format=%s').trim()).toBe('new');
  });
  it('shows what the hook said when a hook refuses', async () => {
    const dir = makeRepo();
    write(dir, '.git/hooks/pre-commit', '#!/bin/sh\necho "no commits today" >&2\nexit 1\n');
    sh(dir, 'update-index', '--chmod=+x', 'a.txt');
    await import('node:fs').then((fs) => fs.chmodSync(join(dir, '.git/hooks/pre-commit'), 0o755));
    write(dir, 'b.txt', 'b');
    const repo = await open(dir);
    await stage(repo, ['b.txt']);
    await expect(commit(repo, { message: 'x' })).rejects.toThrow(/no commits today/);
    expect(repo.log().at(-1)?.stderr).toContain('no commits today');
    await commit(repo, { message: 'x', noVerify: true });
  });
  it('reads the identity, and records each write in the log with its command', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    expect(await identity(repo)).toEqual({ name: 'Test User', email: 'test@example.com' });
    write(dir, 'b.txt', 'b');
    const before = repo.version;
    await stage(repo, ['b.txt']);
    expect(repo.version).toBeGreaterThan(before);
    expect(repo.log().at(-1)).toMatchObject({ ok: true, write: true });
    expect(repo.log().at(-1)?.command).toMatch(/^git add -A/);
  });
});

describe('hunks and lines', () => {
  const setup = async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'thirty');
    // two separate changes, far apart, so there are two hunks
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    lines[1] = 'CHANGED 2';
    lines[27] = 'CHANGED 28';
    write(dir, 'a.txt', lines.join('\n') + '\n');
    return { dir, repo: await open(dir) };
  };

  it('stages one hunk and leaves the other', async () => {
    const { dir, repo } = await setup();
    expect((await diff(repo, { path: 'a.txt' })).files[0].hunks).toHaveLength(2);
    await applyPartial(repo, { path: 'a.txt', hunk: 0, target: 'stage' });
    const staged = await diff(repo, { staged: true });
    expect(staged.files[0].hunks).toHaveLength(1);
    expect(staged.files[0].hunks[0].lines.some((l) => l.text === 'CHANGED 2')).toBe(true);
    expect((await diff(repo, { path: 'a.txt' })).files[0].hunks).toHaveLength(1);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toContain('CHANGED 28');
  });
  it('unstages one hunk again', async () => {
    const { repo } = await setup();
    await stage(repo, ['a.txt']);
    await applyPartial(repo, { path: 'a.txt', hunk: 1, target: 'unstage' });
    const staged = await diff(repo, { staged: true });
    expect(staged.files[0].hunks).toHaveLength(1);
    expect(staged.files[0].hunks[0].lines.some((l) => l.text === 'CHANGED 2')).toBe(true);
  });
  it('stages single lines of a hunk', async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', 'a\nb\nc\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'abc');
    write(dir, 'a.txt', 'a\nB\nc\nd\ne\n');
    const repo = await open(dir);
    const hunk = (await diff(repo)).files[0].hunks[0];
    const pick = (text: string, type: 'add' | 'del') => hunk.lines.findIndex((l) => l.text === text && l.type === type);
    // stage the new line "d" only
    await applyPartial(repo, { path: 'a.txt', hunk: 0, lines: [pick('d', 'add')], target: 'stage' });
    expect(sh(dir, 'show', ':a.txt')).toBe('a\nb\nc\nd\n');
    // then unstage it again
    const stagedHunk = (await diff(repo, { staged: true })).files[0].hunks[0];
    const stagedD = stagedHunk.lines.findIndex((l) => l.text === 'd' && l.type === 'add');
    await applyPartial(repo, { path: 'a.txt', hunk: 0, lines: [stagedD], target: 'unstage' });
    expect(sh(dir, 'show', ':a.txt')).toBe('a\nb\nc\n');
  });
  it('discards chosen lines from the working folder, after saving a copy', async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', 'a\nb\nc\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'abc');
    write(dir, 'a.txt', 'a\nb\nc\nd\ne\n');
    const repo = await open(dir);
    const hunk = (await diff(repo)).files[0].hunks[0];
    const d = hunk.lines.findIndex((l) => l.text === 'd');
    await expect(applyPartial(repo, { path: 'a.txt', hunk: 0, lines: [d], target: 'discard' })).rejects.toBeInstanceOf(NeedsConfirm);
    await applyPartial(repo, { path: 'a.txt', hunk: 0, lines: [d], target: 'discard', confirmed: true });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('a\nb\nc\ne\n');
    expect(await listSnapshots(repo)).toHaveLength(1);
  });
  it('takes a new, untracked file in pieces', async () => {
    const dir = makeRepo();
    write(dir, 'new.txt', 'one\ntwo\nthree\n');
    const repo = await open(dir);
    await applyPartial(repo, { path: 'new.txt', hunk: 0, lines: [0, 1], target: 'stage' });
    expect(sh(dir, 'show', ':new.txt')).toBe('one\ntwo\n');
  });
  it('says so when the change is gone', async () => {
    const { repo } = await setup();
    await expect(applyPartial(repo, { path: 'a.txt', hunk: 9, target: 'stage' })).rejects.toThrow(/no longer there/);
    await expect(applyPartial(repo, { path: 'a.txt', hunk: 0, lines: [], target: 'stage' })).rejects.toBeInstanceOf(InvalidName);
  });
});

describe('discard, trash and snapshots', () => {
  it('asks first, then restores tracked files and keeps a copy', async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', 'changed\n');
    const repo = await open(dir);
    await expect(discard(repo, ['a.txt'])).rejects.toBeInstanceOf(NeedsConfirm);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('changed\n');
    const result = await discard(repo, ['a.txt'], { confirmed: true });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(result.snapshot).not.toBeNull();
    await restoreSnapshot(repo, (await listSnapshots(repo))[0].ref);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('changed\n');
  });
  it('moves untracked files to the trash and can bring them back', async () => {
    const dir = makeRepo();
    write(dir, 'junk/new.txt', 'precious\n');
    const repo = await open(dir);
    const result = await discard(repo, ['junk/new.txt'], { confirmed: true });
    expect(result.trashed).toBe(1);
    expect(existsSync(join(dir, 'junk/new.txt'))).toBe(false);
    const [batch] = listTrash(repo);
    expect(batch.files).toEqual(['junk/new.txt']);
    expect(restoreTrash(repo, batch.id)).toEqual(['junk/new.txt']);
    expect(readFileSync(join(dir, 'junk/new.txt'), 'utf8')).toBe('precious\n');
  });
  it('discards a staged new file too when asked, without losing it', async () => {
    const dir = makeRepo();
    write(dir, 'n.txt', 'n\n');
    sh(dir, 'add', 'n.txt');
    const repo = await open(dir);
    await discard(repo, ['n.txt'], { confirmed: true, includeStaged: true });
    expect(existsSync(join(dir, 'n.txt'))).toBe(false);
    expect(listTrash(repo)[0].files).toEqual(['n.txt']);
  });
  it('ignores paths that have no changes', async () => {
    const repo = await open(makeRepo());
    expect(await discard(repo, ['a.txt'])).toEqual({ snapshot: null, trashed: 0 });
  });
  it('reset --hard asks, saves a copy, and can be undone', async () => {
    const dir = makeRepo();
    commitFile(dir, 'b.txt', 'b\n', 'second');
    write(dir, 'a.txt', 'work in progress\n');
    const repo = await open(dir);
    await expect(reset(repo, 'hard', 'HEAD~1')).rejects.toBeInstanceOf(NeedsConfirm);
    await reset(repo, 'hard', 'HEAD~1', { confirmed: true });
    expect(existsSync(join(dir, 'b.txt'))).toBe(false);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    await restoreSnapshot(repo, (await listSnapshots(repo))[0].ref);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('work in progress\n');
  });
  it('soft reset keeps the changes staged', async () => {
    const dir = makeRepo();
    commitFile(dir, 'b.txt', 'b\n', 'second');
    const repo = await open(dir);
    await reset(repo, 'soft', 'HEAD~1');
    expect((await status(repo)).entries[0]).toMatchObject({ path: 'b.txt', index: 'added' });
    expect(await log(repo)).toHaveLength(1);
  });
});

describe('untracked diff', () => {
  it('shows a new file as all additions, and a binary one as binary', async () => {
    const dir = makeRepo();
    write(dir, 'new.txt', 'a\nb\n');
    write(dir, 'bin.dat', 'a\0b');
    const repo = await open(dir);
    expect((await untrackedDiff(repo, 'new.txt')).files[0]).toMatchObject({ path: 'new.txt', status: 'added', additions: 2 });
    expect((await untrackedDiff(repo, 'bin.dat')).files[0].binary).toBe(true);
  });
});
