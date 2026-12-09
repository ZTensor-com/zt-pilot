import { NavLink, Outlet } from 'react-router-dom';
import { Icon } from '../components/Icon';

/** Everything you set up, in one place: who is signed in, which repositories to follow, how it looks. */
export function Settings() {
  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
        <p className="lead">Your accounts, the repositories to follow, what to be told about, and how ZT Pilot looks.</p>
      </div>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          <NavLink to="/settings/accounts">
            <Icon name="users" />
            Accounts
          </NavLink>
          <NavLink to="/settings/repositories">
            <Icon name="branch" />
            Repositories
          </NavLink>
          <NavLink to="/settings/notifications">
            <Icon name="bell" />
            Notifications
          </NavLink>
          <NavLink to="/settings/appearance">
            <Icon name="contrast" />
            Appearance
          </NavLink>
          <NavLink to="/settings/about">
            <Icon name="info" />
            About
          </NavLink>
        </nav>
        <div className="settings-main">
          <Outlet />
        </div>
      </div>
    </>
  );
}
