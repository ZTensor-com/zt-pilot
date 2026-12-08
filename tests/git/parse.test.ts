import { afterEach, describe, expect, it } from 'vitest';
import { parseBlame, parseBranches, parseDecorations, parseDiff, parseDiffRaw, parseLog, parseRemotes, parseStashes, parseStatus, parseTags, parseWorktrees, LOG_FORMAT } from '../../server/git/parse';
import { cleanup, commitFile, makeRepo, sh, write } from './helpers';

afterEach(cleanup);

describe('parseStatus', () => {
  it('reads the branch header', () => {
    const s = parseStatus('# branch.oid abc123\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0');
    expect(s).toMatchObject({ branch: 'main', head: 'abc123', upstream: 'origin/main', ahead: 2, behind: 1, detached: false });
  });
  it('knows a detached head and an unborn branch', () => {
    expect(parseStatus('# branch.oid abc\0# branch.head (detached)\0').detached).toBe(true);
    expect(parseStatus('# branch.oid (initial)\0# branch.head main\0').head).toBeNull();
  });
  it('reads changed, renamed, conflicted and untracked entries, with spaces in names', () => {
    const out = [
      '1 .M N... 100644 100644 100644 aaa bbb my file.txt',
      '1 A. N... 000000 100644 100644 000 bbb new.txt',
      '2 R. N... 100644 100644 100644 aaa bbb R100 to.txt',
      'from.txt',
      'u UU N... 100644 100644 100644 100644 a b c clash.txt',
      '? loose file.txt',
      '',
    ].join('\0');
    const { entries } = parseStatus(out);
    expect(entries).toHaveLength(5);
    expect(entries[0]).toMatchObject({ path: 'my file.txt', index: null, worktree: 'modified' });
    expect(entries[1]).toMatchObject({ path: 'new.txt', index: 'added', worktree: null });
    expect(entries[2]).toMatchObject({ path: 'to.txt', origPath: 'from.txt', index: 'renamed' });
    expect(entries[3]).toMatchObject({ path: 'clash.txt', conflict: true });
    expect(entries[4]).toMatchObject({ path: 'loose file.txt', worktree: 'untracked' });
  });
  it('caps a very large status', () => {
    const out = Array.from({ length: 20 }, (_, i) => `? f${i}`).join('\0') + '\0';
    const s = parseStatus(out, 5);
    expect(s.entries).toHaveLength(5);
    expect(s.truncated).toBe(true);
  });
});

describe('parseDecorations and parseLog', () => {
  it('sorts refs into kinds', () => {
    expect(parseDecorations('HEAD -> main, tag: v1, origin/main, origin/HEAD, feature', ['origin'])).toEqual([
      { name: 'main', type: 'branch', current: true },
      { name: 'v1', type: 'tag' },
      { name: 'origin/main', type: 'remote' },
      { name: 'origin/HEAD', type: 'remote' },
      { name: 'feature', type: 'branch' },
    ]);
  });
  it('reads real log output', () => {
    const repo = makeRepo();
    commitFile(repo, 'b.txt', 'b\n', 'second, with | pipes and "quotes"');
    const log = parseLog(sh(repo, 'log', `--format=${LOG_FORMAT}`), []);
    expect(log).toHaveLength(2);
    expect(log[0].subject).toBe('second, with | pipes and "quotes"');
    expect(log[0].parents).toEqual([log[1].sha]);
    expect(log[0].refs[0]).toMatchObject({ name: 'main', current: true });
    expect(log[1].parents).toEqual([]);
    expect(log[0].short).toHaveLength(7);
  });
});

describe('parseDiff', () => {
  it('reads hunks, counts and the file name', () => {
    const repo = makeRepo();
    write(repo, 'a.txt', 'one\nTWO\nthree\nfour\n');
    const files = parseDiffRaw(sh(repo, 'diff'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: 'a.txt', status: 'modified', additions: 2, deletions: 1 });
    expect(files[0].hunks[0].lines.map((l) => l.type)).toEqual(['context', 'del', 'add', 'context', 'add']);
    expect(files[0].rawHeader.startsWith('diff --git')).toBe(true);
  });
  it('reads added, deleted and renamed files', () => {
    const repo = makeRepo();
    sh(repo, 'mv', 'a.txt', 'renamed.txt');
    write(repo, 'new.txt', 'x\n');
    sh(repo, 'add', '-A');
    const files = parseDiff(sh(repo, 'diff', '--cached', '-M')).files;
    const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
    expect(byPath['renamed.txt']).toMatchObject({ status: 'renamed', oldPath: 'a.txt' });
    expect(byPath['new.txt'].status).toBe('added');
  });
  it('handles names with spaces and non-ASCII characters', () => {
    const repo = makeRepo();
    write(repo, 'sp ace/ü.txt', 'x\n');
    sh(repo, 'add', '-A');
    const files = parseDiff(sh(repo, '-c', 'core.quotepath=false', 'diff', '--cached')).files;
    expect(files[0].path).toBe('sp ace/ü.txt');
  });
  it('flags binary files and notes a missing final newline', () => {
    const repo = makeRepo();
    write(repo, 'bin.dat', 'a\0b');
    write(repo, 'a.txt', 'one\ntwo\nthree');
    sh(repo, 'add', '-A');
    const files = parseDiff(sh(repo, 'diff', '--cached')).files;
    expect(files.find((f) => f.path === 'bin.dat')?.binary).toBe(true);
    const a = files.find((f) => f.path === 'a.txt')!;
    expect(a.hunks[0].lines.some((l) => l.type === 'meta')).toBe(true);
  });
});

describe('the small parsers', () => {
  it('branches', () => {
    const line = (parts: string[]) => parts.join('\x1f');
    const out = [
      line(['refs/heads/main', 'abc', 'origin/main', '[ahead 2, behind 1]', '*', 'subject', '2026-01-01']),
      line(['refs/heads/old', 'def', 'origin/old', '[gone]', ' ', 's', 'd']),
      line(['refs/remotes/origin/main', 'abc', '', '', ' ', 's', 'd']),
      line(['refs/remotes/origin/HEAD', 'abc', '', '', ' ', 's', 'd']),
    ].join('\n');
    const b = parseBranches(out);
    expect(b).toHaveLength(3);
    expect(b[0]).toMatchObject({ name: 'main', current: true, ahead: 2, behind: 1, upstream: 'origin/main' });
    expect(b[1].gone).toBe(true);
    expect(b[2]).toMatchObject({ name: 'origin/main', remote: true });
  });
  it('tags, stashes, remotes, worktrees', () => {
    expect(parseTags('v1\x1fabc\x1ftag\x1fdef\x1fmsg\nlight\x1fxyz\x1fcommit\x1f\x1fs')).toEqual([
      { name: 'v1', sha: 'def', annotated: true, subject: 'msg' },
      { name: 'light', sha: 'xyz', annotated: false, subject: 's' },
    ]);
    expect(parseStashes('stash@{1}\x1fabc\x1fWIP on main\x1fd')[0]).toMatchObject({ index: 1, message: 'WIP on main' });
    expect(parseRemotes('origin\thttps://h/o/r.git (fetch)\norigin\thttps://h/o/r.git (push)\n')).toEqual([{ name: 'origin', fetchUrl: 'https://h/o/r.git', pushUrl: 'https://h/o/r.git' }]);
    expect(parseWorktrees('worktree /a\nHEAD abc\nbranch refs/heads/main\n\nworktree /b\nHEAD def\ndetached\n')).toMatchObject([{ path: '/a', branch: 'main' }, { path: '/b', detached: true }]);
  });
  it('blame', () => {
    const repo = makeRepo();
    const lines = parseBlame(sh(repo, 'blame', '--line-porcelain', 'a.txt'));
    expect(lines.map((l) => l.text)).toEqual(['one', 'two', 'three']);
    expect(lines[0].author).toBe('Test User');
  });
});
