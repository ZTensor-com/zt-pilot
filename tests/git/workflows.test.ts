import { afterEach, describe, expect, it } from 'vitest';
import { evaluateWorkflows, globToRegExp, matchesFilter, pushPreview } from '../../server/git/workflows';
import { GitRepo } from '../../server/git/repo';
import { cleanup, commitFile, makeRepo, makeRepoWithOrigin, sh, write } from './helpers';

afterEach(cleanup);

describe('filter patterns', () => {
  it('* stops at a slash and ** does not', () => {
    expect(globToRegExp('feature/*').test('feature/x')).toBe(true);
    expect(globToRegExp('feature/*').test('feature/x/y')).toBe(false);
    expect(globToRegExp('feature/**').test('feature/x/y')).toBe(true);
    expect(globToRegExp('**/*.md').test('docs/a/b.md')).toBe(true);
    expect(globToRegExp('**/*.md').test('b.md')).toBe(true);
    expect(globToRegExp('v1.?').test('v1.2')).toBe(true);
    expect(globToRegExp('a.b').test('axb')).toBe(false);
  });
  it('a later ! pattern takes a match back', () => {
    expect(matchesFilter(['src/**', '!src/gen/**'], 'src/a.ts')).toBe(true);
    expect(matchesFilter(['src/**', '!src/gen/**'], 'src/gen/a.ts')).toBe(false);
  });
});

const facts = (over: Partial<{ branch: string; files: string[] | null; headMessage: string }> = {}) => ({ branch: 'main', files: ['src/a.ts'], headMessage: 'work', ...over });
const wf = (path: string, text: string) => ({ path, text });

describe('evaluateWorkflows', () => {
  it('starts a push workflow for a matching branch', () => {
    const { hits } = evaluateWorkflows([wf('.github/workflows/ci.yml', 'name: CI\non:\n  push:\n    branches: [main]\njobs: {}')], facts(), 'main');
    expect(hits).toMatchObject([{ name: 'CI', certainty: 'will', looksLikeDeploy: false, provider: 'github' }]);
  });
  it('does not start for another branch, an ignored branch, or tags only', () => {
    const only = 'on:\n  push:\n    branches: [release/*]\n';
    expect(evaluateWorkflows([wf('a.yml', only)], facts(), 'main').hits).toEqual([]);
    expect(evaluateWorkflows([wf('a.yml', 'on:\n  push:\n    branches-ignore: [main]\n')], facts(), 'main').hits).toEqual([]);
    expect(evaluateWorkflows([wf('a.yml', 'on:\n  push:\n    tags: ["v*"]\n')], facts(), 'main').hits).toEqual([]);
  });
  it('reads the short forms of on:', () => {
    expect(evaluateWorkflows([wf('a.yml', 'on: push\n')], facts(), 'main').hits).toHaveLength(1);
    expect(evaluateWorkflows([wf('a.yml', 'on: [push, pull_request]\n')], facts(), 'main').hits).toHaveLength(1);
    expect(evaluateWorkflows([wf('a.yml', 'on: workflow_dispatch\n')], facts(), 'main').hits).toEqual([]);
    expect(evaluateWorkflows([wf('a.yml', 'on:\n  schedule:\n    - cron: "0 0 * * *"\n')], facts(), 'main').hits).toEqual([]);
  });
  it('checks path filters against the changed files, and says "may" when it cannot', () => {
    const paths = 'on:\n  push:\n    paths: ["docs/**"]\n';
    expect(evaluateWorkflows([wf('a.yml', paths)], facts({ files: ['src/a.ts'] }), 'main').hits).toEqual([]);
    expect(evaluateWorkflows([wf('a.yml', paths)], facts({ files: ['docs/x.md'] }), 'main').hits[0].certainty).toBe('will');
    expect(evaluateWorkflows([wf('a.yml', paths)], facts({ files: null }), 'main').hits[0].certainty).toBe('may');
    const ignore = 'on:\n  push:\n    paths-ignore: ["**.md"]\n';
    expect(evaluateWorkflows([wf('a.yml', ignore)], facts({ files: ['README.md'] }), 'main').hits).toEqual([]);
    expect(evaluateWorkflows([wf('a.yml', ignore)], facts({ files: ['README.md', 'a.ts'] }), 'main').hits).toHaveLength(1);
  });
  it('marks anything that looks like a deploy or release, by name, file or environment', () => {
    expect(evaluateWorkflows([wf('.github/workflows/deploy.yml', 'on: push\n')], facts(), 'main').hits[0].looksLikeDeploy).toBe(true);
    expect(evaluateWorkflows([wf('a.yml', 'name: Publish to npm\non: push\n')], facts(), 'main').hits[0].looksLikeDeploy).toBe(true);
    expect(evaluateWorkflows([wf('a.yml', 'name: Build\non: push\njobs:\n  go:\n    environment: production\n')], facts(), 'main').hits[0].looksLikeDeploy).toBe(true);
    expect(evaluateWorkflows([wf('a.yml', 'name: Preproduction check\non: push\n')], facts(), 'main').hits[0].looksLikeDeploy).toBe(false);
  });
  it('lists a pull-request workflow as "may" off the default branch', () => {
    const hits = evaluateWorkflows([wf('a.yml', 'on: pull_request\n')], facts({ branch: 'feature' }), 'main').hits;
    expect(hits[0]).toMatchObject({ certainty: 'may' });
    expect(evaluateWorkflows([wf('a.yml', 'on: pull_request\n')], facts({ branch: 'main' }), 'main').hits).toEqual([]);
  });
  it('honours [skip ci] and survives broken YAML', () => {
    const skipped = evaluateWorkflows([wf('a.yml', 'on: push\n')], facts({ headMessage: 'docs [skip ci]' }), 'main');
    expect(skipped.hits).toEqual([]);
    expect(skipped.notes[0]).toMatch(/skip/);
    const broken = evaluateWorkflows([wf('a.yml', 'on: [\n'), wf('b.yml', 'on: push\n')], facts(), 'main');
    expect(broken.hits).toHaveLength(1);
    expect(broken.notes[0]).toMatch(/could not be read/);
  });
  it('treats a GitLab pipeline as certain without rules and as "may" with them', () => {
    expect(evaluateWorkflows([wf('.gitlab-ci.yml', 'test:\n  script: [echo]\n')], facts(), 'main').hits[0]).toMatchObject({ provider: 'gitlab', certainty: 'will' });
    const withRules = evaluateWorkflows([wf('.gitlab-ci.yml', 'deploy-prod:\n  script: [x]\n  rules:\n    - if: $CI_COMMIT_BRANCH == "main"\n')], facts(), 'main').hits[0];
    expect(withRules).toMatchObject({ certainty: 'may', looksLikeDeploy: true });
  });
});

describe('pushPreview', () => {
  it('lists the commits and files, and the workflows it would start', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    write(dir, '.github/workflows/deploy.yml', 'name: Deploy\non:\n  push:\n    branches: [main]\njobs: {}\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'add deploy');
    commitFile(dir, 'src/a.ts', 'x', 'second');
    const preview = await pushPreview(await GitRepo.open(dir));
    expect(preview).toMatchObject({ branch: 'main', remote: 'origin', upstream: 'origin/main', toDefaultBranch: true });
    expect(preview.commits.map((c) => c.subject)).toEqual(['second', 'add deploy']);
    expect(preview.files.sort()).toEqual(['.github/workflows/deploy.yml', 'src/a.ts']);
    expect(preview.workflows).toMatchObject([{ name: 'Deploy', looksLikeDeploy: true, certainty: 'will' }]);
  });
  it('says there is nothing to push when up to date', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    const preview = await pushPreview(await GitRepo.open(dir));
    expect(preview.commits).toEqual([]);
    expect(preview.notes.join(' ')).toMatch(/nothing new/);
  });
  it('previews a new branch against the remote and does not call it the default branch', async () => {
    const { repo: dir } = makeRepoWithOrigin();
    sh(dir, 'switch', '-q', '-c', 'feature');
    commitFile(dir, 'f.txt', 'f', 'feature work');
    const preview = await pushPreview(await GitRepo.open(dir));
    expect(preview).toMatchObject({ branch: 'feature', toDefaultBranch: false, upstream: null });
    expect(preview.commits.map((c) => c.subject)).toEqual(['feature work']);
    expect(preview.files).toEqual(['f.txt']);
  });
  it('works with no remote and with a detached head', async () => {
    const dir = makeRepo();
    const repo = await GitRepo.open(dir);
    expect((await pushPreview(repo)).remote).toBeNull();
    sh(dir, 'checkout', '-q', '--detach');
    expect((await pushPreview(repo)).notes[0]).toMatch(/detached/);
  });
});
