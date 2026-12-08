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
  }),
);
