import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/app';
import type { DevicePoll, GithubDeviceApi } from '../../server/oauth';
import { makeService } from './helpers';

function fakeDevice(script: DevicePoll[] = []) {
  const calls = { start: 0, poll: 0, scope: '' };
  const api: GithubDeviceApi = {
    async start(_clientId, scope) {
      calls.start++;
      calls.scope = scope;
      return { deviceCode: 'dev-secret-code', userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5 };
    },
    async poll() {
      calls.poll++;
      return script.shift() ?? { status: 'pending' };
    },
  };
  return { api, calls };
}

function setup(script: DevicePoll[] = [], githubClientId: string | null = 'Iv1.testclient') {
  const clock = { t: Date.parse('2026-12-08T12:00:00Z') };
  const device = fakeDevice(script);
  const made = makeService({ now: () => clock.t, oauth: device.api, githubClientId: githubClientId ?? undefined });
  return { ...made, clock, device };
}

describe('signing in with GitHub', () => {
  it('needs a client id first, and says how to get one', async () => {
    const { service } = setup([], null);
    expect((await service.state()).oauth.github.configured).toBe(false);
    await expect(service.startGithubSignIn()).rejects.toThrow(/client ID/);
  });

  it('hands the page a code to show but never the device code', async () => {
    const { service, device } = setup();
    const flow = await service.startGithubSignIn();
    expect(flow.userCode).toBe('WDJB-MJHT');
    expect(flow.verificationUri).toBe('https://github.com/login/device');
    expect(JSON.stringify(flow)).not.toContain('dev-secret-code');
    expect(device.calls.scope).toBe('repo');
  });

  it('waits while the person has not approved, and asks GitHub no faster than it allows', async () => {
    const { service, clock, device } = setup();
    const { id } = await service.startGithubSignIn();
    expect((await service.checkGithubSignIn(id)).status).toBe('pending');
    expect(device.calls.poll).toBe(0); // the first ask waits for the first interval
    clock.t += 5_000;
    expect((await service.checkGithubSignIn(id)).status).toBe('pending');
    expect(device.calls.poll).toBe(1);
    clock.t += 1_000;
    await service.checkGithubSignIn(id);
    expect(device.calls.poll).toBe(1);
  });

  it('adds the account when approved, keeps the token on the server, and ends the flow', async () => {
    const { service, clock } = setup([{ status: 'granted', token: 'ghp-ada' }]);
    const { id } = await service.startGithubSignIn();
    clock.t += 5_000;
    const done = await service.checkGithubSignIn(id);
    expect(done.status).toBe('done');
    expect(done.status === 'done' && done.account.login).toBe('ada');
    expect(JSON.stringify(done)).not.toContain('ghp-ada');
    expect((await service.state()).accounts.map((a) => a.login)).toEqual(['ada']);
    await expect(service.checkGithubSignIn(id)).rejects.toThrow(/no longer/);
  });

  it('slows down when GitHub says so', async () => {
    const { service, clock, device } = setup([{ status: 'pending', interval: 10 }]);
    const { id } = await service.startGithubSignIn();
    clock.t += 5_000;
    await service.checkGithubSignIn(id);
    clock.t += 5_000;
    await service.checkGithubSignIn(id);
    expect(device.calls.poll).toBe(1);
    clock.t += 5_000;
    await service.checkGithubSignIn(id);
    expect(device.calls.poll).toBe(2);
  });

  it.each([['denied'], ['expired']] as const)('ends the flow when it is %s', async (status) => {
    const { service, clock } = setup([{ status }]);
    const { id } = await service.startGithubSignIn();
    clock.t += 5_000;
    expect((await service.checkGithubSignIn(id)).status).toBe(status);
    await expect(service.checkGithubSignIn(id)).rejects.toThrow(/no longer/);
  });

  it('gives up when the code has run out, without asking GitHub', async () => {
    const { service, clock, device } = setup();
    const { id } = await service.startGithubSignIn();
    clock.t += 901_000;
    expect((await service.checkGithubSignIn(id)).status).toBe('expired');
    expect(device.calls.poll).toBe(0);
  });

  it('reports a token GitHub granted but that cannot be used', async () => {
    const { service, clock } = setup([{ status: 'granted', token: 'unknown-token' }]);
    const { id } = await service.startGithubSignIn();
    clock.t += 5_000;
    const result = await service.checkGithubSignIn(id);
    expect(result.status).toBe('error');
  });

  it('saves a client id typed in the page, and refuses one that is not an id', async () => {
    const { service } = setup([], null);
    await expect(service.setGithubClientId('has spaces')).rejects.toThrow(/client ID/);
    await service.setGithubClientId('Ov23liAbCdEf123456');
    expect((await service.state()).oauth.github).toEqual({ configured: true, source: 'saved' });
    await service.setGithubClientId('');
    expect((await service.state()).oauth.github.configured).toBe(false);
  });

  it('uses the client id the app was built with until one is saved, and lets a saved one win', async () => {
    const { service } = makeService({ oauth: fakeDevice().api, defaultGithubClientId: 'Ov23liBuiltInId123' });
    expect((await service.state()).oauth.github).toEqual({ configured: true, source: 'built-in' });
    await service.setGithubClientId('Ov23liAbCdEf123456');
    expect((await service.state()).oauth.github).toEqual({ configured: true, source: 'saved' });
    await service.setGithubClientId('');
    expect((await service.state()).oauth.github).toEqual({ configured: true, source: 'built-in' });
  });

  it('does not let the page override a client id set when the server started', async () => {
    const { service } = setup();
    expect((await service.state()).oauth.github).toEqual({ configured: true, source: 'env' });
    await expect(service.setGithubClientId('Ov23liAbCdEf123456')).rejects.toThrow(/started with/);
  });
});

const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});
const local = { host: '127.0.0.1:4750', 'content-type': 'application/json' };

describe('sign-in routes', () => {
  it('starts a flow, answers while it waits, and saves a client id', async () => {
    const { service } = setup([], null);
    const app = buildApp(service, { staticDir: '/nonexistent' });
    apps.push(app);
    const saved = await app.inject({ method: 'PUT', url: '/api/settings/github-client-id', payload: JSON.stringify({ clientId: 'Iv1.testclient' }), headers: local });
    expect(saved.statusCode).toBe(204);
    const started = await app.inject({ method: 'POST', url: '/api/auth/github/start', payload: '{}', headers: local });
    expect(started.statusCode).toBe(201);
    expect(started.body).not.toContain('dev-secret-code');
    const waiting = await app.inject({ method: 'GET', url: `/api/auth/github/${started.json().id}`, headers: { host: local.host } });
    expect(waiting.json()).toEqual({ status: 'pending' });
    const gone = await app.inject({ method: 'GET', url: '/api/auth/github/nope', headers: { host: local.host } });
    expect(gone.statusCode).toBe(404);
  });
});
