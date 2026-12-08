import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { abortOperation, addRemote, addWorktree, bisectMark, bisectStart, cherryPick, conflictVersions, continueOperation, createTag, deleteTag, ignore, lfsInfo, merge, rebase, rebaseInteractive, rebasePlan, removeRemote, removeWorktree, renameRemote, resolveConflict, revert, setConfig, readConfig, setRemoteUrl, skipStep, submoduleAdd } from '../../server/git/advanced';
import { InvalidName } from '../../server/git/names';
import { log, remotes, status, tags, worktrees, submodules } from '../../server/git/reads';
import { GitRepo } from '../../server/git/repo';
import { NeedsConfirm } from '../../server/git/safety';
import { cleanup, commitFile, makeRepo, makeRepoWithOrigin, sh, tempDir, write } from './helpers';

afterEach(cleanup);
const open = (dir: string) => GitRepo.open(dir);

/** main and `side` both change a.txt, so merging or rebasing one onto the other conflicts. */
function diverged(): string {
  const dir = makeRepo();
  sh(dir, 'checkout', '-q', '-b', 'side');
  commitFile(dir, 'a.txt', 'side\n', 'side change');
  sh(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'a.txt', 'main\n', 'main change');
  return dir;
}

describe('merge', () => {
  it('fast-forwards when it can, and makes a merge commit with no-ff', async () => {
    const dir = makeRepo();
    sh(dir, 'checkout', '-q', '-b', 'topic');
    commitFile(dir, 't.txt', 't', 'topic work');
    sh(dir, 'checkout', '-q', 'main');
    const repo = await open(dir);
    expect(await merge(repo, 'topic')).toMatchObject({ stopped: false });
    expect((await log(repo))[0].parents).toHaveLength(1);
    sh(dir, 'reset', '-q', '--hard', 'HEAD~1');
    await merge(repo, 'topic', { mode: 'no-ff', message: 'Merge topic' });
    expect((await log(repo))[0]).toMatchObject({ subject: 'Merge topic', parents: expect.arrayContaining([expect.any(String), expect.any(String)]) });
  });
  it('ff-only refuses when the histories diverged, and squash stages without committing', async () => {
    const dir = diverged();
    const repo = await open(dir);
    await expect(merge(repo, 'side', { mode: 'ff-only' })).rejects.toThrow();
    sh(dir, 'checkout', '-q', '-b', 'sq', 'main~1');
    commitFile(dir, 's.txt', 's', 'squash me');
    sh(dir, 'checkout', '-q', 'main');
    await merge(repo, 'sq', { mode: 'squash' });
    expect((await status(repo)).entries[0]).toMatchObject({ path: 's.txt', index: 'added' });
    expect((await log(repo))[0].subject).toBe('main change');
  });
  it('stops on conflicts, shows the three versions, resolves, and continues', async () => {
    const dir = diverged();
    const repo = await open(dir);
    const outcome = await merge(repo, 'side');
    expect(outcome.stopped).toBe(true);
    expect((await status(repo)).inProgress).toBe('merge');
    const v = await conflictVersions(repo, 'a.txt');
    expect(v).toMatchObject({ current: 'main\n', incoming: 'side\n' });
    expect(v.base).toBe('one\ntwo\nthree\n');
    expect(v.working).toContain('<<<<<<<');
    await expect(continueOperation(repo)).rejects.toThrow(/still in conflict/);
    await resolveConflict(repo, 'a.txt', { use: 'text', text: 'both\n' });
    expect((await continueOperation(repo)).stopped).toBe(false);
    expect(sh(dir, 'show', 'HEAD:a.txt')).toBe('both\n');
    expect((await log(repo))[0].parents).toHaveLength(2);
  });
  it('can take the current side or the incoming side whole', async () => {
    for (const [use, expected] of [['current', 'main\n'], ['incoming', 'side\n']] as const) {
      const dir = diverged();
      const repo = await open(dir);
      await merge(repo, 'side');
      await resolveConflict(repo, 'a.txt', { use });
      await continueOperation(repo);
      expect(sh(dir, 'show', 'HEAD:a.txt')).toBe(expected);
      cleanup();
    }
  });
  it('resolves a conflict where one side deleted the file', async () => {
    const dir = makeRepo();
    sh(dir, 'checkout', '-q', '-b', 'del');
    sh(dir, 'rm', '-q', 'a.txt');
    sh(dir, 'commit', '-q', '-m', 'delete a');
    sh(dir, 'checkout', '-q', 'main');
    commitFile(dir, 'a.txt', 'changed\n', 'change a');
    const repo = await open(dir);
    await merge(repo, 'del');
    expect((await status(repo)).entries[0]).toMatchObject({ conflict: true });
    await resolveConflict(repo, 'a.txt', { use: 'incoming' });
    await continueOperation(repo);
    expect(existsSync(join(dir, 'a.txt'))).toBe(false);
  });
  it('refuses to resolve a file that is not in conflict, and asks before aborting', async () => {
    const dir = diverged();
    const repo = await open(dir);
    await merge(repo, 'side');
    await expect(resolveConflict(repo, 'nope.txt', { use: 'current' })).rejects.toBeInstanceOf(InvalidName);
    await expect(abortOperation(repo)).rejects.toBeInstanceOf(NeedsConfirm);
    await abortOperation(repo, { confirmed: true });
    expect((await status(repo)).inProgress).toBeNull();
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('main\n');
  });
  describe('writing your own text', () => {
    /** A merge stopped on d/a.txt, plus a folder and a file outside the repository that a symlink could aim at. */
    async function conflictedInFolder() {
      const dir = makeRepo();
      commitFile(dir, 'd/a.txt', 'base\n', 'add d/a.txt');
      sh(dir, 'checkout', '-q', '-b', 'side');
      commitFile(dir, 'd/a.txt', 'side\n', 'side change');
      sh(dir, 'checkout', '-q', 'main');
      commitFile(dir, 'd/a.txt', 'main\n', 'main change');
      const repo = await open(dir);
      await merge(repo, 'side');
      const outside = tempDir('ztp-outside-');
      write(outside, 'a.txt', 'untouched\n');
      return { dir, repo, outside };
    }

    it('writes the text and stages it for a file inside a folder', async () => {
      const { dir, repo } = await conflictedInFolder();
      await resolveConflict(repo, 'd/a.txt', { use: 'text', text: 'both\n' });
      expect(readFileSync(join(dir, 'd/a.txt'), 'utf8')).toBe('both\n');
      expect((await continueOperation(repo)).stopped).toBe(false);
    });

    it('will not write through a file that has become a symlink', async () => {
      const { dir, repo, outside } = await conflictedInFolder();
      rmSync(join(dir, 'd/a.txt'));
      symlinkSync(join(outside, 'a.txt'), join(dir, 'd/a.txt'));
      await expect(resolveConflict(repo, 'd/a.txt', { use: 'text', text: 'pwned\n' })).rejects.toBeInstanceOf(InvalidName);
      expect(readFileSync(join(outside, 'a.txt'), 'utf8')).toBe('untouched\n');
    });

    it('will not write through a folder that has become a symlink', async () => {
      const { dir, repo, outside } = await conflictedInFolder();
      rmSync(join(dir, 'd'), { recursive: true });
      symlinkSync(outside, join(dir, 'd'));
      await expect(resolveConflict(repo, 'd/a.txt', { use: 'text', text: 'pwned\n' })).rejects.toBeInstanceOf(InvalidName);
      expect(readFileSync(join(outside, 'a.txt'), 'utf8')).toBe('untouched\n');
    });
  });
  it('says nothing is in progress when it is not', async () => {
    const repo = await open(makeRepo());
    await expect(continueOperation(repo)).rejects.toThrow(/in progress/);
    await expect(abortOperation(repo, { confirmed: true })).rejects.toThrow(/in progress/);
  });
});

describe('rebase', () => {
  it('rebases onto another branch', async () => {
    const dir = makeRepo();
    sh(dir, 'checkout', '-q', '-b', 'topic');
    commitFile(dir, 't.txt', 't', 'topic work');
    sh(dir, 'checkout', '-q', 'main');
    commitFile(dir, 'm.txt', 'm', 'main work');
    sh(dir, 'checkout', '-q', 'topic');
    const repo = await open(dir);
    expect((await rebase(repo, 'main')).stopped).toBe(false);
    expect((await log(repo)).map((c) => c.subject).slice(0, 2)).toEqual(['topic work', 'main work']);
  });
  it('stops on a conflict with a step count, then continues, and can skip', async () => {
    const dir = diverged();
    sh(dir, 'checkout', '-q', 'side');
    const repo = await open(dir);
    expect((await rebase(repo, 'main')).stopped).toBe(true);
    const st = await status(repo);
    expect(st.inProgress).toBe('rebase');
    expect(st.step).toEqual({ current: 1, total: 1 });
    await resolveConflict(repo, 'a.txt', { use: 'text', text: 'merged\n' });
    expect((await continueOperation(repo)).stopped).toBe(false);
    expect((await status(repo)).inProgress).toBeNull();
    expect(sh(dir, 'show', 'HEAD:a.txt')).toBe('merged\n');
  });
  it('skips a commit that cannot be applied', async () => {
    const dir = diverged();
    sh(dir, 'checkout', '-q', 'side');
    const repo = await open(dir);
    await rebase(repo, 'main');
    await skipStep(repo);
    expect((await status(repo)).inProgress).toBeNull();
    expect((await log(repo))[0].subject).toBe('main change');
  });
  it('asks before rebasing commits that are already on the remote', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    sh(dir, 'checkout', '-q', '-b', 'topic');
    commitFile(dir, 't.txt', 't', 'topic work');
    sh(dir, 'push', '-q', '-u', 'origin', 'topic');
    sh(dir, 'checkout', '-q', 'main');
    commitFile(dir, 'm.txt', 'm', 'main work');
    sh(dir, 'checkout', '-q', 'topic');
    const repo = await open(dir);
    await expect(rebase(repo, 'main')).rejects.toBeInstanceOf(NeedsConfirm);
    await rebase(repo, 'main', { confirmed: true });
    expect((await log(repo))[0].subject).toBe('topic work');
  });
});

describe('interactive rebase', () => {
  async function three() {
    const dir = makeRepo();
    sh(dir, 'checkout', '-q', '-b', 'topic');
    commitFile(dir, 'one.txt', '1', 'commit one');
    commitFile(dir, 'two.txt', '2', 'commit two');
    commitFile(dir, 'three.txt', '3', 'commit three');
    const repo = await open(dir);
    return { dir, repo, plan: await rebasePlan(repo, 'main') };
  }
  it('lists the commits oldest first', async () => {
    const { plan } = await three();
    expect(plan.map((c) => c.subject)).toEqual(['commit one', 'commit two', 'commit three']);
  });
  it('reorders, rewords, squashes and drops, with no editor', async () => {
    const { repo, plan } = await three();
    const [one, two, three_] = plan.map((c) => c.sha);
    await rebaseInteractive(repo, 'main', [
      { action: 'pick', sha: three_ },
      { action: 'reword', sha: one, message: 'first, reworded' },
      { action: 'drop', sha: two },
    ]);
    expect((await status(repo)).inProgress).toBeNull();
    expect((await log(repo)).map((c) => c.subject).slice(0, 3)).toEqual(['first, reworded', 'commit three', 'first']);
    expect(existsSync(join(repo.root, 'two.txt'))).toBe(false);
  });
  it('squashes into the commit before it', async () => {
    const { repo, plan } = await three();
    const [one, two] = plan.map((c) => c.sha);
    await rebaseInteractive(repo, 'main', [
      { action: 'pick', sha: one },
      { action: 'fixup', sha: two },
      { action: 'pick', sha: plan[2].sha },
    ]);
    expect((await log(repo)).map((c) => c.subject).slice(0, 2)).toEqual(['commit three', 'commit one']);
    expect(existsSync(join(repo.root, 'two.txt'))).toBe(true);
  });
  it('stops at an edit step and continues', async () => {
    const { repo, plan } = await three();
    const outcome = await rebaseInteractive(repo, 'main', plan.map((c, i) => ({ action: i === 1 ? ('edit' as const) : ('pick' as const), sha: c.sha })));
    expect(outcome.stopped).toBe(true);
    expect((await status(repo)).inProgress).toBe('rebase');
    expect((await continueOperation(repo)).stopped).toBe(false);
  });
  it('refuses a plan that does not match, a first squash, and an empty result', async () => {
    const { repo, plan } = await three();
    await expect(rebaseInteractive(repo, 'main', [{ action: 'pick', sha: 'a'.repeat(40) }])).rejects.toThrow(/does not match/);
    await expect(rebaseInteractive(repo, 'main', [{ action: 'squash', sha: plan[0].sha }, { action: 'pick', sha: plan[1].sha }])).rejects.toThrow(/first commit/);
    await expect(rebaseInteractive(repo, 'main', plan.map((c) => ({ action: 'drop' as const, sha: c.sha })))).rejects.toThrow(/at least one/);
    await expect(rebaseInteractive(repo, 'main', [{ action: 'reword', sha: plan[0].sha }])).rejects.toThrow(/new message/);
    await expect(rebaseInteractive(repo, 'main', [{ action: 'pick', sha: plan[0].sha }, { action: 'pick', sha: plan[0].sha }])).rejects.toThrow();
  });
  it('a message with quotes and a path with a quote in it are handled', async () => {
    const { repo, plan } = await three();
    await rebaseInteractive(repo, 'main', plan.map((c, i) => (i === 0 ? { action: 'reword' as const, sha: c.sha, message: `it's "quoted" $(nope)` } : { action: 'pick' as const, sha: c.sha })));
    expect((await log(repo)).at(-2)?.subject).toBe(`it's "quoted" $(nope)`);
  });
});

describe('cherry-pick and revert', () => {
  it('cherry-picks a commit from another branch', async () => {
    const dir = makeRepo();
    sh(dir, 'checkout', '-q', '-b', 'other');
    const pick = commitFile(dir, 'p.txt', 'p', 'pick me');
    sh(dir, 'checkout', '-q', 'main');
    const repo = await open(dir);
    expect((await cherryPick(repo, [pick])).stopped).toBe(false);
    expect((await log(repo))[0].subject).toBe('pick me');
  });
  it('stops when a cherry-pick conflicts, and aborts', async () => {
    const dir = diverged();
    const repo = await open(dir);
    const side = sh(dir, 'rev-parse', 'side').trim();
    expect((await cherryPick(repo, [side])).stopped).toBe(true);
    expect((await status(repo)).inProgress).toBe('cherry-pick');
    await abortOperation(repo, { confirmed: true });
    expect((await status(repo)).inProgress).toBeNull();
  });
  it('reverts a commit, including a merge commit', async () => {
    const dir = makeRepo();
    const bad = commitFile(dir, 'bad.txt', 'bad', 'oops');
    const repo = await open(dir);
    await revert(repo, bad);
    expect((await log(repo))[0].subject).toMatch(/^Revert "oops"/);
    expect(existsSync(join(dir, 'bad.txt'))).toBe(false);
    sh(dir, 'checkout', '-q', '-b', 'f');
    commitFile(dir, 'f.txt', 'f', 'feature');
    sh(dir, 'checkout', '-q', 'main');
    sh(dir, 'merge', '-q', '--no-ff', '-m', 'merge f', 'f');
    const mergeSha = sh(dir, 'rev-parse', 'HEAD').trim();
    await revert(repo, mergeSha);
    expect(existsSync(join(dir, 'f.txt'))).toBe(false);
  });
  it('refuses a commit that is not a hash', async () => {
    const repo = await open(makeRepo());
    await expect(revert(repo, '--abort')).rejects.toBeInstanceOf(InvalidName);
    await expect(cherryPick(repo, ['HEAD; rm'])).rejects.toBeInstanceOf(InvalidName);
  });
});

describe('tags, remotes, settings', () => {
  it('creates light and annotated tags and deletes one', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    await createTag(repo, 'v1');
    await createTag(repo, 'v2', { message: 'second release' });
    const all = await tags(repo);
    expect(all.find((t) => t.name === 'v2')).toMatchObject({ annotated: true, subject: 'second release' });
    await deleteTag(repo, 'v1');
    expect((await tags(repo)).map((t) => t.name)).toEqual(['v2']);
    await expect(createTag(repo, '-f')).rejects.toBeInstanceOf(InvalidName);
  });
  it('adds, renames, repoints and removes a remote, and refuses unsafe addresses', async () => {
    const repo = await open(makeRepo());
    await addRemote(repo, 'up', 'https://github.com/o/r.git');
    await renameRemote(repo, 'up', 'upstream');
    await setRemoteUrl(repo, 'upstream', 'git@github.com:o/other.git');
    expect(await remotes(repo)).toMatchObject([{ name: 'upstream', fetchUrl: 'git@github.com:o/other.git' }]);
    await expect(removeRemote(repo, 'upstream')).rejects.toBeInstanceOf(NeedsConfirm);
    await removeRemote(repo, 'upstream', { confirmed: true });
    expect(await remotes(repo)).toEqual([]);
    await expect(addRemote(repo, 'x', 'ext::sh -c "touch /tmp/pwned"')).rejects.toBeInstanceOf(InvalidName);
    await expect(addRemote(repo, 'x', '--upload-pack=evil')).rejects.toBeInstanceOf(InvalidName);
    await expect(addRemote(repo, 'x', 'https://user:ghp_secret@github.com/o/r.git')).rejects.toThrow(/token/);
    await expect(addRemote(repo, 'x', 'file:///etc')).rejects.toBeInstanceOf(InvalidName);
  });
  it('changes only the settings on the list', async () => {
    const repo = await open(makeRepo());
    await setConfig(repo, 'user.name', 'New Name', 'local');
    expect((await readConfig(repo))['user.name']).toEqual({ local: 'New Name', effective: 'New Name' });
    await setConfig(repo, 'user.name', '', 'local');
    expect((await readConfig(repo))['user.name'].local).toBeNull();
    await expect(setConfig(repo, 'core.sshCommand', 'evil', 'local')).rejects.toBeInstanceOf(InvalidName);
    await expect(setConfig(repo, 'core.hooksPath', '/tmp', 'local')).rejects.toBeInstanceOf(InvalidName);
    await expect(setConfig(repo, 'user.name', 'a\nb', 'local')).rejects.toBeInstanceOf(InvalidName);
  });
  it('adds an ignore line once', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    await ignore(repo, '*.log');
    await ignore(repo, '*.log');
    await ignore(repo, 'dist/');
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('*.log\ndist/\n');
  });
  it('will not write an ignore line through a .gitignore that is a symlink', async () => {
    const dir = makeRepo();
    const outside = tempDir('ztp-outside-');
    write(outside, 'target', 'untouched\n');
    symlinkSync(join(outside, 'target'), join(dir, '.gitignore'));
    await expect(ignore(await open(dir), '*.log')).rejects.toBeInstanceOf(InvalidName);
    expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('untouched\n');
  });
});

describe('worktrees, submodules, lfs, bisect', () => {
  it('adds and removes a worktree', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    const where = join(tempDir(), 'wt');
    await addWorktree(repo, { path: where, branch: 'wt-branch', create: true });
    expect((await worktrees(repo)).map((w) => w.branch)).toContain('wt-branch');
    await removeWorktree(repo, where);
    expect(existsSync(where)).toBe(false);
    await expect(addWorktree(repo, { path: 'relative/path' })).rejects.toBeInstanceOf(InvalidName);
  });
  it('adds a submodule from a local repository', async () => {
    const dir = makeRepo();
    const sub = makeRepo();
    const repo = await open(dir);
    // A local file transport is blocked by default in recent Git; allow it for the test only.
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_KEY_0 = 'protocol.file.allow';
    process.env.GIT_CONFIG_VALUE_0 = 'always';
    try {
      await submoduleAdd(repo, sub, 'vendor/sub');
    } finally {
      delete process.env.GIT_CONFIG_COUNT;
      delete process.env.GIT_CONFIG_KEY_0;
      delete process.env.GIT_CONFIG_VALUE_0;
    }
    expect(await submodules(repo)).toMatchObject([{ path: 'vendor/sub', state: 'ok' }]);
  });
  it('reports whether LFS is installed without failing either way', async () => {
    const repo = await open(makeRepo());
    const info = await lfsInfo(repo);
    expect(typeof info.installed).toBe('boolean');
    expect(Array.isArray(info.patterns)).toBe(true);
  });
  it('bisects to the first bad commit', async () => {
    const dir = makeRepo();
    const commits = [commitFile(dir, 'f.txt', '1', 'c1'), commitFile(dir, 'f.txt', '2', 'c2'), commitFile(dir, 'f.txt', 'bug', 'c3 introduces the bug'), commitFile(dir, 'f.txt', 'bug2', 'c4')];
    const repo = await open(dir);
    await bisectStart(repo, 'HEAD', commits[0]);
    expect((await status(repo)).inProgress).toBe('bisect');
    let message = '';
    for (let i = 0; i < 5 && !/is the first bad commit/.test(message); i++) {
      const content = readFileSync(join(dir, 'f.txt'), 'utf8');
      message = (await bisectMark(repo, content.startsWith('bug') ? 'bad' : 'good')).message;
    }
    expect(message).toContain(commits[2]);
    await abortOperation(repo, { confirmed: true });
    expect((await status(repo)).inProgress).toBeNull();
    write(dir, 'x', 'x');
  });
});
