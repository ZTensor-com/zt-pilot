import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { AccountInfo, ProviderKind } from '../../../shared/types';
import { messageOf } from '../api';
import { GithubSignIn } from '../components/GithubSignIn';
import { Empty } from '../components/States';
import { useApp } from '../context';
import { count, formatMoment, PROVIDER_WORD } from '../lib/format';

const HELP: Record<ProviderKind, { create: string; link: string; needs: string[]; address: string }> = {
  github: {
    create: 'https://github.com/settings/personal-access-tokens/new',
    link: 'Create a GitHub token',
    needs: ['A fine-grained token with read-only access to Actions and Metadata on the repositories you want to follow.', 'Or a classic token with the repo scope, which also reads private repositories.'],
    address: 'https://github.example.com/api/v3',
  },
  gitlab: {
    create: 'https://gitlab.com/-/user_settings/personal_access_tokens',
    link: 'Create a GitLab token',
    needs: ['A personal access token with the read_api scope.', 'It reads pipelines and jobs; it cannot change anything.'],
    address: 'https://gitlab.example.com',
  },
};

export function Accounts() {
  const { state, reloadState, refreshActivity } = useApp();
  const accounts = state?.accounts ?? [];

  return (
    <>
      <div className="section-head">
        <h2>Accounts</h2>
        <p className="lead">Each login lets ZT Pilot read workflows for one account. Add as many as you use, on GitHub and on GitLab.</p>
      </div>

      <div className="accounts-layout">
        <section aria-labelledby="signed-in">
          <h3 id="signed-in">Signed in</h3>
          {accounts.length === 0 ? (
            <Empty title="No account yet.">Sign in on this page and its repositories become available to watch.</Empty>
          ) : (
            <table className="accounts">
              <caption className="visually-hidden">Signed in accounts</caption>
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col" className="col-branch">
                    Token can
                  </th>
                  <th scope="col" className="col-about">
                    Added
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <AccountRow key={a.id} account={a} onRemoved={async () => { await reloadState(); void refreshActivity(true); }} />
                ))}
              </tbody>
            </table>
          )}
          {accounts.length > 0 && (
            <p className="next">
              <Link to="/settings/repositories" className="btn btn--primary">
                Choose repositories
              </Link>
            </p>
          )}
        </section>

        <div className="accounts-side">
          <AddAccount
            onAdded={async () => {
              await reloadState();
            }}
          />
        </div>
      </div>
    </>
  );
}

function AccountRow({ account, onRemoved }: { account: AccountInfo; onRemoved: () => Promise<void> }) {
  const { api } = useApp();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const host = account.baseUrl.replace(/^https?:\/\//, '');
  const standard = host === 'api.github.com' || host === 'gitlab.com';

  return (
    <tr>
      <th scope="row">
<div className="account-name">
        <span className="account-login">{account.login}</span>
        <span className="account-sub">
          <span className="tag">{PROVIDER_WORD[account.provider]}</span>
          {!standard && <span className="measured faint" title="API address">{host}</span>}
        </span>
        {account.name && <span className="faint">{account.name}</span>}
      </div>
</th>
      <td className="col-branch">
        {account.scopes === null ? (
          <span className="faint">{account.provider === 'github' ? 'Read access chosen on the token' : 'Read access to the API'}</span>
        ) : account.scopes.length === 0 ? (
          <span className="faint">No scopes</span>
        ) : (
          <span className="measured">{account.scopes.join(' ')}</span>
        )}
      </td>
      <td className="col-about">
        <span className="measured">{formatMoment(account.addedAt).slice(0, 10)}</span>
      </td>
      <td className="actions">
        {asking ? (
          <span className="confirm" role="group" aria-label={`Remove ${account.login}`}>
            <span className="faint">Forget this token?</span>
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api.removeAccount(account.id);
                  await onRemoved();
                } catch (e) {
                  setError(messageOf(e));
                  setBusy(false);
                }
              }}
            >
              {busy ? 'Removing' : 'Remove'}
            </button>
            <button type="button" className="btn btn--quiet" onClick={() => setAsking(false)} disabled={busy}>
              Keep
            </button>
          </span>
        ) : (
          <button type="button" className="btn btn--quiet" onClick={() => setAsking(true)}>
            Remove
          </button>
        )}
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
      </td>
    </tr>
  );
}

function AddAccount({ onAdded }: { onAdded: () => Promise<void> }) {
  const { api, state } = useApp();
  const [provider, setProvider] = useState<ProviderKind>('github');
  const [token, setToken] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [added, setAdded] = useState<AccountInfo>();
  const input = useRef<HTMLInputElement>(null);
  const help = HELP[provider];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setAdded(undefined);
    try {
      const account = await api.addAccount({ provider, token, ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}) });
      setAdded(account);
      setToken('');
      await onAdded();
    } catch (e) {
      setError(messageOf(e));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="add-title" className="add">
      <h3 id="add-title">Add an account</h3>
      <form onSubmit={submit} noValidate>
        <fieldset className="seg seg--block">
          <legend className="visually-hidden">Provider</legend>
          {(['github', 'gitlab'] as const).map((p) => (
            <button key={p} type="button" aria-pressed={provider === p} onClick={() => { setProvider(p); setError(undefined); }}>
              {PROVIDER_WORD[p]}
            </button>
          ))}
        </fieldset>

        {provider === 'github' && (
          <GithubSignIn
            onAdded={async (account) => {
              setAdded(account);
              await onAdded();
            }}
          />
        )}

        <div className="field">
          <label htmlFor="token">Access token</label>
          <input
            ref={input}
            id="token"
            name="token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'token-error token-help' : 'token-help'}
          />
          <div id="token-help" className="field-help">
            <ul>
              {help.needs.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
            <a href={help.create} target="_blank" rel="noreferrer noopener">
              {help.link}
            </a>
          </div>
          <p id="token-error" className="field-error" role={error ? 'alert' : undefined}>
            {error}
          </p>
        </div>

        <details className="more-options">
          <summary>{provider === 'github' ? 'GitHub Enterprise address' : 'Self-hosted GitLab address'}</summary>
          <div className="field">
            <label htmlFor="base">{provider === 'github' ? 'API address' : 'Address'}</label>
            <input id="base" name="baseUrl" type="url" inputMode="url" autoComplete="off" placeholder={help.address} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
            <p className="field-help">Leave it empty for {provider === 'github' ? 'github.com' : 'gitlab.com'}. The token is only sent to this address, which must be https.</p>
          </div>
        </details>

        <button type="submit" className={provider === 'github' && state?.oauth.github.configured ? 'btn' : 'btn btn--primary'} disabled={busy || !token.trim()} aria-busy={busy}>
          {busy ? 'Checking the token' : 'Check and add'}
        </button>
        <p className="faint saved-note">The token is kept in a file only you can read, in the .zt-pilot folder of your home folder. It is never shown again.</p>
      </form>
      {added && (
        <p className="banner banner--ok" role="status">
          Signed in as <strong>{added.login}</strong> on {PROVIDER_WORD[added.provider]}. <Link to={`/settings/repositories?account=${encodeURIComponent(added.id)}`}>Choose its repositories</Link>
        </p>
      )}
    </section>
  );
}
