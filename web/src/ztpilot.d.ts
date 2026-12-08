export {};

declare global {
  interface Window {
    /** Present only inside the desktop app: its preload script hands the page the secret that the local server asks for, and a few narrow calls. */
    ztPilot?: {
      readonly token: string;
      pickFolder(): Promise<string | null>;
      reveal(target: string): Promise<boolean>;
    };
  }
}
