import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/app';
import { makeService } from './helpers';

const apps: ReturnType<typeof buildApp>[] = [];
function setup() {
  const made = makeService();
  const app = buildApp(made.service, { staticDir: '/nonexistent' });
  apps.push(app);
  return { ...made, app };
}
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const local = { host: '127.0.0.1:4750' };
const post = (app: ReturnType<typeof buildApp>, url: string, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: JSON.stringify(payload), headers: { 'content-type': 'application/json', ...local, ...headers } });

describe('who may ask', () => {
  it('answers pages on this machine', async () => {
    const { app } = setup();
    expect((await app.inject({ method: 'GET', url: '/api/state', headers: local })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/state', headers: { host: 'localhost:5173' } })).statusCode).toBe(200);
  });

  it('refuses another host name, which is how a rebinding page asks', async () => {
    const { app } = setup();
    expect((await app.inject({ method: 'GET', url: '/api/state', headers: { host: 'evil.example:4750' } })).statusCode).toBe(403);
  });

  it('refuses a change from another site', async () => {
    const { app } = setup();
    const response = await post(app, '/api/accounts', { provider: 'github', token: 'ghp-ada' }, { origin: 'https://evil.example' });
    expect(response.statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/state', headers: local })).json().accounts).toEqual([]);
  });

  it('refuses a change that is not sent as JSON', async () => {
    const { app } = setup();
    const response = await app.inject({ method: 'POST', url: '/api/accounts', payload: 'token=x', headers: { ...local, 'content-type': 'application/x-www-form-urlencoded' } });
    expect(response.statusCode).toBe(415);
  });
});

describe('the api', () => {
  it('signs in, lists repositories, watches one and shows its runs', async () => {
    const { app } = setup();
    const added = await post(app, '/api/accounts', { provider: 'github', token: 'ghp-ada' });
    expect(added.statusCode).toBe(201);
    expect(added.body).not.toContain('ghp-ada');
    const id = added.json().id;

    const repos = await app.inject({ method: 'GET', url: `/api/accounts/${id}/repos`, headers: local });
    expect(repos.json().map((r: any) => r.id)).toEqual(['o/r', 'o/s']);

    const watch = await app.inject({ method: 'PUT', url: '/api/watched', payload: JSON.stringify({ accountId: id, repoIds: ['o/r'], watched: true }), headers: { 'content-type': 'application/json', ...local } });
    expect(watch.statusCode).toBe(204);

    const activity = (await app.inject({ method: 'GET', url: '/api/activity', headers: local })).json();
    expect(activity.runs).toHaveLength(1);
    expect(activity.watched).toBe(1);
  });

  it('says what is wrong with a rejected token', async () => {
    const { app } = setup();
    const response = await post(app, '/api/accounts', { provider: 'github', token: 'bad' });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain('did not accept');
  });

  it('refuses a request in the wrong shape', async () => {
    const { app } = setup();
    expect((await post(app, '/api/accounts', { provider: 'bitbucket', token: 'x' })).statusCode).toBe(400);
    expect((await post(app, '/api/accounts', { token: 'x' })).statusCode).toBe(400);
  });

  it('removes an account', async () => {
    const { app } = setup();
    const id = (await post(app, '/api/accounts', { provider: 'github', token: 'ghp-ada' })).json().id;
    expect((await app.inject({ method: 'DELETE', url: `/api/accounts/${id}`, headers: local })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/accounts/${id}`, headers: local })).statusCode).toBe(404);
  });

  it('reads one run by query, so a repository name with a slash is no trouble', async () => {
    const { app } = setup();
    const id = (await post(app, '/api/accounts', { provider: 'github', token: 'ghp-ada' })).json().id;
    const response = await app.inject({ method: 'GET', url: `/api/run?account=${id}&repo=${encodeURIComponent('o/r')}&run=77`, headers: local });
    expect(response.json()).toMatchObject({ id: '77', repoId: 'o/r', jobs: [] });
  });

  it('lists the branches of a watched repository, the default one alone unless all are asked for', async () => {
    const { app, github } = setup();
    github.calls.listBranches = 0;
    const id = (await post(app, '/api/accounts', { provider: 'github', token: 'ghp-ada' })).json().id;
    await app.inject({ method: 'PUT', url: '/api/watched', payload: JSON.stringify({ accountId: id, repoIds: ['o/r'], watched: true }), headers: { 'content-type': 'application/json', ...local } });
    const url = (more = '') => `/api/branches?account=${id}&repo=${encodeURIComponent('o/r')}${more}`;
    const one = await app.inject({ method: 'GET', url: url(), headers: local });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ repoId: 'o/r', complete: false });
    expect(github.calls.listBranches).toBe(0);
    const every = await app.inject({ method: 'GET', url: url('&all=1&refresh=1'), headers: local });
    expect(every.json()).toMatchObject({ complete: true });
    expect(github.calls.listBranches).toBe(1);
  });

  it('refuses a branches request without an account and repository, and one for a repository that is not watched', async () => {
    const { app } = setup();
    const id = (await post(app, '/api/accounts', { provider: 'github', token: 'ghp-ada' })).json().id;
    expect((await app.inject({ method: 'GET', url: '/api/branches?repo=o%2Fr', headers: local })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/branches?account=${id}`, headers: local })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/branches?account=${id}&repo=o%2Fr`, headers: local })).statusCode).toBe(404);
  });

  it('keeps unknown api paths as errors rather than pages', async () => {
    const { app } = setup();
    expect((await app.inject({ method: 'GET', url: '/api/nothing', headers: local })).statusCode).toBe(404);
  });
});

describe('with an app token', () => {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-pilot-static-'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>x</title>');
  const secured = () => {
    const made = makeService();
    const app = buildApp(made.service, { staticDir, token: 'secret-token' });
    apps.push(app);
    return { ...made, app };
  };
  const bearer = (token: string) => ({ ...local, authorization: `Bearer ${token}` });

  it('refuses an api request with no token', async () => {
    const { app } = secured();
    const response = await app.inject({ method: 'GET', url: '/api/state', headers: local });
    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain('secret-token');
  });

  it('refuses a wrong token', async () => {
    const { app } = secured();
    expect((await app.inject({ method: 'GET', url: '/api/state', headers: bearer('nope') })).statusCode).toBe(401);
  });

  it('answers with the right token', async () => {
    const { app } = secured();
    const response = await app.inject({ method: 'GET', url: '/api/state', headers: bearer('secret-token') });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveProperty('accounts');
  });

  it('refuses an unknown api path without the token, rather than a 404', async () => {
    const { app } = secured();
    expect((await app.inject({ method: 'GET', url: '/api/nothing', headers: local })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/nothing?x=1', headers: local })).statusCode).toBe(401);
  });

  it('refuses a change without the token, and changes nothing', async () => {
    const { app } = secured();
    const refused = await post(app, '/api/accounts', { provider: 'github', token: 'ghp-ada' });
    expect(refused.statusCode).toBe(401);
    const state = await app.inject({ method: 'GET', url: '/api/state', headers: bearer('secret-token') });
    expect(state.json().accounts).toEqual([]);
  });

  it('still serves the page without a token', async () => {
    const { app } = secured();
    expect((await app.inject({ method: 'GET', url: '/', headers: local })).statusCode).toBe(200);
  });
});
