import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../server/providers/types';
import { cleanBaseUrl, Service, ServiceError } from '../../server/service';
import { fakeProvider, makeService, run } from './helpers';

describe('accounts', () => {
  it('signs in with several accounts, on both providers', async () => {
    const { service } = makeService();
    await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await service.addAccount({ provider: 'github', token: 'ghp-bob' });
    await service.addAccount({ provider: 'gitlab', token: 'glpat-cy' });
    const { accounts } = await service.state();
    expect(accounts.map((a) => `${a.provider}:${a.login}`)).toEqual(['github:ada', 'github:bob', 'gitlab:cy']);
  });

  it('never hands a token back, and keeps it in a file only its owner can read', async () => {
    const { service, home } = makeService();
    const added = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    expect(JSON.stringify(added)).not.toContain('ghp-ada');
    expect(JSON.stringify(await service.state())).not.toContain('ghp-ada');
    const file = path.join(home, 'accounts.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(home).mode & 0o777).toBe(0o700);
  });

  it('remembers accounts after a restart', async () => {
    const first = makeService();
    await first.service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const again = new Service({ home: first.home, providers: { github: first.github.provider, gitlab: first.gitlab.provider } });
    expect((await again.state()).accounts.map((a) => a.login)).toEqual(['ada']);
  });

  it('refuses a token the provider rejects, and stores nothing', async () => {
    const { service } = makeService();
    await expect(service.addAccount({ provider: 'github', token: 'wrong' })).rejects.toThrow('did not accept that token');
    expect((await service.state()).accounts).toEqual([]);
  });

  it('refuses a token with spaces in it without asking the provider', async () => {
    const { service, github } = makeService();
    await expect(service.addAccount({ provider: 'github', token: 'ghp ada' })).rejects.toThrow('no spaces');
    expect(github.calls.verify).toBe(0);
  });

  it('replaces the token when the same login signs in again', async () => {
    const github = fakeProvider('github', { tokens: { old: 'ada', fresh: 'ada' }, runs: {} });
    const { service } = makeService({ github });
    const first = await service.addAccount({ provider: 'github', token: 'old' });
    const second = await service.addAccount({ provider: 'github', token: 'fresh' });
    expect(second.id).toBe(first.id);
    expect((await service.state()).accounts).toHaveLength(1);
  });

  it('removing an account removes what it was watching', async () => {
    const { service } = makeService();
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await service.setWatched(ada.id, ['o/r'], true);
    expect((await service.state()).watched).toBe(1);
    service.removeAccount(ada.id);
    expect(await service.state()).toMatchObject({ accounts: [], watched: 0 });
  });

  it('only sends a token to https, or to this machine', () => {
    expect(() => cleanBaseUrl('gitlab', 'http://git.example.com')).toThrow('https');
    expect(() => cleanBaseUrl('gitlab', 'https://user:pw@git.example.com')).toThrow('user name');
    expect(() => cleanBaseUrl('gitlab', 'not a url')).toThrow('not a web address');
    expect(cleanBaseUrl('gitlab', 'http://localhost:8080/')).toBe('http://localhost:8080');
    expect(cleanBaseUrl('github', 'https://ghe.example.com/api/v3/')).toBe('https://ghe.example.com/api/v3');
    expect(cleanBaseUrl('github', '')).toBe('https://api.github.com');
  });
});

describe('repositories', () => {
  it('lists what the account can see and which are watched', async () => {
    const { service } = makeService();
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await service.setWatched(ada.id, ['o/s'], true);
    expect((await service.repos(ada.id)).map((r) => [r.id, r.watched])).toEqual([['o/r', false], ['o/s', true]]);
  });

  it('refuses to watch something the account cannot see', async () => {
    const { service } = makeService();
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await expect(service.setWatched(ada.id, ['x/y'], true)).rejects.toBeInstanceOf(ServiceError);
  });

  it('asks the provider again only after the list is stale', async () => {
    let now = 0;
    const { service, github } = makeService({ now: () => now });
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await service.repos(ada.id);
    await service.repos(ada.id);
    expect(github.calls.listRepos).toBe(1);
    now += 61_000;
    await service.repos(ada.id);
    expect(github.calls.listRepos).toBe(2);
  });
});

describe('activity', () => {
  it('gathers the runs of watched repositories across accounts, newest first', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ id: '1', createdAt: '2026-12-01T10:00:00Z' })], 'o/s': [run({ id: '2', repoId: 'o/s', createdAt: '2026-12-02T10:00:00Z' })] },
    });
    const { service } = makeService({ github });
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const cy = await service.addAccount({ provider: 'gitlab', token: 'glpat-cy' });
    await service.setWatched(ada.id, ['o/r', 'o/s'], true);
    await service.setWatched(cy.id, ['7'], true);
    const { runs, problems } = await service.activity();
    expect(runs.map((r) => [r.id, r.accountId === ada.id ? 'ada' : 'cy'])).toEqual([
      ['2', 'ada'],
      ['1', 'ada'],
      ['9', 'cy'],
    ]);
    expect(problems).toEqual([]);
  });

  it('shows nothing, and says how many are watched, when none is', async () => {
    const { service } = makeService();
    await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    expect(await service.activity()).toMatchObject({ runs: [], watched: 0, problems: [] });
  });

  it('keeps going when one account is broken, and says which', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada', 'ghp-bob': 'bob' },
      runs: { 'o/r': [run()] },
    });
    const { service } = makeService({ github });
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const cy = await service.addAccount({ provider: 'gitlab', token: 'glpat-cy' });
    await service.setWatched(ada.id, ['o/r'], true);
    await service.setWatched(cy.id, ['7'], true);
    // The GitLab token is revoked after the repository was chosen.
    const revoked = fakeProvider('gitlab', { tokens: { 'glpat-cy': 'cy' }, runs: { '7': new ProviderError('unauthorized', 'The token was rejected.') } });
    (service as any).real.gitlab = revoked.provider;
    const { runs, problems } = await service.activity(true);
    expect(runs.map((r) => r.id)).toEqual(['1']);
    expect(problems).toEqual([{ accountId: cy.id, repoName: '', code: 'unauthorized', message: 'The token was rejected.' }]);
  });

  it('reports one repository that is gone without blaming the account', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run()], 'o/s': new ProviderError('not-found', 'Not found.') } });
    const { service } = makeService({ github });
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await service.setWatched(ada.id, ['o/r', 'o/s'], true);
    const { runs, problems } = await service.activity();
    expect(runs).toHaveLength(1);
    expect(problems).toMatchObject([{ repoName: 'o/s', code: 'not-found' }]);
  });

  it('reuses a recent answer instead of asking again, unless told to refresh', async () => {
    let now = 0;
    const { service, github } = makeService({ now: () => now });
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await service.setWatched(ada.id, ['o/r'], true);
    await service.activity();
    await service.activity();
    expect(github.calls.listRuns).toBe(1);
    await service.activity(true);
    expect(github.calls.listRuns).toBe(2);
    now += 21_000;
    await service.activity();
    expect(github.calls.listRuns).toBe(3);
  });
});

describe('one run', () => {
  it('asks the account that owns it', async () => {
    const { service, github } = makeService();
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const detail = await service.run(ada.id, 'o/r', '55');
    expect(detail).toMatchObject({ id: '55', accountId: ada.id });
    expect(github.calls.getRun).toBe(1);
    await expect(service.run('acc_none', 'o/r', '55')).rejects.toBeInstanceOf(ServiceError);
  });
});
