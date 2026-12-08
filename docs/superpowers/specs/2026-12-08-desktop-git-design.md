# ZT Pilot as an Electron desktop app with built-in Git

Status: approved 2026-12-08. Nothing here is built yet. Decisions from the approval are under "Decided" at the end.

## Intent

ZT Pilot today shows the GitHub Actions and GitLab pipeline runs of every account you use, and only reads. You want to work with your local repositories from the same window: commit, push, pull, stash and everything else Git does, "instead of running commands or scripts". The loop this closes is change, commit, push, then watch the run, without leaving the app.

You also chose Electron over Tauri, mainly so you do not have to maintain Rust, and so the Node server that exists today carries over.

## Goals

- Add local clones from your machine and link each one to its remote repository and to the signed-in account that owns it.
- Do the day-to-day Git work from the UI: status, diff, stage and unstage (whole files and single hunks), commit and amend, branches, checkout, fetch, pull, push, stash, and later merge, rebase, cherry-pick, revert, tags, remotes, clone, init, submodules, LFS and worktrees.
- Show the workflow run for each commit next to it in the history, so "did my push pass" is answered where you pushed.
- Before a push, say which workflows it will start (see Push preview).
- Ship as a desktop app. The existing Activity, Settings and sign-in features keep working unchanged.

## Non-goals

- A Git implementation of our own. The app runs your installed `git`, so your config, hooks and credential helper behave as in a terminal.
- A hosted service. Code and tokens go only to the remote you push to and to GitHub or GitLab's API, as today.
- A code editor or a merge-conflict editor in the first releases. Conflicts show their state and offer "Open in your editor".
- Deploying by any route other than a push that starts a workflow. Releases of this app itself are built by a GitHub Actions workflow, never from a laptop.

## Anti-goals (a failure even if it technically works)

- A push that surprises: one that starts workflows without having said so first.
- Lost work from one misclick on a destructive action.
- A token or secret anywhere it should not be: Git config, command line, log output, a URL, the process list.
- The app idling at a large share of memory or CPU because of careless file watching.

## Constraints

- Keep the stack: Node 22, TypeScript, Fastify 5, React 18, Vitest. No Rust.
- Electron runs the server code in its main process. The packaged app cannot use `tsx`, so the server is compiled to plain JavaScript for it (a bundler such as esbuild).
- Low resource use: one window; the window's renderer is destroyed when it is closed or hidden while a small main process keeps running; polling pauses while hidden, as it does now.
- Git must be installed. If it is missing the app says so and links to the installer; it does not bundle Git.
- Platforms: macOS, Windows and Linux are all in scope for the design. Which come first is an open question below.

## Approaches considered

**Shell.** Electron (chosen): reuses the Node backend, consistent rendering, best Git tooling, large install and heavier memory. Tauri: lean and secure, but needs the backend rewritten in Rust and you maintaining it. Wails, Electrobun, Neutralino: smaller or younger, nothing that beats Electron for this stack.

**Git engine.** Run the installed `git` (chosen): full feature set, honours hooks and config, slower per call and needs parsing. A library (isomorphic-git, libgit2 bindings): fewer moving parts, but lacks hooks, credential helpers and some commands, which a "do everything" tool cannot accept. Bundling our own Git: heavy, and ignores the user's setup.

**Talking to the backend.** HTTP on 127.0.0.1 with a random port and a secret token per launch (chosen): keeps the existing routes, tests and browser development flow, one small change. Electron IPC: no port at all, but needs a second transport for about a dozen routes now and many more with Git. The choice is cheap to revisit because the page only sees the `Api` interface.

## Architecture

**Electron shell** (`electron/`): a main process that creates one window and starts the existing `Service` and Fastify app on `127.0.0.1` at a random port, protected by a random token made at launch. Window settings: context isolation on, sandbox on, no Node in the page, no navigation away from the app, and external links open in the system browser only for https addresses. A preload script gives the page `window.ztPilot` with the server address, the token, a folder picker, notifications and "open in file manager". The page's `api.ts` sends the token when it is present.

**Git endpoints exist only inside the desktop app.** They are registered only when the server is started by Electron with a token. Plain `npm start` in a browser stays read-only. Reason: a page in any other browser tab on this machine must never be able to ask this server to run Git.

**Git module** (`server/git/`):
- `runGit(repo, args, options)`: `execFile` with an argument array, never a shell string; a clean environment with `GIT_TERMINAL_PROMPT=0` (it must never wait for input), `LC_ALL=C` (output we parse), and no pager; a timeout; cancellation; output captured with secrets redacted.
- One queue per repository, so two writes never race for the index lock. Reads may run alongside.
- Parsers for `status --porcelain=v2 -z`, `log` with a fixed format, and `diff`. Single-hunk staging uses `git apply --cached`.
- `GitService`: typed operations over `runGit`, one function per action, each returning the exact command it ran.
- Everything takes a repository id from the registry, never a path from the page. Branch, ref and file names from the page are checked and passed after `--` so a name that starts with `-` cannot become an option.

**Repository registry.** The store gains the local repositories: id, folder, remote URL, and the matched account and repository id. Matching reads the remote's host and `owner/name` and looks for a signed-in account on that host that can see that repository. If more than one account matches, the app asks once and remembers. If none matches, the repository still works for local Git and is marked "not linked".

**Credentials.**
- HTTPS remote that matches a signed-in account: `GIT_ASKPASS` points at a small helper inside the app that returns the account's token from an environment variable set for that one command. The token is never in the arguments, in `.git/config`, or on disk beyond where it already is.
- SSH remote: your own ssh-agent and keys, untouched.
- Anything else: Git's own credential helper. If authentication fails the app says which of these paths it tried and how to fix it.

**Live status.** A file watcher on the repository that is on screen (its `.git/HEAD`, index and refs, and the working tree), with changes batched for a short moment, tells the page to refresh. Only one repository is watched at a time. Builder's call whether the page is told by server-sent events or by short polling.

**Commit to run.** Activity runs already carry the commit SHA. The history lists each commit with the status of the runs for that SHA, and the branch header shows the latest run for the pushed tip.

**Push preview.** For the branch about to be pushed, read `.github/workflows/*.yml` (the `on:` triggers, with branch, tag and path filters checked against the files in the push) and `.gitlab-ci.yml` (basic `rules` and `only`), and list the workflows it would start. A workflow whose name or file looks like a deploy or release (deploy, release, prod, publish) is marked as such. This is best effort and says so; a trigger it cannot evaluate is listed as "may start". A push to the default branch that starts anything gets the strongest confirmation.

**Operation log.** Every action shows the exact `git` command it ran, its output, and how long it took. Hook output appears here too. This is how a person learns what the buttons do and checks them.

## Safety tiers

| Tier | Examples | Behaviour |
| --- | --- | --- |
| Read | status, log, diff, show | Immediate |
| Reversible | stage, commit, new branch, checkout on a clean tree, stash, fetch, pull that can only fast-forward, push of new commits | Immediate, shown in the operation log |
| Can lose work or rewrite shared history | discard changes, `reset --hard`, `clean`, delete an unmerged branch, drop a stash, amend or rebase pushed commits, force push, any push that starts workflows on the default branch | A confirmation that names exactly what will happen. Force push uses `--force-with-lease` and asks you to type the branch name. Discard and `reset --hard` first save the tracked changes to a hidden ref (`refs/zt-pilot/undo/<time>`) so they can be restored. |

Nothing here is blocked; the first two tiers are not slowed down. This is a deliberate way to give you every Git command without a single click being able to destroy work.

## Interface

A new top-level view in the header (working name "Code") with: a list of added repositories on the left; for the selected one a header with the branch switcher and Fetch, Pull and Push buttons with ahead and behind counts; and tabs for Changes (files, diff, commit box), History (with run status per commit), Branches and Stashes. Settings gets a Git section: the path to `git`, the author identity as Git reads it, and which confirmations to show. Both colourways. The exact screens are designed with the Hallmark skill when that phase starts.

## Phases

Each phase is working software on its own.

1. **Shell.** Electron wrapper with the token-protected local server and `npm run desktop` for development. All current features work. No Git yet. (The native folder picker moves to phase 2, where it is first used.)
2. **Read-only Git.** The native folder picker; add and remove repositories, link them to accounts, status, branch, ahead and behind, history with run status per commit, diff view.
3. **Everyday changes.** Stage and unstage by file and by hunk, commit and amend, branches, checkout, fetch, pull, push, stash; credentials, safety tiers, operation log and push preview.
4. **Release.** Installers built by a GitHub Actions workflow for each platform, signing, and automatic updates.
5. **Advanced.** Merge and rebase with conflict state, cherry-pick, revert, tags, remotes, clone and init, submodules, LFS, worktrees, interactive rebase.

The README's "read-only" promise changes at phase 3 and must be rewritten then.

## Testing

- Git operations run against the real `git` in temporary folders, using a local bare repository as `origin`, so push, pull, rejection and conflicts are tested without a network.
- Credentials: the askpass helper is tested, and a test asserts the token never appears in the arguments, the config, or any captured output.
- Security: the Git endpoints are absent in browser mode and refuse a request without the token; an unknown repository id is refused; names that start with `-` or contain path tricks are refused; nothing runs through a shell.
- The pages keep using the fake `Api` for tests, as now. An Electron smoke test (launch, window opens, server answers with the token and refuses without) arrives in phase 1.

## Edge cases the builder must handle

- Git not installed, or too old for a flag we use.
- A folder that is not a repository, a bare repository, an empty repository with no commits, a detached HEAD, a repository in the middle of a merge, rebase or cherry-pick.
- No upstream branch set; a remote that matches no account or several accounts; a repository with no remote.
- A very large status (tens of thousands of files) or a huge diff: paginate and cap, never freeze the window.
- Paths with spaces, non-ASCII characters and Windows separators; line endings (CRLF).
- A repository that disappears or moves while it is open.
- A hook that fails, prints a lot, or waits for input (it must time out, not hang the queue).
- Two actions on the same repository at once, and one from outside the app (a terminal commit while the app is open).

## Left to the builder

The wire format of the Git routes, how the page is told about changes (events or polling), the diff and history rendering, the exact bundler setup for the packaged server, and the visual design within the Hallmark Console theme.

## Decided

- Platforms: macOS only for now. Windows and Linux are not ruled out, so nothing should hard-code macOS paths or behaviour beyond what the shell needs.
- Users: you alone for now, others later. Signing, notarization, automatic updates and a built-in OAuth client ID stay in phase 4 and are designed for, but are not built first.
- Scope: everything Git can do is in scope, including phase 5. Order stays as above, but phase 5 is part of the project, not an optional extra.
- The app is not read-only. Every Git action is a button, menu or selection in the UI; the person never has to type a command. The operation log shows the command that ran, for understanding and checking, not as something to type.
- Each phase gets its own implementation plan, written when the phase starts, so later plans can use what the earlier ones taught.
