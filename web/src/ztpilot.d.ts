export {};

declare global {
  /** The version in package.json, filled in when the page is built. */
  const __APP_VERSION__: string;

  interface Window {
    /** Present only inside the desktop app: its preload script hands the page the secret that the local server asks for, and a few narrow calls. */
    ztPilot?: {
      readonly token: string;
      pickFolder(): Promise<string | null>;
      reveal(target: string): Promise<boolean>;
      /** Shows a system notification. A click on it calls the `onOpen` listener with the path. */
      notify(notice: { title: string; body: string; path: string }): Promise<boolean>;
      /** Puts a number on the Dock icon; 0 clears it. */
      setBadge(count: number): Promise<void>;
      /** Quits the app. */
      quit(): Promise<void>;
      /** Listens for a notification click. Returns a function that stops listening. */
      onOpen(listener: (path: string) => void): () => void;
    };
  }
}
