import { Link, NavLink } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useApp } from '../context';
import { useNow } from '../hooks';
import { formatAgo } from '../lib/format';
import { AccountMenu } from './AccountMenu';
import { Icon, Logo } from './Icon';

export function Shell({ children }: { children: ReactNode }) {
  const { updatedAt, refreshActivity, activityLoading, state } = useApp();
  const now = useNow(5_000);
  return (
    <>
      <header className="topbar">
        <div className="container bar-inner">
          <Link to="/" className="brand" aria-label="ZT Pilot, repositories">
            <Logo />
            <span className="wordmark">ZT Pilot</span>
          </Link>
          <nav aria-label="Sections" className="tabs">
            <NavLink to="/" end>
              <Icon name="repo" size={16} />
              Repositories
            </NavLink>
            <NavLink to="/activity">
              <Icon name="activity" size={16} />
              Activity
            </NavLink>
            <NavLink to="/pulls">
              <Icon name="pull" size={16} />
              Pull requests
            </NavLink>
            {state?.git && (
              <NavLink to="/code" title="Commit, push, pull and branch the repositories on this Mac">
                <Icon name="branch" size={16} />
                Git
              </NavLink>
            )}
          </nav>
          <div className="bar-tail">
            <span className="bar-updated" aria-live="off">
              {updatedAt ? `Updated ${formatAgo(new Date(updatedAt).toISOString(), now)}` : activityLoading ? 'Loading' : ''}
            </span>
            <button type="button" className="icon-btn" aria-label={activityLoading ? 'Refreshing' : 'Refresh'} title="Refresh" onClick={() => void refreshActivity(true)} disabled={activityLoading} aria-busy={activityLoading}>
              <Icon name="refresh" className={activityLoading ? 'icon--spin' : undefined} />
            </button>
            <AccountMenu />
          </div>
        </div>
      </header>
      <main className="container page">{children}</main>
    </>
  );
}
