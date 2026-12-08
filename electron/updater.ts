import { app, dialog, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { readBuildInfo, releasePageUrl, updateMode } from './build-info';
import { isSafeExternal } from './policy';

const SIX_HOURS = 6 * 60 * 60 * 1000;

/**
 * Looks for a newer release on GitHub when the app starts and every few hours after, and tells the person.
 * A signed build offers to download it and restart. An unsigned build cannot replace itself (macOS refuses), so it
 * offers the release page instead. Only an installed app does any of this: a copy run from the source tree has nothing to update.
 * A failure (offline, no releases yet) is logged and the app carries on.
 */
export function startUpdates(log: (message: string) => void = console.error): void {
  if (!app.isPackaged || process.env.ZT_PILOT_NO_UPDATES === '1') return;
  const info = readBuildInfo();
  const mode = updateMode(info);
  if (mode === 'none') return;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = mode === 'install';
  let told: string | undefined;

  const openPage = (version: string) => {
    const url = releasePageUrl(info, version);
    if (url && isSafeExternal(url)) void shell.openExternal(url);
  };

  autoUpdater.on('error', (error) => log(`Update failed: ${error.message}`));

  autoUpdater.on('update-available', (found) => {
    if (told === found.version) return; // Ask once per version per launch, not every six hours.
    told = found.version;
    const install = mode === 'install';
    void dialog
      .showMessageBox({
        type: 'info',
        message: `ZT Pilot ${found.version} is available`,
        detail: install ? 'Download it now. You choose when to restart.' : 'This copy of ZT Pilot is not signed, so it cannot update itself. Download the new version from the release page and drag it into Applications over this one.',
        buttons: [install ? 'Download' : 'Open the release page', 'Later'],
        defaultId: 0,
        cancelId: 1,
      })
      .then((choice) => {
        if (choice.response !== 0) return;
        if (!install) return openPage(found.version);
        autoUpdater.downloadUpdate().catch((error: Error) => {
          log(`Update failed: ${error.message}`);
          void dialog
            .showMessageBox({ type: 'warning', message: 'The update could not be installed', detail: 'You can still get it from the release page.', buttons: ['Open the release page', 'Close'], defaultId: 0, cancelId: 1 })
            .then((again) => again.response === 0 && openPage(found.version));
        });
      });
  });

  autoUpdater.on('update-downloaded', (done) => {
    void dialog
      .showMessageBox({ type: 'info', message: `ZT Pilot ${done.version} is ready`, detail: 'It installs when you quit. Restart now to use it straight away.', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1 })
      .then((choice) => {
        if (choice.response === 0) autoUpdater.quitAndInstall();
      });
  });

  const check = () => void autoUpdater.checkForUpdates().catch((error: Error) => log(`Update check failed: ${error.message}`));
  check();
  setInterval(check, SIX_HOURS).unref();
}
