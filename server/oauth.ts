/** GitHub's device flow: the person approves on github.com with a short code, and no secret or callback is needed. */

export class OAuthError extends Error {}

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type DevicePoll =
  | { status: 'pending'; interval?: number }
  | { status: 'granted'; token: string }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'error'; message: string };

export interface GithubDeviceApi {
  start(clientId: string, scope: string): Promise<DeviceCode>;
  poll(clientId: string, deviceCode: string): Promise<DevicePoll>;
}

const GITHUB = 'https://github.com';
const GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

const START_WORDS: Record<string, string> = {
  device_flow_disabled: 'Device Flow is off for this OAuth app. Turn on "Enable Device Flow" in its settings on GitHub, then try again.',
  incorrect_client_credentials: 'GitHub does not know that client ID. Check it against the OAuth app on GitHub and try again.',
};

async function post(fetchImpl: typeof fetch, path: string, fields: Record<string, string>): Promise<Record<string, any>> {
  let response: Response;
  try {
    response = await fetchImpl(`${GITHUB}${path}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new OAuthError(timedOut ? 'GitHub took too long to answer.' : `Could not reach GitHub (${(error as Error).message}).`);
  }
  try {
    return (await response.json()) as Record<string, any>;
  } catch {
    throw new OAuthError(`GitHub answered ${response.status} with something that is not JSON.`);
  }
}

export function createGithubDeviceApi(fetchImpl: typeof fetch = fetch): GithubDeviceApi {
  return {
    async start(clientId, scope) {
      const body = await post(fetchImpl, '/login/device/code', { client_id: clientId, scope });
      if (body.error) throw new OAuthError(START_WORDS[body.error] ?? body.error_description ?? `GitHub refused to start the sign-in (${body.error}).`);
      if (!body.device_code || !body.user_code || !body.verification_uri) throw new OAuthError('GitHub sent an answer that is missing the sign-in code.');
      return { deviceCode: body.device_code, userCode: body.user_code, verificationUri: body.verification_uri, expiresIn: Number(body.expires_in) || 900, interval: Number(body.interval) || 5 };
    },
    async poll(clientId, deviceCode) {
      let body: Record<string, any>;
      try {
        body = await post(fetchImpl, '/login/oauth/access_token', { client_id: clientId, device_code: deviceCode, grant_type: GRANT });
      } catch {
        // A dropped connection is not a refusal: ask again at the next interval.
        return { status: 'pending' };
      }
      if (typeof body.access_token === 'string' && body.access_token) return { status: 'granted', token: body.access_token };
      switch (body.error) {
        case 'authorization_pending':
          return { status: 'pending' };
        case 'slow_down':
          return { status: 'pending', interval: Number(body.interval) || undefined };
        case 'expired_token':
          return { status: 'expired' };
        case 'access_denied':
          return { status: 'denied' };
        default:
          return { status: 'error', message: body.error_description ?? `GitHub refused the sign-in (${body.error ?? 'no reason given'}).` };
      }
    },
  };
}
