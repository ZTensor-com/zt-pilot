import { describe, expect, it } from 'vitest';
import { createGithubProvider, githubStatus, normalizeGithubJob, normalizeGithubRun } from '../../server/providers/github';
import { createGitlabProvider, gitlabStatus, normalizeGitlabPipeline } from '../../server/providers/gitlab';
import { getJson, getPaged, getText, ValidatorCache } from '../../server/providers/http';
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

  it('keeps a long wait, such as a run held for approval for days', () => {
    const run = normalizeGithubRun({ ...raw, run_started_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-08T10:00:00Z' }, { id: 'o/r', fullName: 'o/r' });
    expect(run.durationMs).toBe(7 * 24 * 3_600_000);
  });

  it('has no duration when the last update is further out than a run can last, because GitHub touches old runs later (logs expiring, say)', () => {
    const run = normalizeGithubRun({ ...raw, run_started_at: '2026-01-01T10:00:00Z', updated_at: '2026-08-01T10:00:00Z' }, { id: 'o/r', fullName: 'o/r' });
    expect(run.status).toBe('failed');
    expect(run.durationMs).toBeNull();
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

describe('conditional requests', () => {
  /** A server that answers from a script and remembers what each request asked. */
  function server(answers: Response[]) {
    const seen: { url: string; ifNoneMatch: string | null }[] = [];
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), ifNoneMatch: new Headers(init?.headers).get('if-none-match') });
      return answers.shift()!;
    };
    return { fetch: fetch as typeof globalThis.fetch, seen };
  }
  const withTag = (body: unknown, etag: string, extra: Record<string, string> = {}) => json(body, { headers: { etag, ...extra } });
  const notModified = () => new Response(null, { status: 304 });

  it('asks again with the tag it was given, and takes the old answer when nothing changed', async () => {
    const cache = new ValidatorCache();
    const { fetch, seen } = server([withTag({ n: 1 }, '"v1"'), notModified()]);
    const first = await getJson<{ n: number }>('https://x.test/a', {}, { fetch, cache });
    const second = await getJson<{ n: number }>('https://x.test/a', {}, { fetch, cache });
    expect(first.data).toEqual({ n: 1 });
    expect(second.data).toEqual({ n: 1 });
    expect(seen.map((s) => s.ifNoneMatch)).toEqual([null, '"v1"']);
  });

  it('takes the new answer and its new tag when something changed', async () => {
    const cache = new ValidatorCache();
    const { fetch, seen } = server([withTag({ n: 1 }, '"v1"'), withTag({ n: 2 }, '"v2"'), notModified()]);
    await getJson('https://x.test/a', {}, { fetch, cache });
    expect((await getJson<{ n: number }>('https://x.test/a', {}, { fetch, cache })).data).toEqual({ n: 2 });
    expect((await getJson<{ n: number }>('https://x.test/a', {}, { fetch, cache })).data).toEqual({ n: 2 });
    expect(seen.map((s) => s.ifNoneMatch)).toEqual([null, '"v1"', '"v2"']);
  });

  it('keeps each address apart', async () => {
    const cache = new ValidatorCache();
    const { fetch, seen } = server([withTag({ a: 1 }, '"a"'), withTag({ b: 1 }, '"b"')]);
    await getJson('https://x.test/a', {}, { fetch, cache });
    await getJson('https://x.test/b', {}, { fetch, cache });
    expect(seen.map((s) => s.ifNoneMatch)).toEqual([null, null]);
  });

  it('does nothing without a cache, or when the answer has no tag', async () => {
    const plain = server([withTag({ n: 1 }, '"v1"'), withTag({ n: 1 }, '"v1"')]);
    await getJson('https://x.test/a', {}, { fetch: plain.fetch });
    await getJson('https://x.test/a', {}, { fetch: plain.fetch });
    expect(plain.seen.map((s) => s.ifNoneMatch)).toEqual([null, null]);
    const cache = new ValidatorCache();
    const untagged = server([json({ n: 1 }), json({ n: 1 })]);
    await getJson('https://x.test/a', {}, { fetch: untagged.fetch, cache });
    await getJson('https://x.test/a', {}, { fetch: untagged.fetch, cache });
    expect(untagged.seen.map((s) => s.ifNoneMatch)).toEqual([null, null]);
  });

  it('does not accept a 304 it never asked for', async () => {
    const { fetch } = server([notModified()]);
    await expect(getJson('https://x.test/a', {}, { fetch, cache: new ValidatorCache() })).rejects.toMatchObject({ code: 'bad-response' });
  });

  it('keeps the next link of a page that did not change, so paging goes on past it', async () => {
    const cache = new ValidatorCache();
    const run = () =>
      server([
        withTag([1, 2], '"p1"', { link: '<https://x.test/b>; rel="next"' }),
        withTag([3], '"p2"'),
      ]);
    const first = run();
    expect(await getPaged('https://x.test/a', {}, 10, { fetch: first.fetch, cache })).toEqual([1, 2, 3]);
    const again = server([notModified(), notModified()]);
    expect(await getPaged('https://x.test/a', {}, 10, { fetch: again.fetch, cache })).toEqual([1, 2, 3]);
    expect(again.seen.map((s) => s.ifNoneMatch)).toEqual(['"p1"', '"p2"']);
  });

  it('forgets the oldest answers once it holds too many', async () => {
    const cache = new ValidatorCache(2);
    const { fetch, seen } = server([withTag(1, '"1"'), withTag(2, '"2"'), withTag(3, '"3"'), withTag(1, '"1b"')]);
    for (const path of ['a', 'b', 'c']) await getJson(`https://x.test/${path}`, {}, { fetch, cache });
    await getJson('https://x.test/a', {}, { fetch, cache });
    expect(seen[3].ifNoneMatch).toBeNull();
  });

  it('lets github and gitlab run lists use it, with the cache that belongs to the account', async () => {
    const seen: (string | null)[] = [];
    const raw = { workflow_runs: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success', created_at: '2026-12-01T10:00:00Z', html_url: 'https://x.test' }] };
    const answers = [withTag(raw, '"gh1"'), notModified()];
    const github = createGithubProvider({
      fetch: async (_url, init) => {
        seen.push(new Headers(init?.headers).get('if-none-match'));
        return answers.shift()!;
      },
    });
    const credentials = { baseUrl: 'https://api.github.com', token: 't', cache: new ValidatorCache() };
    const repo = { id: 'o/r', fullName: 'o/r' };
    const first = await github.listRuns(credentials, repo, 100);
    const second = await github.listRuns(credentials, repo, 100);
    expect(second).toEqual(first);
    expect(seen).toEqual([null, '"gh1"']);
  });
});

describe('github pull requests', () => {
  const repo = { id: 'o/r', fullName: 'o/r' };
  const credentials = { baseUrl: 'https://api.github.com', token: 't' };
  const pull = (n: number, over: Record<string, unknown> = {}) => ({
    number: n, title: `PR ${n}`, user: { login: 'ada' }, head: { ref: `feat/${n}`, sha: `sha${n}` }, base: { ref: 'main' }, draft: false,
    created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', html_url: `https://github.com/o/r/pull/${n}`, requested_reviewers: [], ...over,
  });
  /** Answers by the end of the address. */
  const fake = (answers: Record<string, unknown>) => {
    const asked: string[] = [];
    const provider = createGithubProvider({
      fetch: async (url) => {
        asked.push(String(url));
        const hit = Object.entries(answers).find(([tail]) => String(url).includes(tail));
        if (!hit) return new Response('no', { status: 404 });
        return hit[1] instanceof Response ? hit[1] : json(hit[1]);
      },
    });
    return { provider, asked };
  };
  const checks = (...runs: [string, string | null][]) => ({ check_runs: runs.map(([status, conclusion]) => ({ status, conclusion })) });
  const review = (login: string, state: string) => ({ user: { login }, state });

  it('reads the open pull requests with who, which branches, and the address', async () => {
    const { provider, asked } = fake({ '/pulls?state=open': [pull(7)], '/commits/sha7/check-runs': checks(), '/pulls/7/reviews': [] });
    const [first] = await provider.listPullRequests(credentials, repo, 20);
    expect(first).toEqual({
      id: '7', repoId: 'o/r', repoName: 'o/r', provider: 'github', number: 7, title: 'PR 7', author: 'ada', branch: 'feat/7', base: 'main', draft: false,
      createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z', url: 'https://github.com/o/r/pull/7', checks: 'none', review: 'none',
    });
    expect(asked[0]).toContain('per_page=20');
  });

  it.each([
    ['all passed', checks(['completed', 'success'], ['completed', 'skipped'], ['completed', 'neutral']), 'passing'],
    ['one failed', checks(['completed', 'success'], ['completed', 'failure']), 'failing'],
    ['one timed out', checks(['completed', 'timed_out']), 'failing'],
    ['one is still going', checks(['completed', 'success'], ['in_progress', null]), 'pending'],
    ['one failed and one is going', checks(['in_progress', null], ['completed', 'failure']), 'failing'],
    ['one is queued', checks(['queued', null]), 'pending'],
    ['there are none', checks(), 'none'],
  ])('summarises checks when %s', async (_name, answer, expected) => {
    const { provider } = fake({ '/pulls?state=open': [pull(1)], '/check-runs': answer, '/reviews': [] });
    expect((await provider.listPullRequests(credentials, repo, 20))[0].checks).toBe(expected);
  });

  it.each([
    ['an approval', [review('bob', 'APPROVED')], [], 'approved'],
    ['a request for changes beats an approval', [review('bob', 'APPROVED'), review('cy', 'CHANGES_REQUESTED')], [], 'changes-requested'],
    ['a person changes their mind: the latest review of each person counts', [review('bob', 'CHANGES_REQUESTED'), review('bob', 'APPROVED')], [], 'approved'],
    ['comments alone say nothing', [review('bob', 'COMMENTED')], [], 'none'],
    ['a review still being written says nothing', [review('bob', 'PENDING')], [], 'none'],
    ['a dismissed review no longer counts', [review('bob', 'APPROVED'), review('bob', 'DISMISSED')], [], 'none'],
    ['someone is asked to review', [], [{ login: 'bob' }], 'review-required'],
    ['no reviews and nobody asked', [], [], 'none'],
  ])('reads the review state from %s', async (_name, reviews, requested, expected) => {
    const { provider } = fake({ '/pulls?state=open': [pull(1, { requested_reviewers: requested })], '/check-runs': checks(), '/reviews': reviews });
    expect((await provider.listPullRequests(credentials, repo, 20))[0].review).toBe(expected);
  });

  it('marks a draft', async () => {
    const { provider } = fake({ '/pulls?state=open': [pull(1, { draft: true })], '/check-runs': checks(), '/reviews': [] });
    expect((await provider.listPullRequests(credentials, repo, 20))[0].draft).toBe(true);
  });

  it('still lists the pull request when its checks or reviews cannot be read', async () => {
    const { provider } = fake({ '/pulls?state=open': [pull(1)], '/check-runs': new Response('no', { status: 500 }), '/reviews': new Response('no', { status: 500 }) });
    const [first] = await provider.listPullRequests(credentials, repo, 20);
    expect([first.number, first.checks, first.review]).toEqual([1, 'none', 'none']);
  });

  it('fails when the list itself cannot be read, so the page can say so', async () => {
    const { provider } = fake({ '/pulls?state=open': new Response('no', { status: 403 }) });
    await expect(provider.listPullRequests(credentials, repo, 20)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('reads a pull request whose author was deleted', async () => {
    const { provider } = fake({ '/pulls?state=open': [pull(1, { user: null })], '/check-runs': checks(), '/reviews': [] });
    expect((await provider.listPullRequests(credentials, repo, 20))[0].author).toBe('');
  });
});

describe('gitlab merge requests', () => {
  const repo = { id: '7', fullName: 'g/p' };
  const credentials = { baseUrl: 'https://gitlab.com', token: 't' };
  const mr = (iid: number, over: Record<string, unknown> = {}) => ({
    iid, title: `MR ${iid}`, author: { username: 'ada' }, source_branch: `feat/${iid}`, target_branch: 'main', draft: false,
    created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', web_url: `https://gitlab.com/g/p/-/merge_requests/${iid}`, detailed_merge_status: 'mergeable', head_pipeline: null, ...over,
  });
  const provider = (list: unknown) => ({ provider: createGitlabProvider({ fetch: async () => json(list) }) });

  it('reads the open merge requests', async () => {
    const [first] = await provider([mr(3)]).provider.listPullRequests(credentials, repo, 20);
    expect(first).toEqual({
      id: '3', repoId: '7', repoName: 'g/p', provider: 'gitlab', number: 3, title: 'MR 3', author: 'ada', branch: 'feat/3', base: 'main', draft: false,
      createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z', url: 'https://gitlab.com/g/p/-/merge_requests/3', checks: 'none', review: 'none',
    });
  });

  it.each([
    ['success', 'passing'], ['failed', 'failing'], ['canceled', 'failing'], ['running', 'pending'], ['pending', 'pending'], ['created', 'pending'],
    ['manual', 'pending'], ['skipped', 'none'], ['something new', 'none'],
  ])('reads a pipeline that is %s as %s', async (status, expected) => {
    expect((await provider([mr(1, { head_pipeline: { status } })]).provider.listPullRequests(credentials, repo, 20))[0].checks).toBe(expected);
  });

  it.each([
    ['ci_still_running', 'pending', 'none'],
    ['ci_must_pass', 'failing', 'none'],
    ['not_approved', 'none', 'review-required'],
    ['requested_changes', 'none', 'changes-requested'],
    ['mergeable', 'none', 'none'],
  ])('falls back to the merge status %s when there is no pipeline', async (detailed, checks, review) => {
    const [first] = await provider([mr(1, { detailed_merge_status: detailed })]).provider.listPullRequests(credentials, repo, 20);
    expect([first.checks, first.review]).toEqual([checks, review]);
  });

  it('marks a draft, however this GitLab words it', async () => {
    expect((await provider([mr(1, { draft: true })]).provider.listPullRequests(credentials, repo, 20))[0].draft).toBe(true);
    expect((await provider([mr(1, { work_in_progress: true })]).provider.listPullRequests(credentials, repo, 20))[0].draft).toBe(true);
  });
});

describe('finding version files in a repository', () => {
  const repo = { id: 'o/r', fullName: 'o/r' };
  it('github: reads the whole tree in one request and keeps the version files', async () => {
    const asked: string[] = [];
    const github = createGithubProvider({
      fetch: async (url) => {
        asked.push(String(url));
        return json({ truncated: false, tree: [{ type: 'blob', path: 'README.md' }, { type: 'blob', path: 'app/package.json' }, { type: 'tree', path: 'app' }, { type: 'blob', path: 'node_modules/x/package.json' }] });
      },
    });
    expect(await github.findVersionFiles({ baseUrl: 'https://api.github.com', token: 't' }, repo, 'abc')).toEqual(['app/package.json']);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('/repos/o/r/git/trees/abc?recursive=1');
  });
  it('github: a repository that cannot be read gives an error, so it is tried again later', async () => {
    const github = createGithubProvider({ fetch: async () => new Response('no', { status: 500 }) });
    await expect(github.findVersionFiles({ baseUrl: 'https://api.github.com', token: 't' }, repo, 'abc')).rejects.toBeInstanceOf(ProviderError);
  });
  it('github: a commit it does not know has no files', async () => {
    const github = createGithubProvider({ fetch: async () => new Response('no', { status: 404 }) });
    expect(await github.findVersionFiles({ baseUrl: 'https://api.github.com', token: 't' }, { id: 'o/r', fullName: 'o/r' }, 'abc')).toEqual([]);
  });
  it('gitlab: lists the tree of the commit and keeps the version files', async () => {
    const asked: string[] = [];
    const gitlab = createGitlabProvider({
      fetch: async (url) => {
        asked.push(String(url));
        return json([{ type: 'blob', path: 'service/pom.xml' }, { type: 'tree', path: 'service' }, { type: 'blob', path: 'docs/guide.md' }]);
      },
    });
    expect(await gitlab.findVersionFiles({ baseUrl: 'https://gitlab.com', token: 't' }, { id: '7', fullName: 'g/p' }, 'abc')).toEqual(['service/pom.xml']);
    expect(asked[0]).toContain('/projects/7/repository/tree?recursive=true');
    expect(asked[0]).toContain('ref=abc');
  });
});

describe('listing branches', () => {
  const github = { baseUrl: 'https://api.github.com', token: 'ghp-x' };
  const gitlab = { baseUrl: 'https://gitlab.com', token: 'glpat-x' };
  const ghRepo = { id: 'o/r', fullName: 'o/r' };
  const glRepo = { id: '7', fullName: 'g/p' };

  it('github lists branches with the token and follows next links up to the limit', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const provider = createGithubProvider({
      fetch: async (url, init) => {
        seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
        return seen.length === 1
          ? json([{ name: 'main', commit: { sha: 'a1' }, protected: true }], { headers: { link: '<https://api.github.com/page2>; rel="next"' } })
          : json([{ name: 'feat/x', commit: { sha: 'b2' }, protected: false }]);
      },
    });
    expect(await provider.listBranches(github, ghRepo, 5)).toEqual([
      { name: 'main', sha: 'a1', protected: true, commit: null },
      { name: 'feat/x', sha: 'b2', protected: false, commit: null },
    ]);
    expect(seen[0]).toEqual({ url: 'https://api.github.com/repos/o/r/branches?per_page=100', auth: 'Bearer ghp-x' });
    expect(seen).toHaveLength(2);
  });

  it('github reads one branch with its commit, and encodes the name', async () => {
    const seen: string[] = [];
    const provider = createGithubProvider({
      fetch: async (url) => (seen.push(String(url)), json({ name: 'feat/a b', protected: false, commit: { sha: 'c3', commit: { message: 'Add a thing\n\nlong body', author: { name: 'Ada', date: '2026-12-01T10:00:00Z' } } } })),
    });
    expect(await provider.getBranch(github, ghRepo, 'feat/a b')).toEqual({ name: 'feat/a b', sha: 'c3', protected: false, commit: { author: 'Ada', subject: 'Add a thing', committedAt: '2026-12-01T10:00:00Z' } });
    expect(seen).toEqual(['https://api.github.com/repos/o/r/branches/feat%2Fa%20b']);
  });

  it('github gives null for a branch or a commit it does not know', async () => {
    const provider = createGithubProvider({ fetch: async () => new Response('no', { status: 404 }) });
    expect(await provider.getBranch(github, ghRepo, 'gone')).toBeNull();
    expect(await provider.getCommit(github, ghRepo, 'abc')).toBeNull();
  });

  it('github still reports a failure that is not "not found"', async () => {
    const provider = createGithubProvider({ fetch: async () => new Response('no', { status: 429 }) });
    await expect(provider.getBranch(github, ghRepo, 'main')).rejects.toMatchObject({ code: 'rate-limited' });
  });

  it('github reads a commit by its sha', async () => {
    const seen: string[] = [];
    const provider = createGithubProvider({ fetch: async (url) => (seen.push(String(url)), json({ sha: 'c3', commit: { message: 'Fix it', author: { name: 'Bob', date: '2026-12-02T10:00:00Z' } } })) });
    expect(await provider.getCommit(github, ghRepo, 'c3')).toEqual({ author: 'Bob', subject: 'Fix it', committedAt: '2026-12-02T10:00:00Z' });
    expect(seen).toEqual(['https://api.github.com/repos/o/r/commits/c3']);
  });

  it('github counts how far a branch is ahead of and behind another, by commit', async () => {
    const seen: string[] = [];
    const provider = createGithubProvider({ fetch: async (url) => (seen.push(String(url)), json({ ahead_by: 3, behind_by: 1, commits: [] })) });
    expect(await provider.compare(github, ghRepo, 'base1', 'head2')).toEqual({ ahead: 3, behind: 1 });
    expect(seen).toEqual(['https://api.github.com/repos/o/r/compare/base1...head2?per_page=1']);
    const missing = createGithubProvider({ fetch: async () => new Response('no', { status: 404 }) });
    expect(await missing.compare(github, ghRepo, 'a', 'b')).toBeNull();
  });

  it('gitlab lists branches with their commit in one request', async () => {
    const seen: string[] = [];
    const provider = createGitlabProvider({
      fetch: async (url) => (seen.push(String(url)), json([{ name: 'main', protected: true, commit: { id: 'a1', author_name: 'Ada', title: 'Start', committed_date: '2026-12-01T10:00:00Z' } }])),
    });
    expect(await provider.listBranches(gitlab, glRepo, 10)).toEqual([{ name: 'main', sha: 'a1', protected: true, commit: { author: 'Ada', subject: 'Start', committedAt: '2026-12-01T10:00:00Z' } }]);
    expect(seen).toEqual(['https://gitlab.com/api/v4/projects/7/repository/branches?per_page=100']);
  });

  it('gitlab reads one branch and one commit, and encodes the branch name', async () => {
    const seen: string[] = [];
    const provider = createGitlabProvider({
      fetch: async (url) => {
        seen.push(String(url));
        return String(url).includes('/branches/')
          ? json({ name: 'feat/x', protected: false, commit: { id: 'b2', author_name: 'Bob', title: 'Work', committed_date: '2026-12-02T10:00:00Z' } })
          : json({ id: 'b2', author_name: 'Bob', title: 'Work', committed_date: '2026-12-02T10:00:00Z' });
      },
    });
    expect(await provider.getBranch(gitlab, glRepo, 'feat/x')).toMatchObject({ name: 'feat/x', sha: 'b2' });
    expect(await provider.getCommit(gitlab, glRepo, 'b2')).toEqual({ author: 'Bob', subject: 'Work', committedAt: '2026-12-02T10:00:00Z' });
    expect(seen).toEqual(['https://gitlab.com/api/v4/projects/7/repository/branches/feat%2Fx', 'https://gitlab.com/api/v4/projects/7/repository/commits/b2']);
  });

  it('gitlab counts ahead and behind with two compares of commit lists', async () => {
    const seen: string[] = [];
    const provider = createGitlabProvider({
      fetch: async (url) => (seen.push(String(url)), json({ commits: String(url).includes('from=head2') ? [{}] : [{}, {}] })),
    });
    expect(await provider.compare(gitlab, glRepo, 'base1', 'head2')).toEqual({ ahead: 2, behind: 1 });
    expect(seen).toEqual(['https://gitlab.com/api/v4/projects/7/repository/compare?from=base1&to=head2', 'https://gitlab.com/api/v4/projects/7/repository/compare?from=head2&to=base1']);
    const missing = createGitlabProvider({ fetch: async () => new Response('no', { status: 404 }) });
    expect(await missing.compare(gitlab, glRepo, 'a', 'b')).toBeNull();
  });
});
