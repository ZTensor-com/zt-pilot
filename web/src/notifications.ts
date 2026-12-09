import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { Activity } from '../../shared/types';
import { badgeCount, isLevel, noticesFor, NOTIFY_KEY, runEvents, type NotifyLevel } from './lib/notify';

/** Only the desktop app can show system notifications, so elsewhere the default is off and the setting says why. */
export const canNotify = (): boolean => typeof window !== 'undefined' && typeof window.ztPilot?.notify === 'function';

/** Held only when the browser refuses to store the choice, so it still lasts until the page closes. */
let unsaved: NotifyLevel | undefined;

export function readLevel(): NotifyLevel {
  try {
    const saved = window.localStorage.getItem(NOTIFY_KEY);
    if (isLevel(saved)) return saved;
  } catch {
    if (unsaved) return unsaved;
  }
  return canNotify() ? 'important' : 'off';
}

const listeners = new Set<() => void>();
export function saveLevel(level: NotifyLevel): void {
  try {
    window.localStorage.setItem(NOTIFY_KEY, level);
  } catch {
    unsaved = level;
  }
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function useNotifyLevel(): [NotifyLevel, (level: NotifyLevel) => void] {
  const level = useSyncExternalStore(subscribe, readLevel);
  return [level, useCallback((next: NotifyLevel) => saveLevel(next), [])];
}

/** Compares each new look at the activity with the one before and hands the news to the desktop shell, with the Dock badge. */
export function useNotifications(activity: Activity | undefined): NotifyLevel {
  const [level] = useNotifyLevel();
  const previous = useRef<Activity>();
  useEffect(() => {
    if (!activity) return;
    const bridge = window.ztPilot;
    if (bridge?.notify) {
      for (const notice of noticesFor(runEvents(previous.current, activity, level))) void bridge.notify(notice);
      void bridge.setBadge?.(level === 'off' ? 0 : badgeCount(activity.runs));
    }
    previous.current = activity;
  }, [activity, level]);
  return level;
}
