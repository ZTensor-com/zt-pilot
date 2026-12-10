# Changelog

All notable changes to ZT Pilot. The release workflow publishes the section for a version as that release's notes,
so a version needs its section here before its tag is pushed.

## [Unreleased]

### Added

- **Repositories is the home page.** It lists every repository you follow, and each opens to all of its branches (up to
  100) with the version at the branch's newest commit, its last commit, its newest run, its open pull request or merge
  request, and how many commits it is ahead of and behind the default branch. Each repository's default branch, version
  and newest run show at once; the other branches load when you open the repository, or press Expand all. What is open
  is kept in the address. Search finds a repository or a branch in the repositories that are open.

### Changed

- **Activity moved** to its own tab, at `/activity`. Choosing what to follow is still under Settings, Repositories.
- A GitHub token needs read-only Contents to read branches and commit messages (as it already did for versions).

## [0.2.2] - 2026-12-09

### Added

- **An account menu** replaces the Settings button: the picture at the right of the header. It chooses which account
  the app shows (all of them, or one, kept for next time, applied to Activity and Pull requests), and holds Add an
  account, Settings, Sign out and, in the desktop app, Quit ZT Pilot. The Account filter on the Activity page is gone,
  because the menu does that job.
- **Settings, About** shows the version that is running.
- An account with no picture, or whose picture does not load, gets a pattern drawn from its name, in the style GitHub uses,
  instead of a letter. It is the same every time and needs no network.

### Fixed

- The desktop app forgot its settings every time it was opened (theme, notifications, saved views), because it listened on
  a different port each launch and the page's saved settings belong to its address. It now uses the same port every time,
  and a free one if another program has it.
- Drop-down lists (branch, person, version, repository, account, saved views, and the ones in the Git section) opened
  in the wrong place, or on the wrong screen, on a second monitor in the desktop app. They are now drawn inside the
  window, work from the keyboard (arrows, Enter, Escape, type to jump) and look the same everywhere.
- Opening one workflow set its account, repository and name as filters, and the Workflows tab kept them, so only that
  workflow showed until Clear filters was pressed. The Workflows tab now shows every workflow again, keeping only the
  branch, person, version and search you chose yourself, and the workflow note has a "Show all workflows" button.

## [Unreleased]

## [0.2.1] - 2026-12-09

### Fixed

- The unsigned 0.2.0 installer opened as "ZT Pilot is damaged and can't be opened", because only one binary carried
  Electron's own signature and the rest of the app was not sealed. Unsigned builds are now ad-hoc signed as a whole, so
  macOS asks to confirm the developer instead (System Settings, Privacy & Security, Open Anyway).

## [0.2.0] - 2026-12-09

### Added

- **Desktop notifications and a Dock badge** (desktop app). A run that fails on its default branch or waits for
  approval raises a system notification; clicking it opens the run. Choose "Only what needs me", "Every result" or
  "Off" under Settings, Notifications. The badge counts workflows failing on their default branch plus runs waiting for
  someone. A failure in a flaky workflow stays quiet until it fails twice in a row. The window can be hidden; ZT Pilot
  has to be running.
- **Pull requests page.** Open pull requests (GitHub) and merge requests (GitLab) of the repositories you watch, with
  checks, review state, branches, author and age. Read-only: each one links to the provider. In the Git section,
  **Open pull request** opens the provider's page for a pushed branch.
- **Why it failed.** The latest failed run of each workflow shows the job and step that failed, with a link to the
  log, in the workflow ledger and on the run page.
- **More version sources.** The version also comes from `package.json`, `gradle.properties`, `build.gradle(.kts)`,
  `Cargo.toml` and `pyproject.toml` when there is no `pom.xml`. A version that changed since the run before is marked
  with an arrow and the old version, and a SNAPSHOT on the default branch is labelled.
- **Filters and saved views.** Filter by branch, person and version, and save a set of filters under a name.
- **Version files in folders.** When the repository root has no version file, one request lists the tree and the
  nearest `pom.xml`, `package.json` and so on in a subfolder is used (for example an app in `web/` or `app/`).
  Dependency, build, example and test folders are skipped. With several in a monorepo the first by path is used.
- **Sign in again.** When GitHub rejects a saved token, the banner on the Activity page offers "Sign in again as <account>" with the device code right there, and warns if you approve as a different account.
- **Repositories view.** Compare repositories: the version each default branch is on and how its latest run went.
- **Flaky workflows.** A workflow that often passes only on a retry is tagged "Flaky" and listed after the ones that
  need a look now.

### Changed

- The Code section is now called **Git**, with the branch icon.
- Fewer API calls: lists that have not changed come back as "not modified" (free on GitHub), version files are asked
  for one file per repository once the right one is known, and a repository with none is left alone for an hour.
  Notifications keep polling while the window is hidden.

### Fixed

- A GitHub run's duration was measured to its last update, which GitHub moves months later for old runs. Usual time
  showed thousands of hours and "faster lately" was nonsense. A span longer than the 35 days a run can last is now
  treated as unknown.

- A release could end up split across two draft releases for the same version, with the dmg in one and the rest in the
  other. The release workflow now creates the draft first, with the changelog as its notes, and the installers are
  uploaded into it.

## [0.1.1] - 2026-12-08

### Added

- **Version column in the Workflows view.** Each workflow shows the `pom.xml` version of its latest run, between
  "Latest run" and "Usual time", with a dash when the repository has no `pom.xml` or no version in it.
- Release notes are now taken from this file. The release workflow stops if the version being released has no
  section here.

### Changed

- **Installers are built for Apple silicon (arm64) only**, as a dmg and a zip. Intel Macs no longer get a build.
- The CI workflow (type check, tests, build) runs on Linux instead of macOS, so it no longer waits for a scarce
  macOS runner. The macOS build still happens in the release workflow.

### Security

- Reading `pom.xml` is safe against hostile files. Unclosed tags, comments or CDATA, very deep nesting, stray closing
  tags and `${property}` references that expand into each other could freeze or crash the app; they now cost a
  bounded amount of time and memory. A file larger than 256 KB is not read.

## [0.1.0] - 2026-12-08

First build. It was tagged but only ever drafted, never published.

### Added

- **Workflow runs across accounts.** Sign in to several GitHub and GitLab accounts (device flow or a token), choose
  the repositories to watch, and see their GitHub Actions and GitLab pipeline runs: a ledger of workflows, a list of
  runs, and a page per run with its jobs on one time axis. Light, dark or system theme.
- **Desktop app (macOS).** An Electron app with the local server built in and a folder picker for repositories.
- **Git from the UI (Code view).** Status, stage (files, hunks, lines), commit, amend, discard, branches, merge,
  rebase and interactive rebase, conflict resolution, stash, tags, cherry-pick, revert, reset, fetch, pull and push,
  remotes, reflog, worktrees, submodules, bisect. A history view shows the runs each commit started. Every action is a
  button or form; nothing is typed as a command.
- **Safety around Git.** Risky actions are confirmed by the server, discards and hard resets are snapshotted first, a
  force push needs the branch name typed and uses `--force-with-lease`, and a push preview lists the workflows it
  would start.
- **Version per run.** The `pom.xml` version at each run's commit, in the runs table and on the run page.
- **Releases.** Installers are built by GitHub Actions into a draft release. Signed builds download updates and
  restart; unsigned builds point to the release page.

### Security

- Resolving a conflict with your own text, and adding to `.gitignore`, no longer write through a symbolic link that a
  repository could point outside its folder.
