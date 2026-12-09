// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../web/src/api';

const respond = (body: unknown = {}, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

function stub() {
  const fetchMock = vi.fn().mockImplementation(async () => respond([]));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const headersOf = (mock: ReturnType<typeof vi.fn>, call = 0) => (mock.mock.calls[call][1]?.headers ?? {}) as Record<string, string>;

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { ztPilot?: unknown }).ztPilot;
});

describe('the api client and the app token', () => {
  it('sends no authorization when there is no token', async () => {
    const mock = stub();
    await api.state();
    expect(headersOf(mock).authorization).toBeUndefined();
  });

  it('sends the token on a read', async () => {
    (window as { ztPilot?: unknown }).ztPilot = { token: 't0k' };
    const mock = stub();
    await api.state();
    expect(headersOf(mock).authorization).toBe('Bearer t0k');
  });

  it('sends the token and the json type on a change', async () => {
    (window as { ztPilot?: unknown }).ztPilot = { token: 't0k' };
    const mock = stub();
    mock.mockImplementation(async () => respond({}));
    await api.addAccount({ provider: 'github', token: 'x' });
    expect(headersOf(mock)).toMatchObject({ authorization: 'Bearer t0k', 'content-type': 'application/json' });
  });

  it('sends the token on a delete', async () => {
    (window as { ztPilot?: unknown }).ztPilot = { token: 't0k' };
    const mock = stub();
    mock.mockImplementation(async () => respond(null, 204));
    await api.removeAccount('a1');
    expect(headersOf(mock).authorization).toBe('Bearer t0k');
  });

  it('never puts the token in the address', async () => {
    (window as { ztPilot?: unknown }).ztPilot = { token: 't0k' };
    const mock = stub();
    await api.state();
    await api.repos('a1', true);
    await api.activity(true);
    for (const call of mock.mock.calls) expect(String(call[0])).not.toContain('t0k');
  });
});

describe('the branches call', () => {
  it('asks for the default branch alone unless told otherwise, with the names encoded', async () => {
    const mock = stub();
    await api.branches('acc_1', 'o/r');
    expect(mock.mock.calls[0][0]).toBe('/api/branches?account=acc_1&repo=o%2Fr');
  });

  it('asks for every branch, and for a fresh look, when told to', async () => {
    const mock = stub();
    await api.branches('acc_1', 'o/r', { all: true, refresh: true });
    expect(mock.mock.calls[0][0]).toBe('/api/branches?account=acc_1&repo=o%2Fr&all=1&refresh=1');
  });
});
