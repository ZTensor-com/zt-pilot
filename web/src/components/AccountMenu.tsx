import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AccountInfo } from '../../../shared/types';
import { messageOf } from '../api';
import { useApp } from '../context';
import { PROVIDER_WORD } from '../lib/format';
import { identicon } from '../lib/identicon';
import { Icon } from './Icon';

/** A pattern drawn from the name, for an account that has no picture or whose picture would not load. */
function Pattern({ login }: { login: string }) {
  const { cells, hue } = identicon(login);
  return (
    <svg className="avatar avatar--pattern" viewBox="0 0 7 7" aria-hidden="true" focusable="false">
      <rect width="7" height="7" fill={`hsl(${hue} 45% 88%)`} />
      {cells.map((row, y) => row.map((on, x) => (on ? <rect key={`${x}-${y}`} x={x + 1} y={y + 1} width="1" height="1" fill={`hsl(${hue} 55% 45%)`} /> : null)))}
    </svg>
  );
}

/** A person's picture, or a pattern from their name. It is decoration: the name always sits beside it. */
function Avatar({ account }: { account: AccountInfo }) {
  // The address that failed, not a yes or no, so a new picture address gets its own try and nothing has to be reset.
  const [failed, setFailed] = useState<string>();
  return account.avatarUrl && failed !== account.avatarUrl ? <img className="avatar" src={account.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailed(account.avatarUrl ?? undefined)} /> : <Pattern login={account.login} />;
}

/**
 * The picture at the right of the header. It says which account the app is showing, lets you change that, and holds
 * what used to be separate buttons: adding an account, settings, signing out and quitting.
 */
export function AccountMenu() {
  const { api, state, scope, setScope, reloadState, refreshActivity } = useApp();
  const accounts = state?.accounts ?? [];
  const current = accounts.find((a) => a.id === scope);
  const signOutOf = current ?? (accounts.length === 1 ? accounts[0] : undefined);
  const quit = window.ztPilot?.quit;

  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const items = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"], [role="menu"] button') ?? [])];
  const close = (refocus: boolean) => {
    setOpen(false);
    setAsking(false);
    setError(undefined);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    (root.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus();
    const away = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
    // Focus moves once when the menu opens; closing is the only other thing that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) {
      if (event.target === button.current && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') close(false);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      list[(at + step + list.length) % list.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      list[event.key === 'Home' ? 0 : list.length - 1]?.focus();
    }
  };

  const choose = (accountId: string | undefined) => {
    setScope(accountId);
    close(true);
  };

  const signOut = async (account: AccountInfo) => {
    setBusy(true);
    setError(undefined);
    try {
      await api.removeAccount(account.id);
      if (scope === account.id) setScope(undefined);
      await reloadState();
      void refreshActivity(true);
      close(true);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const item = (children: ReactNode, props: { checked: boolean; onClick: () => void }) => (
    <button type="button" role="menuitemradio" aria-checked={props.checked} className="menu-item" onClick={props.onClick}>
      {children}
    </button>
  );

  return (
    <div className="account-menu" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className="icon-btn account-btn"
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
        title={current ? `Showing ${current.login}` : accounts.length > 1 ? 'Showing all accounts' : 'Account'}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        {current ?? (accounts.length === 1 ? accounts[0] : undefined) ? <Avatar account={(current ?? accounts[0])!} /> : <Icon name="users" />}
      </button>
      {open && (
        <div role="menu" aria-label="Account" className="menu">
          {accounts.length > 0 && <p className="menu-title">Show</p>}
          {accounts.length > 0 &&
            item(
              <>
                <span className="avatar avatar--all" aria-hidden="true">
                  <Icon name="users" size={14} />
                </span>
                <span className="menu-name">All accounts</span>
              </>,
              { checked: !current, onClick: () => choose(undefined) },
            )}
          {accounts.map((a) =>
            item(
              <>
                <Avatar account={a} />
                <span className="menu-name">{a.login}</span>
                <span className="menu-sub">{PROVIDER_WORD[a.provider]}</span>
              </>,
              { checked: current?.id === a.id, onClick: () => choose(a.id) },
            ),
          )}
          <hr className="menu-rule" />
          <Link role="menuitem" className="menu-item" to="/settings/accounts" onClick={() => close(false)}>
            Add an account
          </Link>
          <Link role="menuitem" className="menu-item" to="/settings" onClick={() => close(false)}>
            Settings
          </Link>
          {signOutOf &&
            (asking ? (
              <div className="menu-confirm">
                <span className="faint">Forget this token?</span>
                <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void signOut(signOutOf)}>
                  {busy ? 'Signing out' : 'Sign out'}
                </button>
                <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => setAsking(false)}>
                  Keep
                </button>
              </div>
            ) : (
              <button type="button" role="menuitem" className="menu-item" onClick={() => setAsking(true)}>
                Sign out of {signOutOf.login}
              </button>
            ))}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          {quit && (
            <>
              <hr className="menu-rule" />
              <button type="button" role="menuitem" className="menu-item" onClick={() => void quit()}>
                Quit ZT Pilot
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
