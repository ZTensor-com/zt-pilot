import type { PushPreview } from '../../shared/git';

/** What the caller sends back after the person confirmed a risky action. Checked here, never trusted from the page alone. */
export interface Confirmation {
  confirmed?: boolean;
  /** For the strongest confirmations (a force push): the branch name, typed by the person. */
  typed?: string;
}

/** A risky action that was asked for without confirmation. The route turns it into a 409 the page shows as a dialog. */
export class NeedsConfirm extends Error {
  constructor(
    readonly title: string,
    readonly detail: string,
    /** When set, the person must type exactly this to go ahead. */
    readonly typed?: string,
    readonly preview?: PushPreview,
  ) {
    super(title);
  }
}

export function requireConfirm(given: Confirmation | undefined, title: string, detail: string, typed?: string): void {
  if (!given?.confirmed) throw new NeedsConfirm(title, detail, typed);
  if (typed !== undefined && given.typed !== typed) throw new NeedsConfirm(title, detail, typed);
}
