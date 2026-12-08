import { describe, expect, it, vi } from 'vitest';
import { createGithubDeviceApi, OAuthError } from '../../server/oauth';

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('GitHub device flow requests', () => {
  it('asks for a code with the client id and scope, as a form, and reads the answer', async () => {
    const fetch = vi.fn().mockResolvedValue(reply({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }));
    const code = await createGithubDeviceApi(fetch).start('Iv1.abc12345', 'repo');
    expect(code).toEqual({ deviceCode: 'dc', userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 5 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://github.com/login/device/code');
    expect(init.method).toBe('POST');
    expect(init.headers.accept).toBe('application/json');
    expect(String(init.body)).toBe('client_id=Iv1.abc12345&scope=repo');
  });

  it('says what to switch on when Device Flow is off, and when the client id is unknown', async () => {
    const off = createGithubDeviceApi(vi.fn().mockResolvedValue(reply({ error: 'device_flow_disabled' })));
    await expect(off.start('x', 'repo')).rejects.toThrow(/Enable Device Flow/);
    const unknown = createGithubDeviceApi(vi.fn().mockResolvedValue(reply({ error: 'incorrect_client_credentials' })));
    await expect(unknown.start('x', 'repo')).rejects.toThrow(/client ID/);
  });

  it('reports a network failure in words', async () => {
    const api = createGithubDeviceApi(vi.fn().mockRejectedValue(new Error('offline')));
    await expect(api.start('x', 'repo')).rejects.toBeInstanceOf(OAuthError);
  });

  it('polls with the device code and the device grant type', async () => {
    const fetch = vi.fn().mockResolvedValue(reply({ access_token: 'gho_secret', token_type: 'bearer', scope: 'repo' }));
    expect(await createGithubDeviceApi(fetch).poll('cid', 'dc')).toEqual({ status: 'granted', token: 'gho_secret' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://github.com/login/oauth/access_token');
    expect(String(init.body)).toBe('client_id=cid&device_code=dc&grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code');
  });

  it.each([
    [{ error: 'authorization_pending' }, { status: 'pending' }],
    [{ error: 'slow_down', interval: 10 }, { status: 'pending', interval: 10 }],
    [{ error: 'expired_token' }, { status: 'expired' }],
    [{ error: 'access_denied' }, { status: 'denied' }],
  ])('reads %j as %j', async (body, expected) => {
    expect(await createGithubDeviceApi(vi.fn().mockResolvedValue(reply(body))).poll('c', 'd')).toEqual(expected);
  });

  it('treats anything else as an error with GitHub\'s reason, and a dropped connection as still waiting', async () => {
    const odd = await createGithubDeviceApi(vi.fn().mockResolvedValue(reply({ error: 'incorrect_device_code', error_description: 'Bad code.' }))).poll('c', 'd');
    expect(odd).toEqual({ status: 'error', message: 'Bad code.' });
    expect(await createGithubDeviceApi(vi.fn().mockRejectedValue(new Error('offline'))).poll('c', 'd')).toEqual({ status: 'pending' });
  });
});
