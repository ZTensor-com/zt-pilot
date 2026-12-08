import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProviderKind } from '../shared/types';

export interface StoredAccount {
  id: string;
  provider: ProviderKind;
  baseUrl: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  scopes: string[] | null;
  token: string;
  addedAt: string;
}

export interface WatchedRepo {
  accountId: string;
  repoId: string;
  fullName: string;
  defaultBranch?: string;
}

/** A folder on this machine added to the Code view. The remote and the signed-in account are worked out from it, not stored. */
export interface StoredLocalRepo {
  id: string;
  path: string;
  /** The account the person chose, when several signed-in accounts could own the remote. */
  accountId?: string | null;
  addedAt: string;
}

export interface Settings {
  /** The client ID of the user's GitHub OAuth app. It is public, not a secret. */
  githubClientId?: string;
}

interface Data {
  version: 1;
  accounts: StoredAccount[];
  watched: WatchedRepo[];
  settings: Settings;
  localRepos: StoredLocalRepo[];
}

export const defaultHome = () => process.env.ZT_PILOT_HOME ?? path.join(os.homedir(), '.zt-pilot');

/**
 * The accounts and the repositories being watched, in one small file that only this user can read.
 * Tokens are kept here in plain text: the file's permissions are the protection, so it is created 0600.
 */
export class Store {
  private data: Data = { version: 1, accounts: [], watched: [], settings: {}, localRepos: [] };
  private readonly file: string;

  constructor(home: string) {
    this.file = path.join(home, 'accounts.json');
    if (fs.existsSync(this.file)) {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Data>;
      this.data = { version: 1, accounts: parsed.accounts ?? [], watched: parsed.watched ?? [], settings: parsed.settings ?? {}, localRepos: parsed.localRepos ?? [] };
    }
  }

  get accounts(): readonly StoredAccount[] {
    return this.data.accounts;
  }
  get watched(): readonly WatchedRepo[] {
    return this.data.watched;
  }

  get localRepos(): readonly StoredLocalRepo[] {
    return this.data.localRepos;
  }

  addLocalRepo(repo: StoredLocalRepo): void {
    this.data.localRepos.push(repo);
    this.save();
  }

  updateLocalRepo(id: string, patch: Partial<Omit<StoredLocalRepo, 'id'>>): void {
    const at = this.data.localRepos.findIndex((r) => r.id === id);
    if (at < 0) return;
    this.data.localRepos[at] = { ...this.data.localRepos[at], ...patch };
    this.save();
  }

  removeLocalRepo(id: string): void {
    this.data.localRepos = this.data.localRepos.filter((r) => r.id !== id);
    this.save();
  }

  get settings(): Readonly<Settings> {
    return this.data.settings;
  }

  setSettings(settings: Settings): void {
    this.data.settings = settings;
    this.save();
  }

  upsertAccount(account: StoredAccount): void {
    const at = this.data.accounts.findIndex((a) => a.id === account.id);
    if (at >= 0) this.data.accounts[at] = account;
    else this.data.accounts.push(account);
    this.save();
  }

  removeAccount(id: string): void {
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    this.data.watched = this.data.watched.filter((w) => w.accountId !== id);
    for (const repo of this.data.localRepos) if (repo.accountId === id) repo.accountId = null;
    this.save();
  }

  setWatched(accountId: string, repos: { repoId: string; fullName: string; defaultBranch: string }[], watched: boolean): void {
    const ids = new Set(repos.map((r) => r.repoId));
    this.data.watched = this.data.watched.filter((w) => !(w.accountId === accountId && ids.has(w.repoId)));
    if (watched) this.data.watched.push(...repos.map((r) => ({ accountId, ...r })));
    this.save();
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
}
