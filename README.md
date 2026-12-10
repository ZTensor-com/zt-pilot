# ZT Pilot

One screen for every workflow run you care about, across GitHub and GitLab, across as many accounts as you use.

Sign in to each account, choose the repositories to follow, and read a summary of what is running, what is waiting for a person, and what is failing. The **Repositories** page is the home page: every repository you follow, each opening to all of its branches with their version, last commit, newest run, open pull request and distance from the default branch. The **Activity** view is read-only: it never starts, re-runs or changes anything. In the desktop app, the **Git** section adds Git for the repositories on your machine, as buttons rather than commands (see below). Deploys still happen only through your own GitHub Actions workflows and GitLab pipelines, which a push can start; ZT Pilot tells you before a push does that.

## Run it

```bash
npm install
npm run build
npm start
```

Open http://localhost:4750. Everything you set up lives under **Settings** (the account picture at the top right): **Accounts** to sign in and add logins, **Repositories** to choose what to follow, and **Appearance** to pick a light, dark or system theme.

| Provider | Token | What it can do |
| --- | --- | --- |
| GitHub | Fine-grained token with read-only **Actions** and **Metadata** on the repositories you want, or a classic token with the `repo` scope. Branches, their commits and their versions also need read-only **Contents**, and pull requests need read-only **Pull requests** | Read workflow runs and jobs, branches and pull requests |
| GitLab | Personal access token with the `read_api` scope | Read pipelines, jobs, branches and merge requests |

For GitHub Enterprise Server or a self-hosted GitLab, open "Self-hosted" in the form and give the API address (it must be https, except on localhost).

### Sign in with GitHub instead of pasting a token

ZT Pilot uses GitHub's device flow: it shows a short code, you enter it on github.com and approve, and the account appears. No client secret and no callback are involved. It needs the client ID of an OAuth app that you register once:

1. Register an OAuth app at https://github.com/settings/applications/new. Any name works, and the homepage and callback addresses can be `http://localhost:4750`.
2. Tick **Enable Device Flow** and save.
3. Give ZT Pilot the client ID. Either paste it under Settings, Accounts, "Set up sign-in with GitHub" (it is saved in `~/.zt-pilot/accounts.json`), or start the server with it:

```bash
npm start -- --github-client-id <client id>
# or: ZT_PILOT_GITHUB_CLIENT_ID=<client id> npm start
```

The client ID is not a secret. A client ID given at start wins over a saved one.

The sign-in asks for GitHub's `repo` scope, because an OAuth app cannot ask for read-only access to Actions on private repositories. ZT Pilot still only reads. Organizations that restrict third-party OAuth apps must approve the app before their repositories show up. For a narrower grant, use a fine-grained token instead.

GitHub Enterprise Server and GitLab still use a pasted token for now.

## Desktop app

```bash
npm run desktop         # builds, then opens ZT Pilot in its own window
npm run desktop:smoke   # opens it hidden, checks the token and the window's isolation, prints SMOKE OK
```

`npm start` and `npm run dev` are the browser modes: Activity and Settings only, with no Git. The desktop app's server listens on a random port on this machine and answers only requests that carry a secret made at each launch and known only to its window, so no web page in a browser can talk to it. Closing the window leaves the app running in the Dock; quitting closes the server.

### Git (desktop app only)

Add a repository from a folder, clone one from an address, or turn a folder into a new one. Each repository has:

- **Changes**: stage or unstage whole files, a hunk, or single lines; discard; write a commit message (with amend, sign-off, skip hooks); stash.
- **History**: the commit list with the status of the GitHub Actions or GitLab runs each commit started, and per commit: check out, new branch, tag, cherry-pick, revert, reset, rearrange commits (interactive rebase).
- **Branches** (switch, create, rename, delete, merge, rebase, tags and remote branches), **Stashes**, and **More**: remotes, undo, reflog, submodules, extra working folders, large files (LFS), find a bug (bisect), and the Git settings ZT Pilot allows.
- **Fetch, Pull and Push** in the header, with ahead and behind counts. Before a push that would start a workflow, a dialog lists the workflows it would start, marks any that look like a deploy, and waits for your click. This is read from the workflow files and is a best guess; GitHub and GitLab decide.
- **What ZT Pilot ran**: every Git command the app ran for you, with its output, so nothing is hidden.

It needs Git 2.25 or newer installed on the Mac; the app says so if it is missing. It runs your own `git`, so your hooks, config and signing setup behave as they do in a terminal.

How it stays safe:

- Commands are run with an argument list, never through a shell. Names and paths from the page are checked first, and remote addresses with `ext::`, a leading `-` or a password in them are refused.
- HTTPS pushes and pulls sign in with the account you added under Settings, through a small helper that answers only for that account's host. The token is never in a command, in `.git/config`, or in the log.
- Anything that can lose work asks first, and the server enforces it, not just the page. Discard and a hard reset save a snapshot first (see **More, Undo**; untracked files go to a trash folder inside `.git`). A force push uses `--force-with-lease` and needs the branch name typed. Deleting a remote branch needs the name typed. Amending or rebasing commits that are already published asks first.
- Git's output is shown as Git wrote it, and a failed command shows what it said.

## Releases

Installers are built by GitHub Actions, never on a laptop. To release: set `version` in `package.json`, add a `## [version]` section to `CHANGELOG.md`, commit, then push a tag that matches (for example `v0.2.0`). `.github/workflows/release.yml` builds the macOS app and attaches it to a **draft** release whose notes are that section of the changelog; it stops if the section is missing. The app is built for Apple silicon (arm64) only, as a dmg and a zip. Publishing the draft is what lets installed copies find the update, and they can read it only if the repository is public (or the releases are hosted somewhere they can reach).

An installed copy looks for a newer release when it starts and every six hours, and asks once per version:

- **Signed build:** "ZT Pilot X is available" with **Download**; when the download finishes it asks to restart (it also installs when you quit).
- **Unsigned build:** macOS will not let an unsigned app replace itself, so the dialog says so and offers **Open the release page**. The person downloads the new dmg and drags it over the old app.

A copy run from the source tree never checks. The build records whether it was signed, and which repository to point at, in `dist-electron/defaults.json`; a local build is always unsigned and knows no repository, so it does not check at all.

Signing and notarization use these repository secrets, all optional: `CSC_LINK` (the Developer ID certificate as base64) and `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. The build counts as signed when `CSC_LINK` is set. Without it, the build is ad-hoc signed (sealed, but with no developer identity): macOS says the developer cannot be verified on first open, and you allow it under System Settings, Privacy & Security, Open Anyway (or run `xattr -cr "/Applications/ZT Pilot.app"`). Set the repository variable `ZT_PILOT_DEFAULT_GITHUB_CLIENT_ID` to build in a default GitHub OAuth client ID (public by design; one saved under Settings or given at start wins over it). The packaging is configured in `electron-builder.yml`. macOS on Apple silicon is the only platform built so far. The CI workflow (`.github/workflows/ci.yml`, type check, tests and build on every push and pull request) runs on Linux.

## Where things are kept

- Tokens are stored in `~/.zt-pilot/accounts.json` (directory mode 0700, file mode 0600). Change the place with `--home <dir>` or `ZT_PILOT_HOME`.
- The browser never receives a token. The server makes every call to GitHub and GitLab.
- The server listens on 127.0.0.1 only and refuses requests whose Host or Origin is not local.

## Develop

```bash
npm run dev        # API with reload on 4750, Vite on 5173
npm test           # server, Git (real git in temp folders), derivation and page tests
npm run typecheck
npm run build      # web/dist, served by `npm start`
```

Layout: `server/` (providers for GitHub and GitLab, the store, the HTTP routes), `server/git/` (the Git engine, actions and routes), `electron/` (the desktop shell and updater), `shared/` (types both sides use), `web/` (React app, Console theme in `web/src/app.css`), `tests/`.

## Deploying

There is no local deploy. Pushing from the Git section can start your repositories' own workflows, after you confirm; releases of this app come from the release workflow above.

## Design

Built with the [Hallmark](https://github.com/Nutlope/hallmark) design skill, Console theme: graphite surfaces, amber for a person who is wanted, cool blue for measured values, green and red only for status. The signature is the ledger: one row per workflow, with its last runs drawn as bars as tall as they took.

## Ideas for later

- An environments view from GitHub deployments.
- A command palette.
- Detection of runs that are stuck.
- Sign in with GitLab (device flow).
