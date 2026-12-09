import { canNotify, useNotifyLevel } from '../notifications';
import type { NotifyLevel } from '../lib/notify';

const OPTIONS: { value: NotifyLevel; label: string; note: string }[] = [
  { value: 'important', label: 'Only what needs me', note: 'A run that fails on its default branch, or waits for someone to approve it.' },
  { value: 'all', label: 'Every result', note: 'Also failures on other branches, and runs that pass.' },
  { value: 'off', label: 'Off', note: 'No notifications and no number on the Dock icon.' },
];

/** What to be told about, as a system notification and a number on the Dock icon. Kept on this device. */
export function Notifications() {
  const [level, setLevel] = useNotifyLevel();
  return (
    <>
      <div className="section-head">
        <h2>Notifications</h2>
        <p className="lead">Hear about a run without keeping this window in front. The Dock icon shows how many workflows are failing on their default branch or waiting for someone.</p>
      </div>
      {!canNotify() ? (
        <p className="faint">Notifications are part of the desktop app. Open ZT Pilot from the desktop app to turn them on.</p>
      ) : (
        <>
          <fieldset className="theme-options">
            <legend className="visually-hidden">What to be told about</legend>
            {OPTIONS.map((o) => (
              <label key={o.value} className="theme-option">
                <input type="radio" className="visually-hidden" name="notify" value={o.value} checked={level === o.value} onChange={() => setLevel(o.value)} />
                <span className="theme-label">{o.label}</span>
                <span className="theme-note">{o.note}</span>
              </label>
            ))}
          </fieldset>
          <p className="faint theme-now">ZT Pilot has to be running to notice a run. Its window can be closed or hidden. macOS asks the first time, and you can change it under System Settings, Notifications.</p>
        </>
      )}
    </>
  );
}
