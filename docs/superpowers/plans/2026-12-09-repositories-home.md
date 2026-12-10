# Repositories home page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline, as the user asked for no subagents) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Repositories the home page: every watched repository as an expandable row, listing all its branches with version, latest run, last commit, open PR/MR and ahead/behind the default branch.

**Architecture:** Four new `Provider` calls (`listBranches`, `getBranch`, `getCommit`, `compare`) feed a new `Service.branches()` that joins them with the version cache (keyed by commit), the run cache and the pull request cache already held for watched repositories. One new route `GET /api/branches`. The web gets a new home page that loads each repository's default branch up front and the rest on expand. Activity moves to `/activity`; the old watch-picker page becomes `WatchRepositories` at `/settings/repositories`.

**Tech Stack:** TypeScript, Fastify 5, React 18 + react-router, vitest (node and jsdom), React Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-09-repositories-home-design.md`

## Global Constraints

- TDD: every behaviour has a test seen failing first. Run `npm test`, `npm run typecheck`, `npm run build` before reporting.
- A token never leaves the server: nothing new in `shared/` or the web holds one.
- Sentence-case UI copy, no ampersands, no "successfully"/"please"; the Console theme (existing tokens and classes in `web/src/app.css`); no new dependency.
- A branch row never shows a guessed value: unknown version, ahead/behind, commit or run is `null` and shown as a dash.
- At most 100 branches per repository (`BRANCHES_PER_REPO = 100`); `truncated` says when there were more.
- Never print a token. Never commit `.claude/`. Do not commit or push: the user approves that at the end.

## Review Focus

- A repository whose default branch is past the 100-branch cap still appears first in the list.
- A repository with no version file shows dashes for every branch and makes no per-branch version requests.
- A provider failure on one branch's commit, version or compare leaves only that field `null`; the list still returns.
- Branch names with slashes, dots and unicode survive the web address, the API query and the provider URLs.
- Two repositories with the same name under different accounts do not share expanded state or caches.
- A repository that is not watched, or an unknown account, answers 404 from `/api/branches`, not a crash.

---

### Task 1: Shared types and provider branch calls

**Files:**
- Modify: `shared/types.ts` (add `BranchRun`, `BranchPull`, `BranchInfo`, `RepoBranches`)
- Modify: `server/providers/types.ts` (add `CommitBrief`, `BranchBase`; four `Provider` methods)
- Modify: `server/providers/github.ts`, `server/providers/gitlab.ts`
- Modify: `tests/server/helpers.ts` (fake provider implements the four calls)
- Test: `tests/server/providers.test.ts`

**Interfaces:**
- Produces, in `shared/types.ts`:
  - `BranchRun { id: string; workflow: string; status: RunStatus; createdAt: string; url: string }`
  - `BranchPull { number: number; title: string; url: string; draft: boolean; checks: ChecksState; review: ReviewState }`
  - `BranchInfo { name: string; sha: string; isDefault: boolean; protected: boolean; committedAt: string | null; author: string | null; subject: string | null; version: string | null; ahead: number | null; behind: number | null; run: BranchRun | null; pull: BranchPull | null }`
  - `RepoBranches { accountId: string; repoId: string; repoName: string; defaultBranch: string; branches: BranchInfo[]; truncated: boolean; complete: boolean }` (`complete` is true when every branch was asked for, false for the default-branch-only answer)
- Produces, in `server/providers/types.ts`:
  - `CommitBrief { author: string; subject: string; committedAt: string | null }`
  - `BranchBase { name: string; sha: string; protected: boolean; commit: CommitBrief | null }`
  - `Provider.listBranches(credentials, repo: RepoRef, limit: number): Promise<BranchBase[]>`
  - `Provider.getBranch(credentials, repo: RepoRef, name: string): Promise<BranchBase | null>` (null when 404)
  - `Provider.getCommit(credentials, repo: RepoRef, sha: string): Promise<CommitBrief | null>` (null when 404)
  - `Provider.compare(credentials, repo: RepoRef, base: string, head: string): Promise<{ ahead: number; behind: number } | null>` (`base`/`head` are commit SHAs; null when 404)
- Fake provider script gains `branches?: Record<string, BranchBase[] | ProviderError>` (by repo id), `commits?: Record<string, CommitBrief | ProviderError>` (by sha), `compares?: Record<string, { ahead: number; behind: number } | ProviderError>` (key `"base...head"`), and `calls.listBranches`, `calls.getBranch`, `calls.getCommit`, `calls.compare` counters.

- [ ] **Step 1: Write failing provider tests** in `tests/server/providers.test.ts`, one `describe('listing branches')` block using the file's existing fake-fetch style:
  - github `listBranches` calls `{base}/repos/o/r/branches?per_page=100` with the bearer token, follows `next` links until `limit`, returns `{name, sha, protected, commit: null}`.
  - github `getBranch` calls `/repos/o/r/branches/<encoded name>` (a name `feat/a b` is encoded `feat%2Fa%20b`) and returns the commit brief: `author` = `commit.author.name`, `subject` = first line of `commit.message`, `committedAt` = `commit.author.date`; 404 gives `null`.
  - github `getCommit` calls `/repos/o/r/commits/<sha>` and maps the same fields; 404 gives `null`.
  - github `compare` calls `/repos/o/r/compare/<base>...<head>?per_page=1` and returns `{ ahead: ahead_by, behind: behind_by }`; 404 gives `null`.
  - gitlab `listBranches` calls `{base}/api/v4/projects/7/repository/branches?per_page=100`, maps `commit.author_name`, `commit.title`, `commit.committed_date`, `protected`.
  - gitlab `getBranch` calls `.../repository/branches/<encoded name>`; `getCommit` calls `.../repository/commits/<sha>`.
  - gitlab `compare` makes two calls, `.../repository/compare?from=<base>&to=<head>` (ahead = `commits.length`) and `from=<head>&to=<base>` (behind = `commits.length`).
- [ ] **Step 2: Run** `npx vitest run tests/server/providers.test.ts` — Expected: FAIL (`listBranches is not a function`).
- [ ] **Step 3: Implement** the types and the four methods per provider. Reuse `getPaged`, `getJson` and the `{ ...http, cache: credentials.cache }` option only on `listBranches`; catch `ProviderError` with `code === 'not-found'` in `getBranch`, `getCommit`, `compare` and return `null` (rethrow others). Update `fakeProvider` in `tests/server/helpers.ts` per the Interfaces block.
- [ ] **Step 4: Run** `npx vitest run tests/server/providers.test.ts` and `npm run typecheck` — Expected: PASS, no type errors.

### Task 2: Service branches and the API route

**Files:**
- Modify: `server/service.ts` (add `branches`, a `pullsOf` helper extracted from `pullRequests`, caches for commits and compares)
- Modify: `server/app.ts` (route)
- Test: `tests/server/service.test.ts`, `tests/server/app.test.ts`

**Interfaces:**
- Consumes: Task 1's `Provider` calls and `RepoBranches`/`BranchInfo`.
- Produces: `Service.branches(accountId: string, repoId: string, options: { all: boolean; refresh?: boolean }): Promise<RepoBranches>`; route `GET /api/branches?account=&repo=&all=1&refresh=1`; constants `BRANCHES_PER_REPO = 100`, `BRANCH_BATCH = 5`, `COMMITS_KEPT = 5000`, `COMPARES_KEPT = 5000`.

- [ ] **Step 1: Write failing service tests** (extend `tests/server/service.test.ts` with a `describe('branches')`; use `fakeProvider` scripts, a watched repo `o/r` with default branch `main`):
  - `all: false` returns one branch (the default) with `complete: false`, `isDefault: true`, its `version` read from the pom at its sha, `committedAt/author/subject` from `getBranch`, `ahead/behind: null`; makes no `listBranches` call.
  - `all: true` returns every branch with `complete: true`; the default branch is first, then newest commit first, ties by name.
  - The default branch outside the first 100 listed is fetched with `getBranch` and still comes first; more than 100 listed sets `truncated: true` and returns exactly 100.
  - Versions: the default branch is read thoroughly once; other branches ask only for the file the default branch's version came from; a repository whose default branch has no version file makes no `fileAt` calls for other branches and every `version` is `null`.
  - A second call with an unchanged sha makes no new `fileAt`, `getCommit` or `compare` call (cache by sha); a `refresh` still re-lists branches.
  - Commit details come from the list when it has them (gitlab), else from `getCommit`; a `getCommit` that throws leaves `author/subject/committedAt` `null` and the rest intact.
  - `ahead/behind` from `compare(defaultSha, sha)`; a branch at the default's sha is `0/0` with no `compare` call; a throwing `compare` leaves both `null`.
  - `run` is the newest run whose `branch` equals the name (any workflow); `pull` is the newest-updated open pull request whose `branch` equals the name; a throwing `listRuns` or `listPullRequests` leaves them `null`.
  - A repository that is not watched throws `ServiceError` status 404; an unknown account throws as `entry()` does.
  - Provider failures of `listBranches` become `ServiceError` 400 with the provider's words (via `this.call`).
- [ ] **Step 2: Write failing route tests** in `tests/server/app.test.ts`: `GET /api/branches?account=..&repo=..` returns 200 JSON; `all=1` passes `all: true`; a missing `account` or `repo` is a 400; unwatched is 404.
- [ ] **Step 3: Run** `npx vitest run tests/server` — Expected: FAIL.
- [ ] **Step 4: Implement** `Service.branches` and the route. Extract the body of `pullRequests`' per-repo fetch into `private async pullsOf(entry, job, refresh): Promise<PullRequest[]>` and reuse it. Build `BranchInfo` per branch with a small `inBatches(items, BRANCH_BATCH, fn)` helper; version via `learnVersions(entry, ref, [defaultSha])` first, then `learnVersion(entry, ref, sha, false)` for the rest only when `this.sources.get(rk)?.source` is non-null, stopping on `false`. Cache `getCommit` results in `commits` (key `account\0repo\0sha`) and compares in `compares` (key `account\0repo\0base\0head`), both bounded like `versions`. Route: zod `{ account: string, repo: string, all: string?, refresh: string? }`; `ServiceError` mapping already exists in `app.ts`.
- [ ] **Step 5: Run** `npx vitest run tests/server` and `npm run typecheck` — Expected: PASS.

### Task 3: Activity moves to /activity; watch picker renamed

**Files:**
- Modify: `web/src/App.tsx` (routes), `web/src/components/Shell.tsx` (nav, brand link), `web/src/lib/links.ts` (`workflowPath` to `/activity?...`), `web/src/pages/RunPage.tsx` (back link), `web/src/pages/Activity.tsx` and `web/src/pages/Pulls.tsx` and `web/src/components/AccountMenu.tsx` (any link or navigation that meant Activity at `/`)
- Rename: `web/src/pages/Repositories.tsx` to `web/src/pages/WatchRepositories.tsx`, export `WatchRepositories`; update its importers (`App.tsx`, `tests/web/pages.test.tsx`, any other test)
- Note: until Task 4 adds the new page, `/` keeps rendering `Activity` as well as `/activity`; Task 4 points `/` at the new page.
- Test: `tests/web/filters.test.tsx`, `tests/web/version.test.tsx`, `tests/web/accountmenu.test.tsx`, `tests/web/notifications.test.tsx`, `tests/web/pages.test.tsx`

**Interfaces:**
- Produces: `workflowPath(row)` returns `/activity?view=runs&account=…&repo=…&workflow=…`; Activity mounted at `/activity`; `WatchRepositories` component with the same props-free signature `Repositories` had; Shell nav order Repositories (`/`, `end`), Activity (`/activity`), Pull requests, Git; the brand link's `aria-label` is `ZT Pilot, repositories`.

- [ ] **Step 1: Find every place that assumes Activity is `/`**: `grep -rnE "to=\"/\"|'/\?|\"/\?|\`/\?|navigate\('/'|path=\"/\"" web/src tests/web electron` and the notification click paths in `web/src/notifications.ts`; list them in the ledger.
- [ ] **Step 2: Write failing tests**: `workflowPath` begins `/activity?view=runs`; Shell renders the four tabs in order with the right `href`s and `Activity` active at `/activity`; the existing tests that mount `Activity` at `/` mount it at `/activity` (update their `initialEntries`); a notification click opens a `/activity…` or `/run…` path, never `/`.
- [ ] **Step 3: Run** `npx vitest run tests/web` — Expected: FAIL on the new/updated expectations.
- [ ] **Step 4: Implement** the renames, route change (`/activity` → `Activity`, `/` stays `Activity` until Task 4), nav and link updates.
- [ ] **Step 5: Run** `npx vitest run tests/web` and `npm run typecheck` — Expected: PASS.

### Task 4: The Repositories home page

**Files:**
- Modify: `web/src/api.ts` (`branches`), `web/src/App.tsx` (`/` → `Repositories`), `web/src/app.css` (rows and branch table styles)
- Create: `web/src/pages/Repositories.tsx` (new home page), `web/src/components/BranchTable.tsx`
- Test: `tests/web/repositories.test.tsx`, `tests/web/api.test.ts`

**Interfaces:**
- Consumes: `api.repos(accountId)`, `RepoBranches` from Task 1, the route from Task 2.
- Produces: `api.branches(account: string, repo: string, options?: { all?: boolean; refresh?: boolean }): Promise<RepoBranches>`; `Repositories()` page; `BranchTable({ branches, accounts?, now })`. Address params: `open` (repeatable, `accountId` + `\u0000`-free key `"<accountId>:<repoId>"`), `q` search.

- [ ] **Step 1: Write failing tests** in `tests/web/repositories.test.tsx` (jsdom, `fakeApi` style from `pages.test.tsx`, `MemoryRouter`):
  - Shows one collapsed row per watched repository (unwatched are absent), each with default branch, its version and newest run status, from `api.branches(account, repo)`; makes no `all: true` call until expanded.
  - Skeleton rows while loading; one repository's error shows an `ErrorBlock` with Retry and does not hide the others.
  - Expanding a row calls `api.branches(account, repo, { all: true })` once and lists each branch with version (dash when `null`), run status linking to `/run?…`, commit author, subject and age, pull request link with its review and checks words, `+ahead / −behind` (dash when `null`, "default" for the default branch); collapsing hides them; the row's `aria-expanded` follows.
  - "Expand all" expands every row and loads each; "Collapse all" closes them; `truncated` shows "Showing the newest 100 branches".
  - Search matches a repository name or a branch name (the latter expands that repository and filters its branches).
  - Expanded rows are kept in the address (`?open=`) so a reload restores them; two accounts with the same repo name are distinct.
  - No watched repositories shows "No repository is watched yet" with a link to `/settings/repositories`; no accounts links to `/settings/accounts`.
  - Branch names with `/`, `#`, `%` and unicode are passed to the API unchanged and shown as text.
- [ ] **Step 2: Write failing `tests/web/api.test.ts` case**: `api.branches('a', 'o/r', { all: true, refresh: true })` fetches `/api/branches?account=a&repo=o%2Fr&all=1&refresh=1`.
- [ ] **Step 3: Run** `npx vitest run tests/web/repositories.test.tsx tests/web/api.test.ts` — Expected: FAIL.
- [ ] **Step 4: Implement** the page and table following the existing `Picker`/`States`/`Readings`/`VersionCell`/`StatusChip` components and `formatAgo`; load watched repos per account with `api.repos`, then default branches with a small client-side concurrency limit of 4. Point `/` at it in `App.tsx`. Add CSS in the existing token style (no new colors).
- [ ] **Step 5: Run** `npx vitest run tests/web` and `npm run typecheck` — Expected: PASS.

### Task 5: Verification, docs, and a look at it running

**Files:**
- Modify: `CHANGELOG.md` (`[Unreleased]`), `README.md` if it describes the pages
- Test: whole suite

- [ ] **Step 1: Run** `npm test`, `npm run typecheck`, `npm run build` — Expected: all pass, build succeeds.
- [ ] **Step 2: Run** `npm run desktop:smoke` — Expected: `SMOKE OK`.
- [ ] **Step 3: Add** a dated-less `[Unreleased]` entry in `CHANGELOG.md`: Repositories is the home page and lists every branch with its version, last commit, run, pull request and ahead/behind; Activity moved to its own tab.
- [ ] **Step 4: Look at the page running** against the demo server in the built-in browser (demo launch config as in earlier sessions, restored afterwards): collapsed rows, expand, expand all, narrow width, light and dark theme; check the console and network for errors.
- [ ] **Step 5: Do not commit.** Report what changed and what is unverified; the user approves the commit, push and pull request.
