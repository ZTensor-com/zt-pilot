import { useEffect, useRef, useState } from 'react';
import type { AccountInfo, SignInFlow } from '../../../shared/types';
import { messageOf } from '../api';
import { useApp } from '../context';

const POLL_MS = 3000;
const NEW_APP = 'https://github.com/settings/applications/new';

type Phase = { name: 'idle' } | { name: 'starting' } | { name: 'waiting'; flow: SignInFlow } | { name: 'failed'; message: string };

/** Sign in with GitHub's device flow: show a short code, the person approves on github.com, and the account appears. */
export function GithubSignIn({ onAdded, again }: { onAdded: (account: AccountInfo) => Promise<void>; /** Set to sign an account in again: a shorter form with no setup, naming the account. */ again?: { login: string } }) {
  const { api, state, reloadState } = useApp();
  const client = state?.oauth.github;
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  const [copied, setCopied] = useState(false);
  const [clientId, setClientId] = useState('');
  const [saving, setSaving] = useState(false);
  const [setupError, setSetupError] = useState<string>();
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const waitingId = phase.name === 'waiting' ? phase.flow.id : undefined;
  useEffect(() => {
    if (!waitingId) return;
    let checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const result = await api.checkSignIn(waitingId);
        if (!alive.current || result.status === 'pending') return;
        if (result.status === 'done') {
          setPhase({ name: 'idle' });
          await onAdded(result.account);
        } else if (result.status === 'denied') setPhase({ name: 'failed', message: 'You did not approve the sign-in on GitHub.' });
        else if (result.status === 'expired') setPhase({ name: 'failed', message: 'The code ran out before it was approved.' });
        else if (result.status === 'error') setPhase({ name: 'failed', message: result.message });
      } catch (e) {
        if (alive.current) setPhase({ name: 'failed', message: messageOf(e) });
      } finally {
        checking = false;
      }
    }, POLL_MS);
    return () => clearInterval(timer);
    // The poll belongs to one flow; a new flow id is the only reason to restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingId, api]);

  const start = async () => {
    setPhase({ name: 'starting' });
    setCopied(false);
    try {
      setPhase({ name: 'waiting', flow: await api.startSignIn() });
    } catch (e) {
      setPhase({ name: 'failed', message: messageOf(e) });
    }
  };

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setSetupError(undefined);
    try {
      await api.saveGithubClientId(clientId);
      setClientId('');
      await reloadState();
    } catch (e) {
      setSetupError(messageOf(e));
    } finally {
      setSaving(false);
    }
  };

  const setup = (
    <details className="more-options" open={client?.configured ? undefined : true}>
      <summary>{client?.configured ? 'GitHub OAuth app' : 'Set up sign-in with GitHub'}</summary>
      {client?.source === 'env' ? (
        <p className="field-help">The client ID was set when the server started.</p>
      ) : (
        <div className="field">
          {!client?.configured && (
            <ol className="field-help steps">
              <li>
                <a href={NEW_APP} target="_blank" rel="noreferrer noopener">
                  Register an OAuth app on GitHub
                </a>
                . Any name works, and the homepage and callback addresses can be http://localhost:4750.
              </li>
              <li>Tick “Enable Device Flow” and save.</li>
              <li>Copy its client ID here. It is not a secret.</li>
            </ol>
          )}
          <label htmlFor="client-id">Client ID</label>
          <div className="inline-field">
            <input
              id="client-id"
              name="clientId"
              autoComplete="off"
              spellCheck={false}
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (clientId.trim()) void save();
                }
              }}
              aria-invalid={setupError ? true : undefined}
              aria-describedby={setupError ? 'client-id-error' : undefined}
              placeholder={client?.configured ? 'Replace the saved client ID' : 'Iv1.… or Ov23…'}
            />
            <button type="button" className="btn" onClick={() => void save()} disabled={saving || !clientId.trim()}>
              {saving ? 'Saving' : 'Save'}
            </button>
          </div>
          {setupError && (
            <p id="client-id-error" className="field-error" role="alert">
              {setupError}
            </p>
          )}
          {client?.configured && (
            <p>
              <button type="button" className="btn btn--quiet" onClick={() => { setClientId(''); void api.saveGithubClientId('').then(reloadState, (e) => setSetupError(messageOf(e))); }}>
                Forget client ID
              </button>
            </p>
          )}
        </div>
      )}
    </details>
  );

  return (
    <div className="signin">
      {client?.configured && phase.name !== 'waiting' && (
        <>
          <button type="button" className={again ? 'btn signin-start' : 'btn btn--primary signin-start'} onClick={() => void start()} disabled={phase.name === 'starting'} aria-busy={phase.name === 'starting'}>
            {phase.name === 'starting' ? 'Asking GitHub for a code' : again ? `Sign in again as ${again.login}` : 'Sign in with GitHub'}
          </button>
          {!again && <p className="field-help">GitHub shows a short code. You enter it on github.com and approve; ZT Pilot only reads workflow runs.</p>}
        </>
      )}

      {phase.name === 'waiting' && (
        <div className="device" role="status" aria-live="polite">
          <p className="device-step">Go to GitHub and enter this code.</p>
          <p className="device-code measured" aria-label={`Code ${phase.flow.userCode.split('').join(' ')}`}>
            {phase.flow.userCode}
          </p>
          <p className="device-actions">
            <a className="btn" href={phase.flow.verificationUri} target="_blank" rel="noreferrer noopener">
              Open github.com
            </a>
            <button type="button" className="btn btn--quiet" onClick={() => void copy(phase.flow.userCode)}>
              {copied ? 'Copied' : 'Copy the code'}
            </button>
            <button type="button" className="btn btn--quiet" onClick={() => setPhase({ name: 'idle' })}>
              Cancel
            </button>
          </p>
          <p className="field-help">Waiting for you to approve. The code works until {new Date(phase.flow.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>
        </div>
      )}

      {phase.name === 'failed' && (
        <p className="banner banner--bad" role="alert">
          {phase.message}
        </p>
      )}

      {!again && setup}
      {!again && <p className="or-paste">Or paste a token</p>}
    </div>
  );
}
