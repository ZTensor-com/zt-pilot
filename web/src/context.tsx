import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Activity, AppState } from '../../shared/types';
import { messageOf, type Api } from './api';
import { ACTIVE } from './lib/derive';
import { readScope, writeScope } from './lib/scope';
import { useNotifications } from './notifications';

export interface AppCtx {
  api: Api;
  state: AppState | undefined;
  stateError: string | undefined;
  reloadState: () => Promise<void>;
  activity: Activity | undefined;
  activityError: string | undefined;
  activityLoading: boolean;
  /** The moment the activity on screen was fetched. */
  updatedAt: number | undefined;
  refreshActivity: (force?: boolean) => Promise<void>;
  /** How many times the person asked for a fresh look, so other pages can look again too. */
  forcedRefreshes: number;
  /** The one account the app is showing, or undefined for all of them. An account that is no longer signed in is never the scope. */
  scope: string | undefined;
  setScope: (accountId: string | undefined) => void;
}

const Context = createContext<AppCtx | undefined>(undefined);

export const useApp = (): AppCtx => {
  const value = useContext(Context);
  if (!value) throw new Error('useApp needs an AppProvider');
  return value;
};

const BUSY_MS = 15_000;
const QUIET_MS = 60_000;

/**
 * Holds the accounts and the activity for every screen, and keeps the activity fresh:
 * every 15 seconds while something is running or waiting, every minute otherwise, and not while the tab is hidden.
 */
export function AppProvider({ api, poll = true, children }: { api: Api; poll?: boolean; children: ReactNode }) {
  const [state, setState] = useState<AppState>();
  const [stateError, setStateError] = useState<string>();
  const [activity, setActivity] = useState<Activity>();
  const [activityError, setActivityError] = useState<string>();
  const [activityLoading, setActivityLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number>();
  const [forcedRefreshes, setForcedRefreshes] = useState(0);
  const [chosenScope, setChosenScope] = useState(readScope);
  const busy = useRef(false);
  const level = useNotifications(activity);
  const wanted = useRef(level !== 'off');
  wanted.current = level !== 'off';
  const inFlight = useRef<Promise<void>>();

  const reloadState = useCallback(async () => {
    try {
      setState(await api.state());
      setStateError(undefined);
    } catch (error) {
      setStateError(messageOf(error));
    }
  }, [api]);

  const refreshActivity = useCallback(
    (force = false) => {
      if (force) setForcedRefreshes((n) => n + 1);
      if (inFlight.current && !force) return inFlight.current;
      const job = (async () => {
        setActivityLoading(true);
        try {
          const next = await api.activity(force);
          setActivity(next);
          setActivityError(undefined);
          setUpdatedAt(Date.now());
          busy.current = next.runs.some((r) => ACTIVE.includes(r.status));
        } catch (error) {
          setActivityError(messageOf(error));
        } finally {
          setActivityLoading(false);
          inFlight.current = undefined;
        }
      })();
      inFlight.current = job;
      return job;
    },
    [api],
  );

  useEffect(() => {
    void reloadState();
    void refreshActivity();
  }, [reloadState, refreshActivity]);

  useEffect(() => {
    if (!poll) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const schedule = () => {
      timer = setTimeout(async () => {
        // A hidden window is not looked at, unless someone asked to be told when something happens in it.
        if (!document.hidden || wanted.current) await refreshActivity();
        if (!stopped) schedule();
      }, busy.current ? BUSY_MS : QUIET_MS);
    };
    schedule();
    const onVisible = () => {
      if (!document.hidden) void refreshActivity();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [poll, refreshActivity]);

  // Looking at an account that has since been signed out would show nothing, so it counts as looking at all of them.
  const scope = chosenScope && (!state || state.accounts.some((a) => a.id === chosenScope)) ? chosenScope : undefined;
  const setScope = useCallback((accountId: string | undefined) => {
    writeScope(accountId);
    setChosenScope(accountId);
  }, []);

  const value = useMemo<AppCtx>(
    () => ({ api, state, stateError, reloadState, activity, activityError, activityLoading, updatedAt, refreshActivity, forcedRefreshes, scope, setScope }),
    [api, state, stateError, reloadState, activity, activityError, activityLoading, updatedAt, refreshActivity, forcedRefreshes, scope, setScope],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
