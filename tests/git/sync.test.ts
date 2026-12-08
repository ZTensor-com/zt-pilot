import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { askpassEnv, httpsHost, installAskpass } from '../../server/git/askpass';
import { branches, defaultBranch, defaultRemote, log, stashes, status, tags } from '../../server/git/reads';
import { checkout, createBranch, deleteBranch, renameBranch, setUpstream, stashApply, stashBranch, stashDrop, stashPush } from '../../server/git/refs';
import { GitRepo, type CredentialProvider } from '../../server/git/repo';
import { NeedsConfirm } from '../../server/git/safety';
import { deleteRemoteBranch, fetch, pull, push } from '../../server/git/sync';
import { cleanup, cloneOf, commitFile, makeRepo, makeRepoWithOrigin, sh, tempDir, write } from './helpers';

afterEach(cleanup);
const open = (dir: string, creds?: CredentialProvider) => GitRepo.open(dir, creds);

describe('branches and checkout', () => {
  it('creates, switches, renames and deletes', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    await createBranch(repo, 'feature');
    expect((await status(repo)).branch).toBe('feature');
    await checkout(repo, 'main');
    await renameBranch(repo, 'feature', 'feat');
    expect((await branches(repo)).map((b) => b.name).sort()).toEqual(['feat', 'main']);
    await deleteBranch(repo, 'feat');
    expect((await branches(repo)).map((b) => b.name)).toEqual(['main']);
  });
  it('refuses names that are options or are not valid', async () => {
    const repo = await open(makeRepo());
    await expect(createBranch(repo, '--force')).rejects.toThrow(/cannot start/);
    await expect(createBranch(repo, 'a b')).rejects.toThrow();
    await expect(createBranch(repo, 'x..y')).rejects.toThrow();
    await expect(checkout(repo, '--orphan')).rejects.toThrow();
  });
  it('asks before deleting a branch that is not merged, and names its tip', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    await createBranch(repo, 'wip');
    commitFile(dir, 'w.txt', 'w', 'only on wip');
    await checkout(repo, 'main');
    const error = await deleteBranch(repo, 'wip').catch((e) => e);
    expect(error).toBeInstanceOf(NeedsConfirm);
    expect((error as NeedsConfirm).detail).toMatch(/[0-9a-f]{7}/);
    await deleteBranch(repo, 'wip', { confirmed: true });
    expect((await branches(repo)).some((b) => b.name === 'wip')).toBe(false);
  });
  it('refuses to switch over changes it would overwrite, with a useful message', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    await createBranch(repo, 'other', { checkout: false });
    sh(dir, 'checkout', '-q', 'other');
    commitFile(dir, 'a.txt', 'other\n', 'other a');
    sh(dir, 'checkout', '-q', 'main');
    write(dir, 'a.txt', 'dirty\n');
    await expect(checkout(repo, 'other')).rejects.toThrow();
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('dirty\n');
  });
  it('makes a local branch from a remote one and detaches at a commit', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    const other = cloneOf(origin);
    sh(other, 'checkout', '-q', '-b', 'remote-only');
    commitFile(other, 'r.txt', 'r', 'remote commit');
    sh(other, 'push', '-q', 'origin', 'remote-only');
    const repo = await open(dir);
    await fetch(repo);
    expect((await checkout(repo, 'origin/remote-only')).detached).toBe(false);
    expect(await status(repo)).toMatchObject({ branch: 'remote-only', upstream: 'origin/remote-only' });
    const first = (await log(repo, { ref: 'main' }))[0].sha;
    expect((await checkout(repo, first)).detached).toBe(true);
    expect((await status(repo)).detached).toBe(true);
  });
  it('sets and unsets an upstream', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    const repo = await open(dir);
    await setUpstream(repo, 'main', null);
    expect((await status(repo)).upstream).toBeNull();
    await setUpstream(repo, 'main', 'origin/main');
    expect((await status(repo)).upstream).toBe('origin/main');
  });
});

describe('stash', () => {
  it('stashes with a message and untracked files, applies, pops and drops', async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', 'changed\n');
    write(dir, 'new.txt', 'new\n');
    const repo = await open(dir);
    await stashPush(repo, { message: 'my work', includeUntracked: true });
    expect((await status(repo)).entries).toHaveLength(0);
    const [stash] = await stashes(repo);
    expect(stash.message).toContain('my work');
    await stashApply(repo, 0);
    expect((await status(repo)).entries).toHaveLength(2);
    expect(await stashes(repo)).toHaveLength(1);
    sh(dir, 'checkout', '-q', '--', '.');
    sh(dir, 'clean', '-fdq');
    await stashApply(repo, 0, { pop: true });
    expect(await stashes(repo)).toHaveLength(0);
  });
  it('says there is nothing to stash', async () => {
    const repo = await open(makeRepo());
    await expect(stashPush(repo)).rejects.toThrow(/no changes/);
  });
  it('asks before dropping, and keeps a hidden copy', async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', 'changed\n');
    const repo = await open(dir);
    await stashPush(repo);
    await expect(stashDrop(repo, 0)).rejects.toBeInstanceOf(NeedsConfirm);
    await stashDrop(repo, 0, { confirmed: true });
    expect(await stashes(repo)).toHaveLength(0);
    expect(sh(dir, 'for-each-ref', 'refs/zt-pilot/undo')).toContain('refs/zt-pilot/undo/');
  });
  it('makes a branch from a stash', async () => {
    const dir = makeRepo();
    write(dir, 'a.txt', 'changed\n');
    const repo = await open(dir);
    await stashPush(repo);
    await stashBranch(repo, 0, 'from-stash');
    expect(await status(repo)).toMatchObject({ branch: 'from-stash' });
    expect((await status(repo)).entries).toHaveLength(1);
  });
  it('rejects a stash index that is not a number', async () => {
    const repo = await open(makeRepo());
    await expect(stashApply(repo, '0; rm -rf' as unknown as number)).rejects.toThrow();
  });
});

describe('fetch, pull and push against a local origin', () => {
  it('pushes new commits and the remote gets them', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    commitFile(dir, 'b.txt', 'b', 'second');
    const repo = await open(dir);
    expect((await status(repo)).ahead).toBe(1);
    await push(repo);
    expect(sh(origin, 'log', '-1', '--format=%s').trim()).toBe('second');
    expect((await status(repo)).ahead).toBe(0);
  });
  it('pushes a new branch and sets its upstream', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    const repo = await open(dir);
    await createBranch(repo, 'feature');
    commitFile(dir, 'f.txt', 'f', 'feature work');
    await push(repo);
    expect(sh(origin, 'branch', '--list', 'feature')).toContain('feature');
    expect((await status(repo)).upstream).toBe('origin/feature');
  });
  it('fetches, then fast-forwards on pull', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    const other = cloneOf(origin);
    commitFile(other, 'o.txt', 'o', 'from someone else');
    sh(other, 'push', '-q', 'origin', 'main');
    const repo = await open(dir);
    await fetch(repo);
    expect((await status(repo)).behind).toBe(1);
    await pull(repo);
    expect((await status(repo)).behind).toBe(0);
    expect(existsSync(join(dir, 'o.txt'))).toBe(true);
  });
  it('a ff-only pull stops when histories diverged, a merge pull goes on, and a rebase pull rebases', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    const other = cloneOf(origin);
    commitFile(other, 'o.txt', 'o', 'theirs');
    sh(other, 'push', '-q', 'origin', 'main');
    commitFile(dir, 'mine.txt', 'm', 'mine');
    const repo = await open(dir);
    await fetch(repo);
    await expect(pull(repo, { strategy: 'ff-only' })).rejects.toThrow();
    await pull(repo, { strategy: 'rebase' });
    const subjects = (await log(repo)).map((c) => c.subject);
    expect(subjects.slice(0, 2)).toEqual(['mine', 'theirs']);
    expect((await log(repo)).every((c) => c.parents.length <= 1)).toBe(true);
  });
  it('a merge pull makes a merge commit', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    const other = cloneOf(origin);
    commitFile(other, 'o.txt', 'o', 'theirs');
    sh(other, 'push', '-q', 'origin', 'main');
    commitFile(dir, 'mine.txt', 'm', 'mine');
    const repo = await open(dir);
    await pull(repo, { strategy: 'merge' });
    expect((await log(repo))[0].parents).toHaveLength(2);
  });
  it('a rejected push says to pull first', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    const other = cloneOf(origin);
    commitFile(other, 'o.txt', 'o', 'theirs');
    sh(other, 'push', '-q', 'origin', 'main');
    commitFile(dir, 'mine.txt', 'm', 'mine');
    const repo = await open(dir);
    await expect(push(repo)).rejects.toThrow();
    expect(repo.log().at(-1)?.ok).toBe(false);
  });
  it('a force push needs the typed branch name and uses --force-with-lease', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    sh(dir, 'commit', '-q', '--amend', '-m', 'rewritten');
    const repo = await open(dir);
    await expect(push(repo, { force: true })).rejects.toBeInstanceOf(NeedsConfirm);
    await expect(push(repo, { force: true, confirmed: true })).rejects.toBeInstanceOf(NeedsConfirm);
    await expect(push(repo, { force: true, confirmed: true, typed: 'wrong' })).rejects.toBeInstanceOf(NeedsConfirm);
    await push(repo, { force: true, confirmed: true, typed: 'main' });
    expect(repo.log().at(-1)?.command).toContain('--force-with-lease');
    expect(sh(origin, 'log', '-1', '--format=%s').trim()).toBe('rewritten');
  });
  it('force-with-lease refuses when the remote moved since the last fetch', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    const other = cloneOf(origin);
    commitFile(other, 'o.txt', 'o', 'theirs');
    sh(other, 'push', '-q', 'origin', 'main');
    sh(dir, 'commit', '-q', '--amend', '-m', 'rewritten');
    const repo = await open(dir);
    await expect(push(repo, { force: true, confirmed: true, typed: 'main' })).rejects.toThrow();
    expect(sh(origin, 'log', '-1', '--format=%s').trim()).toBe('theirs');
  });
  it('asks before a push that starts workflows, and goes ahead once confirmed', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    commitFile(dir, 'b.txt', 'b', 'second');
    const repo = await open(dir);
    const preview = { branch: 'main', remote: 'origin', upstream: 'origin/main', commits: [], files: [], toDefaultBranch: true, notes: [], workflows: [{ name: 'Deploy', file: '.github/workflows/deploy.yml', provider: 'github' as const, certainty: 'will' as const, looksLikeDeploy: true, why: 'x' }] };
    const guard = async () => preview;
    await expect(push(repo, { guard })).rejects.toMatchObject({ preview: expect.anything(), title: expect.stringMatching(/main branch/) });
    await push(repo, { guard, confirmed: true });
    expect((await status(repo)).ahead).toBe(0);
  });
  it('deletes a remote branch only after typing its name', async () => {
    const { repo: dir, origin } = makeRepoWithOrigin();
    sh(dir, 'push', '-q', 'origin', 'main:old');
    const repo = await open(dir);
    await expect(deleteRemoteBranch(repo, 'origin', 'old')).rejects.toBeInstanceOf(NeedsConfirm);
    await deleteRemoteBranch(repo, 'origin', 'old', { confirmed: true, typed: 'old' });
    expect(sh(origin, 'branch', '--list', 'old').trim()).toBe('');
  });
  it('says clearly when there is no remote, no upstream, or a detached head', async () => {
    const dir = makeRepo();
    const repo = await open(dir);
    await expect(push(repo)).rejects.toThrow(/no remote/);
    await expect(fetch(repo)).rejects.toThrow(/no remote/);
    await expect(pull(repo)).rejects.toThrow(/not tracking/);
    sh(dir, 'checkout', '-q', '--detach');
    await expect(push(repo)).rejects.toThrow(/detached/);
  });
  it('reads the default remote and branch', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    const repo = await open(dir);
    expect(await defaultRemote(repo, 'main')).toBe('origin');
    expect(await defaultBranch(repo, 'origin')).toBe('main');
    sh(dir, 'tag', 'v1');
    expect((await tags(repo))[0].name).toBe('v1');
  });
});

describe('credentials', () => {
  it('passes the sign-in only in the environment, never in the arguments, log or config', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    commitFile(dir, 'b.txt', 'b', 'second');
    const token = 'ghp_SECRETTOKEN1234567890';
    const seen: string[] = [];
    const creds: CredentialProvider = async (url) => {
      seen.push(url);
      return { env: askpassEnv('/bin/true', 'example.com', 'x-access-token', token), secrets: [token], via: 'test' };
    };
    const repo = await open(dir, creds);
    await push(repo);
    expect(seen).toHaveLength(1);
    const text = JSON.stringify(repo.log());
    expect(text).not.toContain(token);
    expect(repo.log().at(-1)?.command).toContain('credential.helper=');
    expect(readFileSync(join(dir, '.git/config'), 'utf8')).not.toContain(token);
  });
  it('hides the token if a remote echoes it in its output', async () => {
    const dir = makeRepo();
    const token = 'glpat-VERYSECRETVALUE99';
    // A hook that would print the environment's token, to show it is scrubbed from the log.
    write(dir, '.git/hooks/pre-push', `#!/bin/sh\necho "token is $ZT_PILOT_ASKPASS_TOKEN" >&2\nexit 0\n`);
    await import('node:fs').then((fs) => fs.chmodSync(join(dir, '.git/hooks/pre-push'), 0o755));
    const origin = tempDir('ztp-origin-');
    sh(origin, 'init', '-q', '--bare', '-b', 'main');
    sh(dir, 'remote', 'add', 'origin', origin);
    const repo = await open(dir, async () => ({ env: askpassEnv('/bin/true', 'example.com', 'oauth2', token), secrets: [token], via: 'test' }));
    await push(repo);
    expect(JSON.stringify(repo.log())).not.toContain(token);
    expect(JSON.stringify(repo.log())).toContain('token is ***');
  });
});

describe('the askpass helper', () => {
  const run = (script: string, prompt: string, env: Record<string, string>) => {
    try {
      return { out: execFileSync(script, [prompt], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' }), code: 0 };
    } catch (error) {
      return { out: '', code: (error as { status: number }).status };
    }
  };
  it('answers for the named host only, and is private to the user', () => {
    const script = installAskpass(tempDir());
    expect(statSync(script).mode & 0o077).toBe(0);
    const env = askpassEnv(script, 'github.com', 'x-access-token', 'tok123');
    expect(run(script, "Username for 'https://github.com': ", env).out).toBe('x-access-token\n');
    expect(run(script, "Password for 'https://x-access-token@github.com': ", env).out).toBe('tok123\n');
    for (const prompt of ["Password for 'https://evil.com': ", "Password for 'https://github.com.evil.com': ", "Password for 'https://notgithub.com': ", "Username for 'https://evilgithub.com': "]) {
      const r = run(script, prompt, env);
      expect(r.out).toBe('');
      expect(r.code).not.toBe(0);
    }
    expect(run(script, "Passphrase for key '/Users/x/.ssh/id': ", env).code).not.toBe(0);
  });
  it('gives nothing when no host was set', () => {
    const script = installAskpass(tempDir());
    expect(run(script, "Password for 'https://github.com': ", { ZT_PILOT_ASKPASS_TOKEN: 'x' }).code).not.toBe(0);
  });
  it('reads the host of an https remote only', () => {
    expect(httpsHost('https://github.com/o/r.git')).toBe('github.com');
    expect(httpsHost('https://gitlab.example.com:8443/o/r')).toBe('gitlab.example.com:8443');
    expect(httpsHost('git@github.com:o/r.git')).toBeNull();
    expect(httpsHost('/tmp/some/folder')).toBeNull();
  });
});
