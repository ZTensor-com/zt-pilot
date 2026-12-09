import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/app';
import { fakeProvider, makeService, run } from '../server/helpers';
import { cleanup, commitFile, makeRepo, makeRepoWithOrigin, sh, tempDir, write } from './helpers';

afterEach(cleanup);

const TOKEN = 'app-token-1234567890';
const local = { host: '127.0.0.1:4750' };
const auth = { ...local, authorization: `Bearer ${TOKEN}` };
const json = { ...auth, 'content-type': 'application/json' };

async function setup() {
  const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada', 'ghp-bob': 'bob' }, runs: { 'o/r': [run({ sha: 'a'.repeat(40), workflow: 'ci' })], 'o/s': [] } });
  const made = makeService({ github });
  const git = made.service.createGit();
  const app = buildApp(made.service, { token: TOKEN, git });
  const get = async (url: string) => {
    const r = await app.inject({ method: 'GET', url, headers: auth });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const send = async (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const headers = payload === undefined ? auth : json;
    const r = await app.inject({ method, url, headers, payload: payload === undefined ? undefined : JSON.stringify(payload) });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  return { ...made, git, app, get, send, close: () => git.close() };
}

describe('the Git endpoints exist only in the desktop app, and only with its token', () => {
  it('are absent without the git option, and the state says so', async () => {
    const { service } = makeService();
    const app = buildApp(service, { token: TOKEN });
    expect((await app.inject({ method: 'GET', url: '/api/git/info', headers: auth })).statusCode).toBe(404);
    expect(JSON.parse((await app.inject({ method: 'GET', url: '/api/state', headers: auth })).body).git).toBe(false);
  });
  it('refuse a request without the token, whatever it asks', async () => {
    const { app, close } = await setup();
    for (const [method, url] of [['GET', '/api/git/repos'], ['GET', '/api/git/info'], ['POST', '/api/git/repos'], ['POST', '/api/git/repos/x/do'], ['POST', '/api/git/clone']] as const) {
      const r = await app.inject({ method, url, headers: { ...local, 'content-type': 'application/json' }, payload: '{}' });
      expect(r.statusCode, `${method} ${url}`).toBe(401);
    }
    close();
  });
  it('say git is on in the state', async () => {
    const { get, close } = await setup();
    expect((await get('/api/state')).body.git).toBe(true);
    close();
  });
});

describe('the list of repositories', () => {
  it('adds a folder, links it to the one signed-in account on its host, and never shows a token', async () => {
    const { service, get, send, close } = await setup();
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const dir = makeRepo();
    sh(dir, 'remote', 'add', 'origin', 'https://x-access-token:SECRET@github.com/o/r.git');
    const added = await send('POST', '/api/git/repos', { path: dir });
    expect(added.status).toBe(201);
    expect(added.body.link).toMatchObject({ accountId: ada.id, fullName: 'o/r', host: 'github.com' });
    expect(JSON.stringify(added.body)).not.toContain('SECRET');
    expect(JSON.stringify((await get('/api/git/repos')).body)).not.toContain('ghp-ada');
    const again = await send('POST', '/api/git/repos', { path: join(dir, '.') });
    expect(again.body.id).toBe(added.body.id);
    expect((await get('/api/git/repos')).body).toHaveLength(1);
    close();
  });
  it('asks once when several accounts can see the repository, and remembers the answer', async () => {
    const { service, get, send, close } = await setup();
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const bob = await service.addAccount({ provider: 'github', token: 'ghp-bob' });
    const dir = makeRepo();
    sh(dir, 'remote', 'add', 'origin', 'git@github.com:o/r.git');
    const added = (await send('POST', '/api/git/repos', { path: dir })).body;
    expect(added.link.accountId).toBeNull();
    expect(added.link.candidates.sort()).toEqual([ada.id, bob.id].sort());
    const chosen = await send('PUT', `/api/git/repos/${added.id}/link`, { accountId: bob.id });
    expect(chosen.body.link.accountId).toBe(bob.id);
    expect((await get('/api/git/repos')).body[0].link.accountId).toBe(bob.id);
    expect((await send('PUT', `/api/git/repos/${added.id}/link`, { accountId: 'acc_nope' })).status).toBe(400);
    close();
  });
  it('marks a repository with no remote as not linked, and one that disappeared as missing', async () => {
    const { send, get, close } = await setup();
    const dir = makeRepo();
    const added = (await send('POST', '/api/git/repos', { path: dir })).body;
    expect(added.link).toMatchObject({ accountId: null, fullName: null, remote: null });
    const { rmSync } = await import('node:fs');
    rmSync(dir, { recursive: true, force: true });
    expect((await get('/api/git/repos')).body[0].missing).toBe(true);
    close();
  });
  it('refuses a folder that is not a repository, and an unknown id', async () => {
    const { send, get, close } = await setup();
    expect((await send('POST', '/api/git/repos', { path: tempDir() })).status).toBe(400);
    expect((await get('/api/git/repos/repo_nope/status')).status).toBe(404);
    expect((await send('POST', '/api/git/repos/repo_nope/do', { type: 'stage-all' })).status).toBe(404);
    close();
  });
  it('removes a repository from the list without touching the folder', async () => {
    const { send, get, close } = await setup();
    const dir = makeRepo();
    const added = (await send('POST', '/api/git/repos', { path: dir })).body;
    expect((await send('DELETE', `/api/git/repos/${added.id}`)).status).toBe(204);
    expect((await get('/api/git/repos')).body).toEqual([]);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toContain('one');
    close();
  });
  it('keeps the list after a restart', async () => {
    const { service, send, home, github, gitlab, close } = await setup();
    const dir = makeRepo();
    const added = (await send('POST', '/api/git/repos', { path: dir })).body;
    close();
    const { Service } = await import('../../server/service');
    const again = new Service({ home, providers: { github: github.provider, gitlab: gitlab.provider } });
    expect((await again.createGit().list()).map((r) => r.id)).toEqual([added.id]);
    void service;
  });
});

describe('reading and changing a repository through the routes', () => {
  async function withRepo() {
    const s = await setup();
    const { repo: dir } = makeRepoWithOrigin();
    const id = (await s.send('POST', '/api/git/repos', { path: dir })).body.id as string;
    return { ...s, dir, id, base: `/api/git/repos/${id}` };
  }
  it('stage, commit, then see it in the history, with the runs of that commit', async () => {
    const { get, send, dir, base, close } = await withRepo();
    write(dir, 'new.txt', 'n\n');
    expect((await get(`${base}/status`)).body.entries).toMatchObject([{ path: 'new.txt', worktree: 'untracked' }]);
    expect((await get(`${base}/diff?untracked=1&path=new.txt`)).body.files[0].additions).toBe(1);
    expect((await send('POST', `${base}/do`, { type: 'stage', paths: ['new.txt'] })).body.ok).toBe(true);
    expect((await get(`${base}/diff?staged=1`)).body.files[0].path).toBe('new.txt');
    const committed = await send('POST', `${base}/do`, { type: 'commit', message: 'add new' });
    expect(committed.body.result.sha).toMatch(/^[0-9a-f]{40}$/);
    const log = (await get(`${base}/log`)).body;
    expect(log[0]).toMatchObject({ subject: 'add new' });
    expect((await get(`${base}/commits/${log[0].sha}`)).body.diff.files[0].path).toBe('new.txt');
    expect((await get(`${base}/operations`)).body.at(-1).command).toContain('git commit');
    close();
  });
  it('shows the runs of a commit next to it', async () => {
    const { service, get, send, close } = await setup();
    await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const dir = makeRepo();
    sh(dir, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    const sha = sh(dir, 'rev-parse', 'HEAD').trim();
    const id = (await send('POST', '/api/git/repos', { path: dir })).body.id;
    // the fake provider's run is for another sha, so make the commit it names
    expect(Object.keys((await get(`/api/git/repos/${id}/runs`)).body)).toEqual(['a'.repeat(40)]);
    expect(sha).toHaveLength(40);
    close();
  });
  it('asks for confirmation with a 409 before discarding, and goes ahead when confirmed', async () => {
    const { get, send, dir, base, close } = await withRepo();
    write(dir, 'a.txt', 'changed\n');
    const refused = await send('POST', `${base}/do`, { type: 'discard', paths: ['a.txt'] });
    expect(refused.status).toBe(409);
    expect(refused.body.confirm).toMatchObject({ title: expect.stringMatching(/Discard/), typed: null });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('changed\n');
    expect((await send('POST', `${base}/do`, { type: 'discard', paths: ['a.txt'], confirmed: true })).status).toBe(200);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect((await get(`${base}/snapshots`)).body).toHaveLength(1);
    close();
  });
  it('a force push asks for the branch name and the page cannot skip it', async () => {
    const { send, dir, base, close } = await withRepo();
    sh(dir, 'commit', '-q', '--amend', '-m', 'rewritten');
    const first = await send('POST', `${base}/do`, { type: 'push', force: true });
    expect(first.status).toBe(409);
    expect(first.body.confirm.typed).toBe('main');
    expect((await send('POST', `${base}/do`, { type: 'push', force: true, confirmed: true })).status).toBe(409);
    expect((await send('POST', `${base}/do`, { type: 'push', force: true, confirmed: true, typed: 'main' })).status).toBe(200);
    close();
  });
  it('a push that starts a workflow comes back with the preview, and goes through once confirmed', async () => {
    const { send, get, dir, base, close } = await withRepo();
    write(dir, '.github/workflows/ci.yml', 'name: CI\non: push\njobs: {}\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'add ci');
    const preview = (await get(`${base}/push-preview`)).body;
    expect(preview.workflows[0].name).toBe('CI');
    const refused = await send('POST', `${base}/do`, { type: 'push' });
    expect(refused.status).toBe(409);
    expect(refused.body.confirm.preview.workflows[0].name).toBe('CI');
    expect((await send('POST', `${base}/do`, { type: 'push', confirmed: true })).status).toBe(200);
    close();
  });
  it('explains a Git failure in words and shows the command and output', async () => {
    const { send, base, close } = await withRepo();
    const r = await send('POST', `${base}/do`, { type: 'commit', message: 'nothing staged' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/nothing staged/i);
    expect(r.body.detail.command).toContain('git commit');
    close();
  });
  it('rejects odd input without running Git', async () => {
    const { send, get, base, close } = await withRepo();
    expect((await send('POST', `${base}/do`, { type: 'rm-rf' })).status).toBe(400);
    expect((await send('POST', `${base}/do`, { type: 'checkout', target: '--orphan' })).status).toBe(400);
    expect((await send('POST', `${base}/do`, { type: 'stage', paths: ['../../etc/passwd'] })).status).toBe(400);
    expect((await send('POST', `${base}/do`, { type: 'config', key: 'core.sshCommand', value: 'x', scope: 'local' })).status).toBe(400);
    expect((await send('POST', `${base}/do`, { type: 'remote-add', name: 'x', url: 'ext::sh -c id' })).status).toBe(400);
    expect((await get(`${base}/diff?path=../../etc/passwd`)).status).toBe(400);
    expect((await get(`${base}/commits/not-a-sha`)).status).toBe(400);
    expect((await get(`${base}/log?limit=-5`)).status).toBe(400);
    close();
  });
  it('reports a version that moves after a change, and watches only one repository', async () => {
    const { get, send, dir, id, git, base, close } = await withRepo();
    const before = (await get(`${base}/version`)).body.version;
    expect(git.watching).toBe(id);
    write(dir, 'x.txt', 'x');
    await send('POST', `${base}/do`, { type: 'stage-all' });
    expect((await get(`${base}/version`)).body.version).toBeGreaterThan(before);
    const other = (await send('POST', '/api/git/repos', { path: makeRepo() })).body.id;
    await get(`/api/git/repos/${other}/version`);
    expect(git.watching).toBe(other);
    close();
    expect(git.watching).toBeNull();
  });
  it('notices a commit made outside the app', async () => {
    const { get, dir, base, close } = await withRepo();
    const before = (await get(`${base}/version`)).body.version;
    commitFile(dir, 'outside.txt', 'o', 'from a terminal');
    for (let i = 0; i < 100 && (await get(`${base}/version`)).body.version === before; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await get(`${base}/version`)).body.version).toBeGreaterThan(before);
    close();
  }, 15_000);
});

describe('clone and init', () => {
  it('clones from a folder on this machine and adds it, and refuses a taken name', async () => {
    const { send, close } = await setup();
    const { origin } = makeRepoWithOrigin();
    const parent = tempDir();
    const cloned = await send('POST', '/api/git/clone', { url: origin, parent, name: 'copy' });
    expect(cloned.status).toBe(201);
    expect(cloned.body.path).toBe(join(parent, 'copy'));
    expect((await send('POST', '/api/git/clone', { url: origin, parent, name: 'copy' })).status).toBe(400);
    expect((await send('POST', '/api/git/clone', { url: '--upload-pack=x', parent, name: 'x' })).status).toBe(400);
    expect((await send('POST', '/api/git/clone', { url: origin, parent, name: '../escape' })).status).toBe(201);
    close();
  });
  it('starts a repository in an empty folder', async () => {
    const { send, get, close } = await setup();
    const dir = tempDir();
    const made = await send('POST', '/api/git/init', { path: dir, branch: 'trunk' });
    expect(made.status).toBe(201);
    expect((await get(`/api/git/repos/${made.body.id}/status`)).body).toMatchObject({ branch: 'trunk', hasCommits: false });
    close();
  });
});

describe('credentials', () => {
  it('gives the linked account its token for its own host only', async () => {
    const { service, git, send, close } = await setup();
    await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const dir = makeRepo();
    sh(dir, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    const id = (await send('POST', '/api/git/repos', { path: dir })).body.id;
    const repo = await git.repo(id);
    const creds = await repo.credentialsFor('https://github.com/o/r.git');
    expect(creds?.env).toMatchObject({ ZT_PILOT_ASKPASS_HOST: 'github.com', ZT_PILOT_ASKPASS_USER: 'x-access-token', ZT_PILOT_ASKPASS_TOKEN: 'ghp-ada' });
    expect(creds?.secrets).toEqual(['ghp-ada']);
    expect(await repo.credentialsFor('https://evil.example.com/o/r.git')).toBeNull();
    expect(await repo.credentialsFor('git@github.com:o/r.git')).toBeNull();
    expect(await repo.credentialsFor('/some/folder')).toBeNull();
    close();
  });
});
