export const RELEASES_URL = 'https://github.com/ZTensor-com/zt-pilot/releases';

/** Which version is running, and where it keeps what it knows. */
export function About() {
  return (
    <>
      <div className="section-head">
        <h2>About</h2>
        <p className="lead">ZT Pilot shows GitHub Actions and GitLab pipelines for every account you sign in with.</p>
      </div>
      <dl className="about">
        <div>
          <dt>Version</dt>
          <dd className="measured">{__APP_VERSION__}</dd>
        </div>
        <div>
          <dt>Your data</dt>
          <dd>
            Accounts and settings are kept on this computer, in the <span className="measured">.zt-pilot</span> folder of your home folder. Nothing is sent anywhere except to GitHub and GitLab.
          </dd>
        </div>
      </dl>
      <p>
        <a href={RELEASES_URL} target="_blank" rel="noreferrer noopener">
          Release notes
        </a>
      </p>
    </>
  );
}
