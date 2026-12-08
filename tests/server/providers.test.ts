import { describe, expect, it } from 'vitest';
import { createGithubProvider, githubStatus, normalizeGithubJob, normalizeGithubRun } from '../../server/providers/github';
import { createGitlabProvider, gitlabStatus, normalizeGitlabPipeline } from '../../server/providers/gitlab';
import { getJson, getPaged, getText } from '../../server/providers/http';
import { ProviderError } from '../../server/providers/types';

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init, headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) } });

describe('github statuses', () => {
  it.each([
    ['completed', 'success', 'success'],
    ['completed', 'failure', 'failed'],
    ['completed', 'timed_out', 'failed'],
    ['completed', 'startup_failure', 'failed'],
    ['completed', 'cancelled', 'cancelled'],
    ['completed', 'action_required', 'waiting'],
    ['completed', 'neutral', 'skipped'],
    ['completed', 'skipped', 'skipped'],
    ['in_progress', null, 'running'],
    ['waiting', null, 'waiting'],
    ['queued', null, 'queued'],
    ['requested', null, 'queued'],
  ])('%s/%s is %s', (status, conclusion, expected) => {
    expect(githubStatus(status, conclusion)).toBe(expected);
  });
});

describe('github run', () => {
  const raw = {
    id: 99,
    name: 'ci',
    display_title: 'Fix rounding\n\nlong body',
    head_branch: 'main',
    head_sha: 'abc123',
    event: 'push',
    status: 'completed',
    conclusion: 'failure',
    run_attempt: 2,
    created_at: '2026-12-01T10:00:00Z',
    run_started_at: '2026-12-01T10:00:05Z',
    updated_at: '2026-12-01T10:03:05Z',
    html_url: 'https://github.com/o/r/actions/runs/99',
    actor: { login: 'old' },
    triggering_actor: { login: 'new' },
  };

  it('keeps the first line of the title, the person who triggered it, and the time it took', () => {
    const run = normalizeGithubRun(raw, { id: 'o/r', fullName: 'o/r' });
    expect(run).toMatchObject({ id: '99', title: 'Fix rounding', actor: 'new', status: 'failed', durationMs: 180_000, attempt: 2, workflow: 'ci' });
  });

  it('has no duration while it is still going', () => {
    const run = normalizeGithubRun({ ...raw, status: 'in_progress', conclusion: null }, { id: 'o/r', fullName: 'o/r' });
    expect(run.status).toBe('running');
    expect(run.durationMs).toBeNull();
  });

  it('turns a job and its steps into the shared shape', () => {
    const job = normalizeGithubJob({
      id: 5,
      name: 'test',
      status: 'completed',
      conclusion: 'failure',
      started_at: '2026-12-01T10:00:10Z',
      completed_at: '2026-12-01T10:02:10Z',
      steps: [
        { name: 'Check out', status: 'completed', conclusion: 'success', started_at: '2026-12-01T10:00:10Z', completed_at: '2026-12-01T10:00:20Z' },
        { name: 'Run tests', status: 'completed', conclusion: 'failure', started_at: '2026-12-01T10:00:20Z', completed_at: '2026-12-01T10:02:10Z' },
      ],
    });
    expect(job.steps.map((s) => [s.status, s.durationMs])).toEqual([['success', 10_000], ['failed', 110_000]]);
  });
});

describe('gitlab', () => {
  it.each([
    ['success', 'success'],
    ['failed', 'failed'],
    ['canceled', 'cancelled'],
    ['manual', 'waiting'],
    ['running', 'running'],
    ['pending', 'queued'],
    ['created', 'queued'],
    ['waiting_for_resource', 'queued'],
    ['skipped', 'skipped'],
  ])('%s is %s', (status, expected) => expect(gitlabStatus(status)).toBe(expected));

  it('names a pipeline by its number when the list gives no title', () => {
    const run = normalizeGitlabPipeline(
      { id: 7, iid: 3, status: 'success', ref: 'main', sha: 'f00', source: 'push', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:05:00Z', web_url: 'https://gitlab.com/g/p/-/pipelines/7' },
      { id: '42', fullName: 'g/p' },
    );
    expect(run).toMatchObject({ title: 'Pipeline #3 on main', workflow: 'Pipeline', durationMs: 300_000, event: 'push' });
  });

  it('asks GitLab with the private-token header and its API path', async () => {
    const seen: { url: string; token: string | null }[] = [];
    const provider = createGitlabProvider({
      fetch: async (url, init) => {
        seen.push({ url: String(url), token: new Headers(init?.headers).get('private-token') });
        return json({ username: 'ada', name: 'Ada', avatar_url: null });
      },
    });
    const who = await provider.verify({ baseUrl: 'https://git.example.com/', token: 'glpat-x' });
    expect(who.login).toBe('ada');
    expect(seen).toEqual([{ url: 'https://git.example.com/api/v4/user', token: 'glpat-x' }]);
  });
});

describe('http', () => {
  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not-found'],
    [429, 'rate-limited'],
    [500, 'bad-response'],
  ])('answer %i becomes %s', async (status, code) => {
    await expect(getJson('https://x.test', {}, { fetch: async () => new Response('no', { status }) })).rejects.toMatchObject({ code });
  });

  it('reads a 403 with no calls left as rate limiting', async () => {
    const fetch = async () => new Response('no', { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
    await expect(getJson('https://x.test', {}, { fetch })).rejects.toMatchObject({ code: 'rate-limited' });
  });

  it('says so when the provider cannot be reached', async () => {
    const fetch = async () => {
      throw new TypeError('fetch failed');
    };
    const error = await getJson('https://x.test', {}, { fetch }).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.code).toBe('network');
  });

  it('follows next links until it has enough', async () => {
    const pages: Record<string, Response> = {
      'https://x.test/a': json([1, 2], { headers: { link: '<https://x.test/b>; rel="next"' } }),
      'https://x.test/b': json([3, 4], { headers: { link: '<https://x.test/c>; rel="next"' } }),
      'https://x.test/c': json([5]),
    };
    const get = (max: number) => getPaged<number>('https://x.test/a', {}, max, { fetch: async (url) => pages[String(url)].clone() });
    expect(await get(10)).toEqual([1, 2, 3, 4, 5]);
    expect(await get(3)).toEqual([1, 2, 3]);
  });
});

describe('github provider', () => {
  it('reads classic token scopes and leaves fine-grained tokens without any', async () => {
    const make = (scopes: string | null) =>
      createGithubProvider({ fetch: async () => json({ login: 'ada', name: null, avatar_url: 'a' }, { headers: scopes === null ? {} : { 'x-oauth-scopes': scopes } }) });
    expect((await make('repo, workflow').verify({ baseUrl: 'https://api.github.com', token: 't' })).scopes).toEqual(['repo', 'workflow']);
    expect((await make(null).verify({ baseUrl: 'https://api.github.com', token: 't' })).scopes).toBeNull();
  });
});

describe('reading a file at a commit', () => {
  const xml = '<project><version>1.0.0</version></project>';

  it('github asks for the raw file at that commit, with the token, and returns its text', async () => {
    const seen: { url: string; auth: string | null; accept: string | null }[] = [];
    const provider = createGithubProvider({
      fetch: async (url, init) => {
        const h = new Headers(init?.headers);
        seen.push({ url: String(url), auth: h.get('authorization'), accept: h.get('accept') });
        return new Response(xml, { status: 200 });
      },
    });
    expect(await provider.fileAt({ baseUrl: 'https://api.github.com', token: 'ghp-x' }, { id: 'o/r', fullName: 'o/r' }, 'abc123', 'pom.xml')).toBe(xml);
    expect(seen).toEqual([{ url: 'https://api.github.com/repos/o/r/contents/pom.xml?ref=abc123', auth: 'Bearer ghp-x', accept: 'application/vnd.github.raw+json' }]);
  });

  it('gitlab asks for the raw file with the project id, the path encoded and the commit', async () => {
    const seen: string[] = [];
    const provider = createGitlabProvider({
      fetch: async (url) => {
        seen.push(String(url));
        return new Response(xml, { status: 200 });
      },
    });
    expect(await provider.fileAt({ baseUrl: 'https://gitlab.example.com', token: 't' }, { id: '42', fullName: 'g/p' }, 'f00', 'pom.xml')).toBe(xml);
    expect(seen).toEqual(['https://gitlab.example.com/api/v4/projects/42/repository/files/pom.xml/raw?ref=f00']);
  });

  it('gives null when the file is not there, and still reports other failures', async () => {
    const missing = createGithubProvider({ fetch: async () => new Response('no', { status: 404 }) });
    expect(await missing.fileAt({ baseUrl: 'https://api.github.com', token: 't' }, { id: 'o/r', fullName: 'o/r' }, 'abc', 'pom.xml')).toBeNull();
    const limited = createGitlabProvider({ fetch: async () => new Response('no', { status: 429 }) });
    await expect(limited.fileAt({ baseUrl: 'https://gitlab.com', token: 't' }, { id: '1', fullName: 'g/p' }, 'abc', 'pom.xml')).rejects.toMatchObject({ code: 'rate-limited' });
  });

  it('will not take a file that is far bigger than any pom', async () => {
    const huge = 'x'.repeat(2_000_000);
    expect(await getText('https://x.test', {}, { fetch: async () => new Response(huge, { status: 200 }) })).toBeNull();
  });

  it('keeps a commit or path with odd characters from changing the address', async () => {
    const seen: string[] = [];
    const provider = createGithubProvider({ fetch: async (url) => (seen.push(String(url)), new Response('', { status: 200 })) });
    await provider.fileAt({ baseUrl: 'https://api.github.com', token: 't' }, { id: 'o/r', fullName: 'o/r' }, 'a b&c=d', 'sub dir/pom.xml');
    expect(seen[0]).toBe('https://api.github.com/repos/o/r/contents/sub%20dir/pom.xml?ref=a%20b%26c%3Dd');
  });
});
