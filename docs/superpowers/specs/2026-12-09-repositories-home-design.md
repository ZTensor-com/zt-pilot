# Repositories as the home page, with every branch and its version

Status: awaiting approval 2026-12-09. Nothing here is built yet.

## Intent

You open ZT Pilot to answer "what is in each of my repositories, and what version is it at", not to read a stream of runs. Today the home page is Activity (runs), and Repositories is a settings page that lists only each repository's default branch. A branch that has never had a run is invisible anywhere in the app.

Make Repositories the first page. It lists every watched repository, and each one opens to show all of its branches, each with its version.

## Goals

- `/` is Repositories. Activity moves to `/activity` and stays the second tab.
- One row per watched repository, collapsed: name, default branch, the default branch's version, last push, and the state of its newest run.
- Expanding a row lists every branch (up to 100) with: version, latest run status (and a link to the run), last commit (author, subject, age), open pull or merge request (and its review and checks state), and commits ahead of and behind the default branch.
- An "Expand all" control, and a search that matches a repository or a branch name.
- Works the same for GitHub and GitLab accounts, including self-hosted.

## Non-goals

- Listing repositories that are not watched. Picking what to watch stays in Settings, Repositories.
- Creating, deleting or merging branches (the Git section does branch work on local clones).
- A second API for GitHub only (GraphQL). It would cut requests, but it doubles the provider code and tests. A later optimization if the request count proves to be a problem.

## Anti-goals

- A page that burns the API rate limit: opening it with many repositories must not make a request per branch for every repository.
- A branch row that shows a wrong version. When the version cannot be read the row says so with a dash, never a guess or the default branch's version.
- Slow first paint: the page shows repository rows at once from data it already has.

## Decided (from your answers)

- Layout: expandable repository rows.
- Which repositories: only watched ones.
- Loading: the default branch of every repository up front, all other branches when a repository is expanded (or "Expand all" is pressed).
- Branch columns: latest run status, last commit, open pull request, ahead and behind the default branch.

## Approaches considered

1. REST per branch, cached by commit (chosen). One branch-list request per repository, then per branch: its commit, its version, and its ahead and behind. A commit never changes, so a result keyed by SHA is kept forever; branch lists use ETags where the provider supports them, so a refresh of an unchanged repository costs nothing. Runs and pull requests are not new requests: the app already reads them for watched repositories. Works identically on both providers and reuses the existing version cache and `Provider` interface. Cost: a cold expand of a repository with N branches is about 3N requests, kept in check with a concurrency limit and the 100-branch cap.
2. GraphQL for GitHub, REST for GitLab. Fewer requests on GitHub (one per repository), but two code paths, and GitLab has no equivalent. Rejected for now.
3. Load everything for every repository on page open. Simplest, but a cold load of 40 repositories could be over a thousand requests. Rejected by your loading answer.

## Design

Server:

- `Provider.listBranches(credentials, repo, limit): BranchBase[]` (name, sha, protected, and the last commit's author, subject and date where the list gives them). GitHub reads `repos/{r}/branches`; GitLab reads `projects/{id}/repository/branches`, which includes the commit.
- `Provider.compare(credentials, repo, base, head): { ahead, behind } | null`.
- `Service.branches(accountId, repoId, refresh)` returns `RepoBranches { defaultBranch, branches: BranchInfo[], truncated }`. It fills `version` with the existing `learnVersion` (sha-keyed cache, known source file first), `run` from the newest run on that branch in the watched-run cache, and `pull` from the open pull requests of the repository. `ahead` and `behind` are null for the default branch and when a compare fails. A failed detail leaves that field null and never fails the whole list.
- `GET /api/branches?account=&repo=&refresh=`; same error and problem handling as `/api/activity`.
- A summary for the collapsed rows: `Service.repoSummaries()` gives each watched repository its default branch's version, newest run and last push from data the app already holds, plus one `getBranch` call per repository on a cold start (cached by SHA afterwards).

Shared types: `BranchInfo` (name, sha, isDefault, protected, committedAt, author, subject, version, ahead, behind, run, pull) and `RepoBranches`, in `shared/types.ts`.

Web:

- `web/src/pages/Repositories.tsx` becomes the home page (the watch-picker table moves to `web/src/pages/WatchRepositories.tsx`, still at `/settings/repositories`, so nothing about choosing repositories changes).
- Nav: Repositories, Activity, Pull requests, Git. The brand link and the empty state point at `/`. Every link that meant "Activity at /" now points to `/activity`: `web/src/lib/links.ts`, the back link in `RunPage.tsx`, notification click paths, the account-scope notes in Activity and Pulls.
- Empty state when nothing is watched: "No repository is watched yet" with a button to Settings, Repositories.
- Expanded state remembered in the address (`?open=`) so Back and a reload keep it.
- Branch loads show skeleton rows, and an error for one repository does not affect another (same `ErrorBlock` with Retry).

## Testing

Test-first, in the project's existing style: provider tests for `listBranches` and `compare` on both providers (pagination, 404, rate limit), service tests (cache by SHA, concurrency limit, failed detail leaves null, the 100 cap sets `truncated`, run and pull joined by branch name), route test, and web tests for collapsed rows, expand and collapse, Expand all, search, empty state, error and retry, and the moved links.

## Left to the builder

The concurrency limit and the exact cache sizes (follow the existing `VERSIONS_KEPT` and `VERSION_BATCH` style); column widths and wording within the Console theme; whether ahead and behind are fetched on expand or when the row scrolls into view.
