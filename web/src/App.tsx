import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { CodePage } from './code/CodePage';
import { Shell } from './components/Shell';
import { useApp } from './context';
import { Accounts } from './pages/Accounts';
import { Activity } from './pages/Activity';
import { About } from './pages/About';
import { Appearance } from './pages/Appearance';
import { Notifications } from './pages/Notifications';
import { Pulls } from './pages/Pulls';
import { Repositories } from './pages/Repositories';
import { WatchRepositories } from './pages/WatchRepositories';
import { RunPage } from './pages/RunPage';
import { Settings } from './pages/Settings';
import { ErrorBlock } from './components/States';

/** The old addresses of pages that moved into Settings, with their query kept. */
function MovedTo({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={{ pathname: to, search }} replace />;
}

/** A click on a system notification asks the app to open a page. Only a page of this app is ever opened. */
function OpenFromNotification() {
  const navigate = useNavigate();
  useEffect(() => window.ztPilot?.onOpen?.((path) => {
    if (/^\/(?!\/)[^\s\\]*$/.test(path)) navigate(path);
  }), [navigate]);
  return null;
}

export function App() {
  const { stateError, reloadState } = useApp();
  return (
    <Shell>
      <OpenFromNotification />
      {stateError && <ErrorBlock message={stateError} onRetry={() => void reloadState()} />}
      <Routes>
        <Route path="/" element={<Repositories />} />
        <Route path="/activity" element={<Activity />} />
        <Route path="/settings" element={<Settings />}>
          <Route index element={<Navigate to="accounts" replace />} />
          <Route path="accounts" element={<Accounts />} />
          <Route path="repositories" element={<WatchRepositories />} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="appearance" element={<Appearance />} />
          <Route path="about" element={<About />} />
        </Route>
        <Route path="/accounts" element={<MovedTo to="/settings/accounts" />} />
        <Route path="/repositories" element={<MovedTo to="/settings/repositories" />} />
        <Route path="/code/*" element={<CodePage />} />
        <Route path="/pulls" element={<Pulls />} />
        <Route path="/run" element={<RunPage />} />
        <Route path="*" element={<ErrorBlock message="There is no such page." />} />
      </Routes>
    </Shell>
  );
}
