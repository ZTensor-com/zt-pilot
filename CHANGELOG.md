# Changelog

All notable changes to ZT Pilot. The release workflow publishes the section for a version as that release's notes,
so a version needs its section here before its tag is pushed.

## [Unreleased]

### Fixed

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
