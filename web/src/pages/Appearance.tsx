import { Icon, type IconName } from '../components/Icon';
import { usePreference, type ThemePreference } from '../theme';

const OPTIONS: { value: ThemePreference; label: string; note: string; icon: IconName }[] = [
  { value: 'light', label: 'Light', note: 'Always light.', icon: 'sun' },
  { value: 'dark', label: 'Dark', note: 'Always dark.', icon: 'moon' },
  { value: 'system', label: 'System', note: 'Follows this device, and changes when it does.', icon: 'monitor' },
];

/** A small swatch of the page in a colourway: two lines of text and an accent. Any element with data-theme shows that colourway. */
function Swatch({ theme }: { theme: 'light' | 'dark' }) {
  return (
    <span className="swatch-half" data-theme={theme}>
      <i />
      <i />
      <i />
    </span>
  );
}

export function Appearance() {
  const { preference, theme, setPreference } = usePreference();
  return (
    <>
      <div className="section-head">
        <h2>Appearance</h2>
        <p className="lead">Choose how ZT Pilot looks. The choice is kept on this device.</p>
      </div>
      <fieldset className="theme-options">
        <legend className="visually-hidden">Theme</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} className="theme-option">
            <input type="radio" className="visually-hidden" name="theme" value={o.value} checked={preference === o.value} onChange={() => setPreference(o.value)} />
            <span className="theme-swatch" aria-hidden="true">
              {o.value === 'system' ? (
                <>
                  <Swatch theme="dark" />
                  <Swatch theme="light" />
                </>
              ) : (
                <Swatch theme={o.value} />
              )}
            </span>
            <span className="theme-label">
              <Icon name={o.icon} size={16} />
              {o.label}
            </span>
            <span className="theme-note">{o.note}</span>
          </label>
        ))}
      </fieldset>
      <p className="faint theme-now" role="status">
        {preference === 'system' ? `This device is set to ${theme}, so ZT Pilot is showing the ${theme} theme.` : `ZT Pilot is showing the ${theme} theme.`}
      </p>
    </>
  );
}
