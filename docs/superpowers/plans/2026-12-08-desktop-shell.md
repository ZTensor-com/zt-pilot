# Desktop shell (phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run desktop` opens ZT Pilot in an Electron window, with its local server protected by a secret token, and every current feature working unchanged.

**Architecture:** An Electron main process starts the existing `Service` and Fastify app on `127.0.0.1` at a random port, with a random token made at each launch. The API refuses any request without the token. The page learns the token from a preload script and sends it on every API call. Plain `npm start` and `npm run dev` stay as they are, with no token. Electron-free logic (token check, URL policy, server start) lives in plain Node modules so Vitest can test it; only `electron/main.ts` and `electron/preload.ts` touch Electron, and a smoke run checks them.

**Tech Stack:** Electron (latest, 45.x at the time of writing), esbuild (bundles the main and preload files), Node 22, TypeScript, Fastify 5, React 18, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-desktop-git-design.md` (approved). This plan is phase 1 only. The folder picker is not here: the design moves it to phase 2, where it is first used.

## Global Constraints

- Keep the stack: Node 22 and TypeScript strict, Fastify 5, React 18, Vitest. No Rust, no new runtime dependencies. New dev dependencies: `electron` and `esbuild` only.
- Browser mode must not change: `npm start`, `npm run dev` and every existing test behave exactly as now, and no token is needed there.
- The server listens on `127.0.0.1` only, and keeps refusing a foreign Host or Origin.
- The token never appears in a URL, a log line, an error body, or a file.
- Window settings: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`; the page may not navigate away from the app's own origin; external links open in the system browser only if they are `https:` with no user name or password.
- macOS first. Nothing may hard-code a macOS path, but macOS-only behaviour (the app stays alive with no window) is expected.
- Packaging, signing and updates are phase 4, not here. No installer is built in this plan.
- `npm test` and `npm run typecheck` pass at the end of every task.

## Review Focus

Failure modes the spec implies that are most likely to bite, most likely first. Each has a test in the task shown.

1. A request to any `/api/` path without the right token is refused, including unknown paths and non-GET requests, and a refused change changes nothing. (Task 1)
2. An empty or missing token never matches, even if the configured token is empty. (Task 1)
3. The token is not echoed in any response body, and the page's own address never contains it. (Tasks 1 and 4)
4. The window cannot be steered to another site, and an external link cannot open anything but an `https:` address. (Task 3)
5. Quitting releases the port, and a second launch does not start a second server. (Tasks 3 and 4)

---

### Task 1: Token guard in the server

**Files:**
- Create: `server/token.ts`
- Modify: `server/app.ts` (the `buildApp` options and its `onRequest` hook)
- Test: `tests/server/app.test.ts` (new `describe`), `tests/server/token.test.ts`

**Interfaces:**
- Produces: `tokensMatch(expected: string, given: string | undefined): boolean` in `server/token.ts`. `buildApp(service: Service, options?: { staticDir?: string; token?: string }): FastifyInstance`. When `options.token` is set, every `/api` request must carry `Authorization: Bearer <token>`.

- [ ] **Step 1: Write the failing tests**

`tests/server/token.test.ts`, test names and assertions:
- `matches the same token` : `tokensMatch('abc', 'abc')` is true.
- `refuses a different token of the same length` : `tokensMatch('abc', 'abd')` is false.
- `refuses a token of another length` : `tokensMatch('abc', 'abcd')` and `tokensMatch('abc', 'ab')` are false.
- `refuses nothing at all` : `tokensMatch('abc', undefined)` and `tokensMatch('abc', '')` are false.
- `never matches when the expected token is empty` : `tokensMatch('', '')` and `tokensMatch('', undefined)` are false.

`tests/server/app.test.ts`, a new `describe('with an app token', ...)` using `buildApp(made.service, { staticDir, token: 'secret-token' })`, where `staticDir` is a temp directory holding an `index.html`:
- `refuses an api request with no token` : GET `/api/state` is 401, and the body does not contain `secret-token`.
- `refuses a wrong token` : header `authorization: Bearer nope` gives 401.
- `answers with the right token` : header `authorization: Bearer secret-token` gives 200 with `accounts`.
- `refuses an unknown api path without the token, rather than a 404` : GET `/api/nothing` is 401.
- `refuses a change without the token, and changes nothing` : POST `/api/accounts` with a valid body and no token is 401, and `/api/state` with the token still lists no accounts.
- `still serves the page without a token` : GET `/` is 200 (the page holds no secrets).
- `does not ask for a token when none is configured` : the existing `setup()` helper (no token) still answers `/api/state` with 200.

- [ ] **Step 2: Run the tests to see them fail**

Run: `npx vitest run tests/server/token.test.ts tests/server/app.test.ts`
Expected: FAIL (`tokensMatch` does not exist; the token tests return 200 where 401 is expected).

- [ ] **Step 3: Implement `tokensMatch` in `server/token.ts`**

Hash both values with SHA-256 and compare the digests with `crypto.timingSafeEqual`, so the comparison takes the same time whatever the lengths. Return false when `expected` is empty or `given` is undefined or empty.

- [ ] **Step 4: Implement the guard in `server/app.ts`**

Add `token?: string` to the options. In the existing `onRequest` hook, after the Host check, when `options.token` is set and the request URL is `/api` or starts with `/api/` (ignore the query string), read the `authorization` header, strip a `Bearer ` prefix, and reply `401 { error: 'This request did not come from the ZT Pilot app.' }` unless `tokensMatch(options.token, value)`. The hook runs before routing, so unknown paths are refused too. Do not log the header.

- [ ] **Step 5: Run the tests to see them pass**

Run: `npm test`
Expected: PASS, all existing tests plus the new ones.

- [ ] **Step 6: Commit**

```bash
git add server/token.ts server/app.ts tests/server/token.test.ts tests/server/app.test.ts
git commit -m "feat: protect the api with an optional app token"
```

---

### Task 2: The page sends the token

**Files:**
- Create: `web/src/ztpilot.d.ts`
- Modify: `web/src/api.ts` (the `request` function)
- Test: `tests/web/api.test.ts`

**Interfaces:**
- Consumes: the `Authorization: Bearer` rule from Task 1.
- Produces: a global `Window.ztPilot?: { readonly token: string }` type. `request` in `web/src/api.ts` adds `authorization: Bearer <token>` to every call when `window.ztPilot?.token` is set, and adds nothing when it is not.

- [ ] **Step 1: Write the failing tests**

`tests/web/api.test.ts` (jsdom docblock), stubbing `fetch` with `vi.stubGlobal` and setting `window.ztPilot`:
- `sends no authorization when there is no token` : `api.state()` calls `fetch('/api/state', ...)` with no `authorization` header.
- `sends the token on a read` : with `window.ztPilot = { token: 't0k' }`, `api.state()` sends `authorization: 'Bearer t0k'`.
- `sends the token and the json type on a change` : `api.addAccount({ provider: 'github', token: 'x' })` sends both `authorization: 'Bearer t0k'` and `content-type: 'application/json'`.
- `sends the token on a delete` : `api.removeAccount('a1')` sends the authorization header.
- `never puts the token in the address` : across all the calls above, no fetched URL contains `t0k`.

- [ ] **Step 2: Run the tests to see them fail**

Run: `npx vitest run tests/web/api.test.ts`
Expected: FAIL (no `authorization` header is sent).

- [ ] **Step 3: Implement**

`web/src/ztpilot.d.ts` declares `interface Window { ztPilot?: { readonly token: string } }`. In `request`, build the headers object from the token (when present) and the JSON content type (when there is a body), and pass it for every request, GET included.

- [ ] **Step 4: Run all tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/ztpilot.d.ts web/src/api.ts tests/web/api.test.ts
git commit -m "feat: send the app token with every api call when one is present"
```

---

### Task 3: Electron-free pieces: URL policy, token, server start

**Files:**
- Create: `electron/policy.ts`, `electron/server.ts`
- Modify: `tsconfig.json` (add `"electron"` to `include`)
- Test: `tests/electron/policy.test.ts`, `tests/electron/server.test.ts`

**Interfaces:**
- Consumes: `buildApp` with `token` (Task 1), `Service`.
- Produces:
  - `newToken(): string` in `electron/policy.ts`: 32 random bytes, base64url.
  - `isAppUrl(url: string, origin: string): boolean`: true only for an address with exactly the app's origin.
  - `isSafeExternal(url: string): boolean`: true only for `https:` addresses with no user name or password.
  - `startServer(options: { home: string; staticDir: string; token: string }): Promise<{ origin: string; close(): Promise<void> }>` in `electron/server.ts`: creates a `Service` for `home`, builds the app with the token, listens on `127.0.0.1` port 0, and returns the origin (`http://127.0.0.1:<port>`).

- [ ] **Step 1: Write the failing tests**

`tests/electron/policy.test.ts`:
- `newToken is long and different every time` : at least 43 characters, only base64url characters, two calls differ.
- `isAppUrl accepts the app's own address` : `isAppUrl('http://127.0.0.1:5000/settings?x=1', 'http://127.0.0.1:5000')` is true.
- `isAppUrl refuses another port, another host, and other schemes` : `http://127.0.0.1:5001/`, `http://localhost:5000/`, `https://example.com/`, `javascript:alert(1)`, `file:///etc/passwd`, and `not a url` are all false.
- `isSafeExternal accepts a plain https address` : `https://github.com/login/device` is true.
- `isSafeExternal refuses everything else` : `http://github.com`, `file:///x`, `javascript:alert(1)`, `ftp://x`, `https://user:pw@github.com`, and `not a url` are all false.

`tests/electron/server.test.ts` (temp home and temp static folder with an `index.html`):
- `starts on a random local port, answers with the token and refuses without it` : the origin matches `^http://127\.0\.0\.1:\d+$`; `fetch(origin + '/api/state')` is 401; with the bearer header it is 200; `fetch(origin + '/')` is 200.
- `two servers get two different ports` : start two, compare the origins, close both.
- `close releases the port` : after `close()`, a fetch to the same origin rejects.

- [ ] **Step 2: Run the tests to see them fail**

Run: `npx vitest run tests/electron`
Expected: FAIL (modules do not exist).

- [ ] **Step 3: Implement `electron/policy.ts` and `electron/server.ts`**

Use `URL` parsing in a try/catch for both URL checks; compare `url.origin` to the parsed `origin`. `startServer` mirrors what `server/main.ts` does (create the service, `buildApp`, `listen`) but with port 0, and reads the real port from `app.server.address()`. Keep the GitHub client ID option working the way `main.ts` does: pass `process.env.ZT_PILOT_GITHUB_CLIENT_ID`.

- [ ] **Step 4: Run all tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/policy.ts electron/server.ts tsconfig.json tests/electron
git commit -m "feat: electron-free server start and url policy"
```

---

### Task 4: The Electron window, build and smoke run

**Files:**
- Create: `electron/main.ts`, `electron/preload.ts`, `scripts/build-electron.mjs`
- Modify: `package.json` (`main`, scripts, dev dependencies), `.gitignore` (add `dist-electron`), `README.md` (a "Desktop app" section)

**Interfaces:**
- Consumes: `startServer`, `newToken`, `isAppUrl`, `isSafeExternal` (Task 3); the page's use of `window.ztPilot.token` (Task 2).
- Produces: `npm run desktop` (builds the web app and the Electron files, then runs `electron .`) and `npm run desktop:smoke` (the same, with `ZT_PILOT_SMOKE=1` and a throw-away home folder). `package.json` `main` is `dist-electron/main.mjs`.

- [ ] **Step 1: Install and wire the build**

Run: `npm install --save-dev electron esbuild`
`scripts/build-electron.mjs` bundles `electron/main.ts` to `dist-electron/main.mjs` (platform node, format esm) and `electron/preload.ts` to `dist-electron/preload.cjs` (format cjs, because a sandboxed preload cannot be a module), both with `packages: 'external'` and `electron` external. Add the scripts `build:electron`, `desktop` and `desktop:smoke`, set `"main": "dist-electron/main.mjs"`, and ignore `dist-electron`.

- [ ] **Step 2: Write `electron/preload.ts`**

Read the `--zt-token=` value from `process.argv` and call `contextBridge.exposeInMainWorld('ztPilot', Object.freeze({ token }))`. Nothing else is exposed.

- [ ] **Step 3: Write `electron/main.ts`**

Behaviour, in order:
- Take the single-instance lock; a second launch focuses the first window and quits.
- On ready: make a token, `startServer({ home: defaultHome(), staticDir: <app path>/web/dist, token })`, then open one `BrowserWindow` at the returned origin with the window settings from Global Constraints and `additionalArguments: ['--zt-token=' + token]`. The window's address must not contain the token.
- `setWindowOpenHandler`: open the address in the system browser when `isSafeExternal`, always deny a new window. `will-navigate`: when `!isAppUrl(url, origin)`, prevent it, and open it externally if `isSafeExternal`.
- macOS: closing the last window does not quit (the window is destroyed and the main process stays); clicking the dock icon opens a window again. Other platforms quit when the last window closes.
- On quit, close the server before exiting, once.
- Smoke mode (`ZT_PILOT_SMOKE === '1'`): hidden window; check, in order, that `/api/state` without the token is 401, with it is 200, that the loaded page's `location.href` has no token in it, that `window.ztPilot.token` is a non-empty string in the page, and that `typeof require` is `'undefined'` in the page. Print `SMOKE OK` and exit 0, or print `SMOKE FAIL: <reason>` and exit 1.

- [ ] **Step 4: Run the smoke test**

Run: `npm run desktop:smoke`
Expected: the last line is `SMOKE OK` and the exit code is 0.

- [ ] **Step 5: Look at it and check the window behaviour by hand**

Run: `npm run desktop`
Expected, each checked and noted: the window shows the ZT Pilot header and Activity page; sign-in and Settings work as in the browser; closing the window leaves the app in the Dock, and clicking the Dock icon brings the window back; `lsof -nP -iTCP -sTCP:LISTEN | grep -i electron` shows one port on `127.0.0.1` while it runs and none after quitting; starting `npm run desktop` again while it runs focuses the first window and starts no second one; clicking a GitHub link opens the system browser.

- [ ] **Step 6: Document it**

Add a "Desktop app" section to `README.md`: `npm run desktop`, that `npm start` and `npm run dev` are unchanged browser modes, and that the desktop app's server uses a random port and a secret that only the app window knows.

- [ ] **Step 7: Run everything and commit**

Run: `npm test && npm run typecheck && npm run build && npm run desktop:smoke`
Expected: all pass, ending in `SMOKE OK`.

```bash
git add electron scripts package.json package-lock.json .gitignore README.md
git commit -m "feat: run ZT Pilot as an Electron desktop app"
```
