import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { JobInfo } from '../../shared/types';
import { ProviderError } from '../../server/providers/types';
import { cleanBaseUrl, Service, ServiceError } from '../../server/service';
import { fakeProvider, makeService, pull, run } from './helpers';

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

describe('the version of the repository a run was for', () => {
  const pom = (version: string) => `<project><artifactId>a</artifactId><version>${version}</version></project>`;
  const watch = async (github: ReturnType<typeof fakeProvider>, now?: () => number) => {
    const made = makeService({ github, now });
    const ada = await made.service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await made.service.setWatched(ada.id, ['o/r'], true);
    return made;
  };

  it('is the version in pom.xml at the commit the run was for, so two runs on two commits can differ', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ id: '2', sha: 'new', createdAt: '2026-12-02T10:00:00Z' }), run({ id: '1', sha: 'old', createdAt: '2026-12-01T10:00:00Z' })] },
      poms: { new: pom('1.1.0'), old: pom('1.0.0') },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs.map((r) => [r.id, r.version])).toEqual([['2', '1.1.0'], ['1', '1.0.0']]);
  });

  it('asks once for each commit, however many runs share it, and remembers it after a refresh', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ id: '3', sha: 'c1' }), run({ id: '2', sha: 'c1' }), run({ id: '1', sha: 'c1' })] },
      poms: { c1: pom('4.0.0') },
    });
    const { service } = await watch(github);
    await service.activity();
    await service.activity(true);
    expect(github.calls.fileAt).toEqual(['c1']);
  });

  it('has no version, and stops looking at older commits, when the newest has no pom.xml', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ id: '3', sha: 'c3' }), run({ id: '2', sha: 'c2' }), run({ id: '1', sha: 'c1' })] },
      poms: { c1: pom('1.0.0') },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs.map((r) => r.version)).toEqual([null, null, null]);
    expect(new Set(github.calls.fileAt)).toEqual(new Set(['c3']));
  });

  it('has no version for a pom.xml that does not say one', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ sha: 'c1' })] }, poms: { c1: '<project><artifactId>a</artifactId></project>' } });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].version).toBeNull();
  });

  it('still shows the runs, and tries that commit again next time, when the provider fails to answer', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ sha: 'c1' })] },
      poms: { c1: new ProviderError('rate-limited', 'slow down') },
    });
    const { service } = await watch(github);
    const first = await service.activity();
    expect(first.runs).toHaveLength(1);
    expect(first.runs[0].version).toBeNull();
    expect(first.problems).toEqual([]);
    await service.activity(true);
    expect(github.calls.fileAt).toEqual(['c1', 'c1']);
  });

  it('does not ask about a run that has no commit', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ sha: '' })] } });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].version).toBeNull();
    expect(github.calls.fileAt).toEqual([]);
  });

  it('is on the page for one run too', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [] }, poms: { abc: pom('2.5.0') } });
    const { service } = await watch(github);
    const ada = (await service.state()).accounts[0];
    expect((await service.run(ada.id, 'o/r', '55')).version).toBe('2.5.0');
  });
});

describe('the version, when the repository is not a Maven project', () => {
  const pkg = (version: string) => JSON.stringify({ name: 'x', version });
  const watch = async (github: ReturnType<typeof fakeProvider>, now?: () => number) => {
    const made = makeService({ github, now });
    const ada = await made.service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await made.service.setWatched(ada.id, ['o/r'], true);
    return made;
  };

  it('reads package.json when there is no pom.xml', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ sha: 'c1' })] }, files: { c1: { 'package.json': pkg('3.1.4') } } });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].version).toBe('3.1.4');
  });

  it('reads Cargo.toml, pyproject.toml and gradle.properties too', async () => {
    const cases: [string, string, string][] = [
      ['Cargo.toml', '[package]\nname = "a"\nversion = "0.9.1"\n', '0.9.1'],
      ['pyproject.toml', '[project]\nname = "a"\nversion = "2.0.0"\n', '2.0.0'],
      ['gradle.properties', 'org.gradle.jvmargs=-Xmx2g\nversion=5.6.7\n', '5.6.7'],
      ['build.gradle.kts', 'plugins {}\nversion = "8.0.1"\n', '8.0.1'],
    ];
    for (const [file, text, version] of cases) {
      const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ sha: 'c1' })] }, files: { c1: { [file]: text } } });
      const { service } = await watch(github);
      expect((await service.activity()).runs[0].version, file).toBe(version);
    }
  });

  it('prefers pom.xml when a repository has both', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ sha: 'c1' })] },
      poms: { c1: '<project><version>1.0.0</version></project>' },
      files: { c1: { 'package.json': pkg('9.9.9') } },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].version).toBe('1.0.0');
  });

  it('goes on to the next file when the first does not say a version', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ sha: 'c1' })] },
      poms: { c1: '<project><artifactId>a</artifactId></project>' },
      files: { c1: { 'package.json': pkg('2.2.2') } },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].version).toBe('2.2.2');
  });

  it('asks the older commits only for the file that worked on the newest one', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ id: '2', sha: 'c2' }), run({ id: '1', sha: 'c1' })] },
      files: { c2: { 'package.json': pkg('1.1.0') }, c1: { 'package.json': pkg('1.0.0') } },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs.map((r) => r.version)).toEqual(['1.1.0', '1.0.0']);
    expect(github.calls.paths.filter((p) => p.startsWith('c1:'))).toEqual(['c1:package.json']);
  });

  it('does not keep asking about a repository that has no version file at all', async () => {
    let now = Date.parse('2026-12-08T12:00:00Z');
    const runs = [run({ id: '1', sha: 'c1' })];
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': runs } });
    const { service } = await watch(github, () => now);
    await service.activity();
    const first = github.calls.paths.length;
    expect(first).toBeGreaterThan(1);
    runs.unshift(run({ id: '2', sha: 'c2' }));
    now += 60_000;
    await service.activity(true);
    expect(github.calls.paths).toHaveLength(first);
  });

  it('looks again after a while, because a repository may add a version file later', async () => {
    let now = Date.parse('2026-12-08T12:00:00Z');
    const runs = [run({ id: '1', sha: 'c1' })];
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': runs } });
    const { service } = await watch(github, () => now);
    await service.activity();
    runs.unshift(run({ id: '2', sha: 'c2' }));
    github.calls.paths.length = 0;
    now += 2 * 60 * 60_000;
    await service.activity(true);
    expect(github.calls.paths.length).toBeGreaterThan(0);
  });

  it('finds a version file in a folder when the root has none, which is how a monorepo or an app in a subfolder looks', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ id: '2', sha: 'c2' }), run({ id: '1', sha: 'c1' })] },
      tree: { c2: ['README.md', 'app/package.json', 'app/src/main.ts'] },
      files: { c2: { 'app/package.json': pkg('1.1.0') }, c1: { 'app/package.json': pkg('1.0.0') } },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs.map((r) => r.version)).toEqual(['1.1.0', '1.0.0']);
    expect(github.calls.findVersionFiles).toBe(1);
    expect(github.calls.paths.filter((p) => p.startsWith('c1:'))).toEqual(['c1:app/package.json']);
  });

  it('takes the first folder whose file says a version', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ sha: 'c1' })] },
      tree: { c1: ['a/package.json', 'b/package.json'] },
      files: { c1: { 'a/package.json': JSON.stringify({ name: 'no-version' }), 'b/package.json': pkg('7.7.7') } },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].version).toBe('7.7.7');
  });

  it('does not look in folders when the root already has a version file', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ sha: 'c1' })] }, files: { c1: { 'package.json': pkg('1.0.0') } }, tree: { c1: ['app/package.json'] } });
    const { service } = await watch(github);
    await service.activity();
    expect(github.calls.findVersionFiles).toBe(0);
  });

  it('tries the tree again later when it could not be read, and still shows the runs', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ sha: 'c1' })] }, tree: { c1: new ProviderError('network', 'down') } });
    const { service } = await watch(github);
    expect((await service.activity()).runs).toHaveLength(1);
    await service.activity(true);
    expect(github.calls.findVersionFiles).toBe(2);
  });

  it('leaves a repository alone for a while when neither the root nor any folder has a version file', async () => {
    let now = Date.parse('2026-12-08T12:00:00Z');
    const runs = [run({ id: '1', sha: 'c1' })];
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': runs }, tree: { c1: ['README.md'], c2: ['README.md'] } });
    const { service } = await watch(github, () => now);
    await service.activity();
    runs.unshift(run({ id: '2', sha: 'c2' }));
    now += 60_000;
    await service.activity(true);
    expect(github.calls.findVersionFiles).toBe(1);
  });

  it('still shows the runs, and does not give up on the repository, when the provider fails to answer', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ sha: 'c1' })] }, files: { c1: { 'package.json': new ProviderError('network', 'down') } } });
    const { service } = await watch(github);
    expect((await service.activity()).runs).toHaveLength(1);
    const before = github.calls.paths.length;
    await service.activity(true);
    expect(github.calls.paths.length).toBeGreaterThan(before);
  });
});

describe('why a run failed', () => {
  const job = (name: string, status: JobInfo['status'], steps: JobInfo['steps'] = [], url: string | null = `https://x.test/job/${name}`): JobInfo => ({ id: name, name, stage: null, status, startedAt: null, completedAt: null, steps, url });
  const step = (name: string, status: JobInfo['steps'][number]['status']) => ({ name, status, startedAt: null, durationMs: null });
  const watch = async (github: ReturnType<typeof fakeProvider>) => {
    const made = makeService({ github });
    const ada = await made.service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await made.service.setWatched(ada.id, ['o/r'], true);
    return made;
  };

  it('names the first job that failed and the first step in it that failed, with the link to read the log', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [run({ id: '7', status: 'failed' })] },
      jobs: { '7': [job('lint', 'success'), job('test', 'failed', [step('Set up', 'success'), step('Run tests', 'failed'), step('Upload', 'failed')]), job('deploy', 'failed')] },
    });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].failure).toEqual({ job: 'test', step: 'Run tests', url: 'https://x.test/job/test' });
  });

  it('names the job alone when no step is marked as the one that failed', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ id: '7', status: 'failed' })] }, jobs: { '7': [job('build', 'failed', [step('Compile', 'success')], null)] } });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].failure).toEqual({ job: 'build', step: null, url: null });
  });

  it('says nothing for a run that did not fail, and does not ask about it', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ id: '1', status: 'success' }), run({ id: '2', status: 'cancelled' }), run({ id: '3', status: 'running' })] } });
    const { service } = await watch(github);
    expect((await service.activity()).runs.map((r) => r.failure)).toEqual([undefined, undefined, undefined]);
    expect(github.calls.getRun).toBe(0);
  });

  it('asks about the newest failed run of each workflow, not every old failure', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: {
        'o/r': [
          run({ id: '3', workflow: 'ci', status: 'failed', createdAt: '2026-12-03T10:00:00Z' }),
          run({ id: '2', workflow: 'ci', status: 'failed', createdAt: '2026-12-02T10:00:00Z' }),
          run({ id: '1', workflow: 'deploy', status: 'failed', createdAt: '2026-12-01T10:00:00Z' }),
        ],
      },
      jobs: { '3': [job('a', 'failed')], '2': [job('b', 'failed')], '1': [job('c', 'failed')] },
    });
    const { service } = await watch(github);
    const runs = (await service.activity()).runs;
    expect(runs.map((r) => [r.id, r.failure?.job])).toEqual([['3', 'a'], ['2', undefined], ['1', 'c']]);
    expect(github.calls.getRun).toBe(2);
  });

  it('remembers the answer, because a finished run does not change', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ id: '7', status: 'failed' })] }, jobs: { '7': [job('test', 'failed')] } });
    const { service } = await watch(github);
    await service.activity();
    await service.activity(true);
    expect(github.calls.getRun).toBe(1);
    expect((await service.activity(true)).runs[0].failure?.job).toBe('test');
  });

  it('looks again for a run that was retried, because the new attempt may fail somewhere else', async () => {
    const runs = [run({ id: '7', status: 'failed', attempt: 1 })];
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': runs }, jobs: { '7': [job('test', 'failed')] } });
    const { service } = await watch(github);
    await service.activity();
    runs[0] = run({ id: '7', status: 'failed', attempt: 2 });
    await service.activity(true);
    expect(github.calls.getRun).toBe(2);
  });

  it('still shows the run, with no reason, and tries again later, when the provider cannot say', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ id: '7', status: 'failed' })] }, jobs: { '7': new ProviderError('network', 'down') } });
    const { service } = await watch(github);
    const first = await service.activity();
    expect(first.runs).toHaveLength(1);
    expect(first.runs[0].failure).toBeUndefined();
    expect(first.problems).toEqual([]);
    await service.activity(true);
    expect(github.calls.getRun).toBe(2);
  });

  it('has no reason when the failed run has no job that failed, such as one that never started', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [run({ id: '7', status: 'failed' })] }, jobs: { '7': [job('a', 'success')] } });
    const { service } = await watch(github);
    expect((await service.activity()).runs[0].failure).toBeUndefined();
  });

  it('asks for at most a dozen reasons in one pass, so a burst of failures does not spend the rate limit', async () => {
    const many = Array.from({ length: 20 }, (_, i) => run({ id: String(i + 1), workflow: `w${i}`, status: 'failed' }));
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': many } });
    const { service } = await watch(github);
    await service.activity();
    expect(github.calls.getRun).toBe(12);
    await service.activity(true);
    expect(github.calls.getRun).toBe(20);
  });
});

describe('pull requests', () => {
  const watch = async (github: ReturnType<typeof fakeProvider>, repos = ['o/r'], now?: () => number) => {
    const made = makeService({ github, now });
    const ada = await made.service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await made.service.setWatched(ada.id, repos, true);
    return { ...made, ada };
  };

  it('lists the open pull requests of the watched repositories, the most recently touched first, each with its account', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [], 'o/s': [] },
      pulls: {
        'o/r': [pull({ id: '1', number: 1, updatedAt: '2026-12-01T10:00:00Z' })],
        'o/s': [pull({ id: '2', number: 2, repoId: 'o/s', repoName: 'o/s', updatedAt: '2026-12-03T10:00:00Z' })],
      },
    });
    const { service, ada } = await watch(github, ['o/r', 'o/s']);
    const result = await service.pullRequests();
    expect(result.pulls.map((p) => [p.number, p.repoName, p.accountId])).toEqual([[2, 'o/s', ada.id], [1, 'o/r', ada.id]]);
    expect(result.watched).toBe(2);
    expect(result.problems).toEqual([]);
  });

  it('asks once a minute at most, unless told to refresh', async () => {
    let now = Date.parse('2026-12-08T12:00:00Z');
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [] }, pulls: { 'o/r': [pull()] } });
    const { service } = await watch(github, ['o/r'], () => now);
    await service.pullRequests();
    now += 30_000;
    await service.pullRequests();
    expect(github.calls.listPullRequests).toBe(1);
    now += 40_000;
    await service.pullRequests();
    expect(github.calls.listPullRequests).toBe(2);
    await service.pullRequests(true);
    expect(github.calls.listPullRequests).toBe(3);
  });

  it('reports a repository that fails, and still lists the rest', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [], 'o/s': [] },
      pulls: { 'o/r': new ProviderError('not-found', 'gone'), 'o/s': [pull({ repoId: 'o/s', repoName: 'o/s' })] },
    });
    const { service } = await watch(github, ['o/r', 'o/s']);
    const result = await service.pullRequests();
    expect(result.pulls).toHaveLength(1);
    expect(result.problems).toEqual([expect.objectContaining({ repoName: 'o/r', code: 'not-found' })]);
  });

  it('reports a refused token once, for the whole account, not once per repository', async () => {
    const github = fakeProvider('github', {
      tokens: { 'ghp-ada': 'ada' },
      runs: { 'o/r': [], 'o/s': [] },
      pulls: { 'o/r': new ProviderError('unauthorized', 'bad token'), 'o/s': [pull()] },
    });
    const { service } = await watch(github, ['o/r', 'o/s']);
    const result = await service.pullRequests();
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ repoName: '', code: 'unauthorized' });
  });

  it('forgets what it knew when a repository is watched again or an account is removed', async () => {
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [] }, pulls: { 'o/r': [pull()] } });
    const { service, ada } = await watch(github);
    await service.pullRequests();
    await service.setWatched(ada.id, ['o/r'], true);
    await service.pullRequests();
    expect(github.calls.listPullRequests).toBe(2);
    service.removeAccount(ada.id);
    expect((await service.pullRequests()).pulls).toEqual([]);
  });

  it('is empty with nothing watched', async () => {
    const { service } = makeService();
    expect(await service.pullRequests()).toMatchObject({ pulls: [], problems: [], watched: 0 });
  });
});

describe('answers the provider says have not changed', () => {
  it('gives each account its own cache of them, and keeps it between calls', async () => {
    const seen: unknown[] = [];
    const github = fakeProvider('github', { tokens: { 'ghp-ada': 'ada', 'ghp-bob': 'bob' }, runs: { 'o/r': [run()] } });
    const real = github.provider.listRuns;
    github.provider.listRuns = async (credentials, repo, limit) => {
      seen.push(credentials.cache);
      return real(credentials, repo, limit);
    };
    const { service } = makeService({ github });
    const ada = await service.addAccount({ provider: 'github', token: 'ghp-ada' });
    const bob = await service.addAccount({ provider: 'github', token: 'ghp-bob' });
    await service.setWatched(ada.id, ['o/r'], true);
    await service.setWatched(bob.id, ['o/r'], true);
    await service.activity();
    await service.activity(true);
    expect(seen).toHaveLength(4);
    expect(seen.every((cache) => cache !== undefined)).toBe(true);
    const caches = new Set(seen);
    expect(caches.size).toBe(2);
  });

  it('starts again with nothing when the token is replaced, because another token may see other things', async () => {
    const seen: unknown[] = [];
    const github = fakeProvider('github', { tokens: { old: 'ada', fresh: 'ada' }, runs: { 'o/r': [run()] } });
    const real = github.provider.listRuns;
    github.provider.listRuns = async (credentials, repo, limit) => {
      seen.push(credentials.cache);
      return real(credentials, repo, limit);
    };
    const { service } = makeService({ github });
    const ada = await service.addAccount({ provider: 'github', token: 'old' });
    await service.setWatched(ada.id, ['o/r'], true);
    await service.activity(true);
    await service.addAccount({ provider: 'github', token: 'fresh' });
    await service.activity(true);
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]);
  });
});

describe('branches', () => {
  const pom = (version: string) => `<project><artifactId>a</artifactId><version>${version}</version></project>`;
  const branch = (name: string, sha: string, commit: { author: string; subject: string; committedAt: string } | null = null) => ({ name, sha, protected: false, commit });
  const said = (committedAt: string, subject = 'Work') => ({ author: 'Ada', subject, committedAt });
  const watch = async (github: ReturnType<typeof fakeProvider>) => {
    const made = makeService({ github });
    const ada = await made.service.addAccount({ provider: 'github', token: 'ghp-ada' });
    await made.service.setWatched(ada.id, ['o/r'], true);
    return { ...made, ada };
  };
  const script = (over: Parameters<typeof fakeProvider>[1] = {}) => fakeProvider('github', { tokens: { 'ghp-ada': 'ada' }, runs: { 'o/r': [] }, ...over });

  it('gives only the default branch, with its version and commit, until the rest are asked for', async () => {
    const github = script({ branches: { 'o/r': [branch('main', 'm1'), branch('feat', 'f1')] }, commits: { m1: said('2026-12-03T10:00:00Z', 'Release') }, poms: { m1: pom('1.4.0') } });
    const { service, ada } = await watch(github);
    const result = await service.branches(ada.id, 'o/r', { all: false });
    expect(result).toMatchObject({ accountId: ada.id, repoId: 'o/r', repoName: 'o/r', defaultBranch: 'main', truncated: false, complete: false });
    expect(result.branches).toEqual([
      { name: 'main', sha: 'm1', isDefault: true, protected: false, committedAt: '2026-12-03T10:00:00Z', author: 'Ada', subject: 'Release', version: '1.4.0', ahead: null, behind: null, run: null, pull: null },
    ]);
    expect(github.calls.listBranches).toBe(0);
  });

  it('reads the pull requests only when every branch is asked for, because the default branch has none and each costs requests', async () => {
    const github = script({ branches: { 'o/r': [branch('main', 'm1')] }, pulls: { 'o/r': [pull()] } });
    const { service, ada } = await watch(github);
    await service.branches(ada.id, 'o/r', { all: false });
    expect(github.calls.listPullRequests).toBe(0);
    await service.branches(ada.id, 'o/r', { all: true });
    expect(github.calls.listPullRequests).toBe(1);
  });

  it('has no branches for a repository that has none yet', async () => {
    const { service, ada } = await watch(script({ branches: { 'o/r': [] } }));
    expect(await service.branches(ada.id, 'o/r', { all: false })).toMatchObject({ branches: [], complete: false });
    expect((await service.branches(ada.id, 'o/r', { all: true })).branches).toEqual([]);
  });

  it('lists every branch, the default first and then the newest commit first, ties by name', async () => {
    const github = script({
      branches: { 'o/r': [branch('b', 'b1'), branch('a', 'a1'), branch('main', 'm1'), branch('new', 'n1')] },
      commits: { m1: said('2026-12-01T10:00:00Z'), a1: said('2026-12-02T10:00:00Z'), b1: said('2026-12-02T10:00:00Z'), n1: said('2026-12-05T10:00:00Z') },
    });
    const { service, ada } = await watch(github);
    const result = await service.branches(ada.id, 'o/r', { all: true });
    expect(result.complete).toBe(true);
    expect(result.branches.map((b) => [b.name, b.isDefault])).toEqual([['main', true], ['new', false], ['a', false], ['b', false]]);
  });

  it('keeps the default branch first when it is past the cap, and says the list was cut', async () => {
    const many = Array.from({ length: 101 }, (_, i) => branch(`b${String(i).padStart(3, '0')}`, `s${i}`));
    const github = script({ branches: { 'o/r': [...many, branch('main', 'm1')] } });
    const { service, ada } = await watch(github);
    const result = await service.branches(ada.id, 'o/r', { all: true });
    expect(result.branches).toHaveLength(100);
    expect(result.branches[0]).toMatchObject({ name: 'main', isDefault: true });
    expect(result.truncated).toBe(true);
  });

  it('reads the default branch with every version file, and the others with only the one that gave its version', async () => {
    const github = script({
      branches: { 'o/r': [branch('main', 'm1'), branch('feat', 'f1'), branch('other', 'o1')] },
      poms: { m1: pom('1.0.0'), f1: pom('1.1.0') },
      files: { o1: { 'package.json': '{"version":"9.9.9"}' } },
    });
    const { service, ada } = await watch(github);
    const result = await service.branches(ada.id, 'o/r', { all: true });
    expect(Object.fromEntries(result.branches.map((b) => [b.name, b.version]))).toEqual({ main: '1.0.0', feat: '1.1.0', other: null });
    expect(github.calls.paths.sort()).toEqual(['f1:pom.xml', 'm1:pom.xml', 'o1:pom.xml']);
  });

  it('makes no version request for other branches when the default branch has no version file', async () => {
    const github = script({ branches: { 'o/r': [branch('main', 'm1'), branch('feat', 'f1')] } });
    const { service, ada } = await watch(github);
    const result = await service.branches(ada.id, 'o/r', { all: true });
    expect(result.branches.map((b) => b.version)).toEqual([null, null]);
    expect(new Set(github.calls.fileAt)).toEqual(new Set(['m1']));
  });

  it('remembers each commit, so asking again costs no version, commit or compare request', async () => {
    const github = script({
      branches: { 'o/r': [branch('main', 'm1'), branch('feat', 'f1')] },
      commits: { m1: said('2026-12-01T10:00:00Z'), f1: said('2026-12-02T10:00:00Z') },
      compares: { 'm1...f1': { ahead: 2, behind: 0 } },
      poms: { m1: pom('1.0.0'), f1: pom('1.1.0') },
    });
    const { service, ada } = await watch(github);
    await service.branches(ada.id, 'o/r', { all: true });
    const after = { files: github.calls.fileAt.length, commits: github.calls.getCommit, compares: github.calls.compare };
    await service.branches(ada.id, 'o/r', { all: true, refresh: true });
    expect({ files: github.calls.fileAt.length, commits: github.calls.getCommit, compares: github.calls.compare }).toEqual(after);
    expect(github.calls.listBranches).toBe(2);
  });

  it('takes the commit from the list when the provider gives it there', async () => {
    const github = script({ branches: { 'o/r': [branch('main', 'm1', said('2026-12-01T10:00:00Z', 'From the list'))] } });
    const { service, ada } = await watch(github);
    const [main] = (await service.branches(ada.id, 'o/r', { all: true })).branches;
    expect(main).toMatchObject({ subject: 'From the list', author: 'Ada' });
    expect(github.calls.getCommit).toBe(0);
  });

  it('leaves only the commit blank when it cannot be read', async () => {
    const github = script({ branches: { 'o/r': [branch('main', 'm1'), branch('feat', 'f1')] }, commits: { m1: new ProviderError('network', 'down'), f1: said('2026-12-02T10:00:00Z') }, poms: { m1: pom('1.0.0') } });
    const { service, ada } = await watch(github);
    const result = await service.branches(ada.id, 'o/r', { all: true });
    expect(result.branches.find((b) => b.name === 'main')).toMatchObject({ author: null, subject: null, committedAt: null, version: '1.0.0' });
    expect(result.branches.find((b) => b.name === 'feat')).toMatchObject({ author: 'Ada' });
  });

  it('counts ahead and behind the default branch, and does not compare a branch with itself', async () => {
    const github = script({
      branches: { 'o/r': [branch('main', 'm1'), branch('feat', 'f1'), branch('same', 'm1'), branch('odd', 'x1'), branch('broken', 'y1')] },
      compares: { 'm1...f1': { ahead: 3, behind: 1 }, 'm1...y1': new ProviderError('network', 'down') },
    });
    const { service, ada } = await watch(github);
    const by = Object.fromEntries((await service.branches(ada.id, 'o/r', { all: true })).branches.map((b) => [b.name, [b.ahead, b.behind]]));
    expect(by).toEqual({ main: [null, null], feat: [3, 1], same: [0, 0], odd: [null, null], broken: [null, null] });
    expect(github.calls.compare).toBe(3);
  });

  it('shows the newest run on each branch and its open pull request', async () => {
    const github = script({
      branches: { 'o/r': [branch('main', 'm1'), branch('feat', 'f1')] },
      runs: { 'o/r': [run({ id: '4', branch: 'feat', sha: 'f1', workflow: 'ci', status: 'failed', createdAt: '2026-12-02T10:00:00Z', url: 'https://x.test/4' }), run({ id: '3', branch: 'feat', sha: 'f0', createdAt: '2026-12-01T10:00:00Z' }), run({ id: '2', branch: 'main', sha: 'm1' })] },
      pulls: { 'o/r': [pull({ number: 7, title: 'Add feat', branch: 'feat', draft: true, checks: 'failing', review: 'review-required', url: 'https://x.test/pull/7' })] },
    });
    const { service, ada } = await watch(github);
    const result = await service.branches(ada.id, 'o/r', { all: true });
    const feat = result.branches.find((b) => b.name === 'feat')!;
    expect(feat.run).toEqual({ id: '4', workflow: 'ci', status: 'failed', createdAt: '2026-12-02T10:00:00Z', url: 'https://x.test/4' });
    expect(feat.pull).toEqual({ number: 7, title: 'Add feat', url: 'https://x.test/pull/7', draft: true, checks: 'failing', review: 'review-required' });
    expect(result.branches.find((b) => b.name === 'main')).toMatchObject({ run: { id: '2' }, pull: null });
  });

  it('still lists the branches when runs or pull requests cannot be read', async () => {
    const github = script({ branches: { 'o/r': [branch('main', 'm1')] }, runs: { 'o/r': new ProviderError('network', 'down') }, pulls: { 'o/r': new ProviderError('network', 'down') } });
    const { service, ada } = await watch(github);
    expect((await service.branches(ada.id, 'o/r', { all: true })).branches).toMatchObject([{ name: 'main', run: null, pull: null }]);
  });

  it('refuses a repository that is not watched, and says why a list that cannot be read failed', async () => {
    const { service, ada } = await watch(script({ branches: { 'o/r': new ProviderError('rate-limited', 'Slow down.') }, runs: { 'o/r': [], 'o/s': [] } }));
    await expect(service.branches(ada.id, 'o/s', { all: true })).rejects.toMatchObject({ status: 404 });
    await expect(service.branches(ada.id, 'o/r', { all: true })).rejects.toMatchObject({ status: 400, message: 'Slow down.' });
    await expect(service.branches('nope', 'o/r', { all: true })).rejects.toBeInstanceOf(ServiceError);
  });
});
