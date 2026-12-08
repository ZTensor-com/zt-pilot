import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Activity, AppState } from '../../shared/types';
import { messageOf, type Api } from './api';
import { ACTIVE } from './lib/derive';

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
  const busy = useRef(false);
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
        if (!document.hidden) await refreshActivity();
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

  const value = useMemo<AppCtx>(
    () => ({ api, state, stateError, reloadState, activity, activityError, activityLoading, updatedAt, refreshActivity }),
    [api, state, stateError, reloadState, activity, activityError, activityLoading, updatedAt, refreshActivity],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
