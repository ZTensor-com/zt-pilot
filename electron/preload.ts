import { contextBridge, ipcRenderer } from 'electron';

const prefix = '--zt-token=';
const token = process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length) ?? '';

/** The only things the page can reach outside itself. No Node, no file access: a few narrow calls. */
contextBridge.exposeInMainWorld(
  'ztPilot',
  Object.freeze({
    token,
    /** Opens the system folder chooser. Resolves to the chosen folder, or null if the person cancelled. */
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke('zt:pick-folder'),
    /** Shows a file or folder in Finder. */
    reveal: (target: string): Promise<boolean> => ipcRenderer.invoke('zt:reveal', target),
    /** Shows a system notification. The main process cuts the text and only lets a click go to a page of this app. */
    notify: (notice: { title: string; body: string; path: string }): Promise<boolean> => ipcRenderer.invoke('zt:notify', notice),
    /** Puts a number on the Dock icon; 0 clears it. */
    setBadge: (count: number): Promise<void> => ipcRenderer.invoke('zt:badge', count),
    /** Quits the app, so it stops watching and notifying. Closing the window alone does not. */
    quit: (): Promise<void> => ipcRenderer.invoke('zt:quit'),
    /** Calls the listener with the page to open when a notification is clicked. */
    onOpen: (listener: (path: string) => void): (() => void) => {
      const handler = (_event: unknown, path: unknown) => {
        if (typeof path === 'string') listener(path);
      };
      ipcRenderer.on('zt:open', handler);
      return () => ipcRenderer.removeListener('zt:open', handler);
    },
  }),
);
