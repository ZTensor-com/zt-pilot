import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, shell } from 'electron';
import { defaultHome } from '../server/store';
import { cleanBadge, cleanNotice, isAppUrl, isSafeExternal, newToken } from './policy';
import { startServer, type RunningServer } from './server';
import { startUpdates } from './updater';

const smoke = process.env.ZT_PILOT_SMOKE === '1';
/** The same port every launch (see startServer). Another program on it only makes the app use a free one, with its settings starting fresh. */
const PREFERRED_PORT = 47650;
const token = newToken();
let server: RunningServer | undefined;
let main: BrowserWindow | undefined;

function open(origin: string, path = '/'): BrowserWindow {
  const window = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    show: !smoke,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14181c' : '#f9fafb',
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`--zt-token=${token}`],
    },
  });
  // A page can only stay inside the app. Anything else is refused, and handed to the system browser if it is a plain https address.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, origin)) return;
    event.preventDefault();
    if (isSafeExternal(url)) void shell.openExternal(url);
  });
  void window.loadURL(new URL(path, origin).href);
  return window;
}

/** Checks the pieces a unit test cannot: the real window, its isolation, and the token reaching the page and nowhere else. */
async function runSmoke(origin: string, window: BrowserWindow): Promise<void> {
  const fail = (reason: string) => {
    console.error(`SMOKE FAIL: ${reason}`);
    app.exit(1);
  };
  try {
    const without = await fetch(`${origin}/api/state`);
    if (without.status !== 401) return fail(`/api/state without the token answered ${without.status}, not 401`);
    const withToken = await fetch(`${origin}/api/state`, { headers: { authorization: `Bearer ${token}` } });
    if (withToken.status !== 200) return fail(`/api/state with the token answered ${withToken.status}, not 200`);
    await new Promise<void>((resolve) => window.webContents.once('did-finish-load', () => resolve()));
    const page = JSON.parse(await window.webContents.executeJavaScript(`JSON.stringify({ href: location.href, token: window.ztPilot && window.ztPilot.token, require: typeof require, process: typeof process, pick: typeof (window.ztPilot && window.ztPilot.pickFolder), notify: typeof (window.ztPilot && window.ztPilot.notify), quit: typeof (window.ztPilot && window.ztPilot.quit) })`)) as { href: string; token?: string; require: string; process: string; pick: string; notify: string; quit: string };
    if (page.href.includes(token)) return fail('the token is in the page address');
    if (!page.token || page.token !== token) return fail('the page did not get the token');
    if (page.require !== 'undefined' || page.process !== 'undefined') return fail('the page can reach Node');
    if (page.pick !== 'function') return fail('the folder picker is not exposed');
    if (page.notify !== 'function') return fail('notifications are not exposed');
    if (page.quit !== 'function') return fail('quit is not exposed');
    console.log(`SMOKE OK (electron ${process.versions.electron}, node ${process.versions.node})`);
    app.exit(0);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (main?.isMinimized()) main.restore();
    main?.focus();
  });

  ipcMain.handle('zt:pick-folder', async (event) => {
    if (!server || !isAppUrl(event.senderFrame?.url ?? '', server.origin)) return null;
    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const result = await dialog.showOpenDialog(parent!, { properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle('zt:reveal', (event, target: unknown) => {
    if (!server || !isAppUrl(event.senderFrame?.url ?? '', server.origin)) return false;
    if (typeof target !== 'string' || !path.isAbsolute(target)) return false;
    shell.showItemInFolder(target);
    return true;
  });

  // A notification that is still showing must be kept, or it is collected and its click is lost.
  const showing = new Set<Notification>();
  ipcMain.handle('zt:notify', (event, input: unknown) => {
    if (!server || !isAppUrl(event.senderFrame?.url ?? '', server.origin)) return false;
    const notice = cleanNotice(input);
    if (!notice || !Notification.isSupported()) return false;
    const shown = new Notification({ title: notice.title, body: notice.body });
    showing.add(shown);
    shown.on('close', () => showing.delete(shown));
    shown.on('click', () => {
      showing.delete(shown);
      if (!server) return;
      if (main) {
        if (main.isMinimized()) main.restore();
        main.show();
        main.focus();
        main.webContents.send('zt:open', notice.path);
      } else {
        main = open(server.origin, notice.path);
        main.on('closed', () => (main = undefined));
      }
    });
    shown.show();
    return true;
  });
  ipcMain.handle('zt:quit', (event) => {
    if (!server || !isAppUrl(event.senderFrame?.url ?? '', server.origin)) return;
    app.quit();
  });
  ipcMain.handle('zt:badge', (event, count: unknown) => {
    if (!server || !isAppUrl(event.senderFrame?.url ?? '', server.origin)) return;
    const n = cleanBadge(count);
    app.dock?.setBadge(n > 0 ? String(n) : '');
  });

  void app.whenReady().then(async () => {
    server = await startServer({ home: defaultHome(), staticDir: path.join(app.getAppPath(), 'web/dist'), token, port: smoke ? 0 : PREFERRED_PORT });
    main = open(server.origin);
    main.on('closed', () => (main = undefined));
    if (smoke) await runSmoke(server.origin, main);
    else startUpdates();
  });

  // On macOS closing the window leaves the app running with no window; the Dock icon brings one back.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (server && BrowserWindow.getAllWindows().length === 0) {
      main = open(server.origin);
      main.on('closed', () => (main = undefined));
    }
  });

  // Quitting closes the server first, once, so the port is released.
  app.on('before-quit', (event) => {
    if (!server) return;
    event.preventDefault();
    const closing = server;
    server = undefined;
    void closing.close().finally(() => app.quit());
  });
}
