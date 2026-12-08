import { describe, expect, it } from 'vitest';
import { isAppUrl, isSafeExternal, newToken } from '../../electron/policy';

describe('newToken', () => {
  it('is long and different every time', () => {
    const a = newToken();
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(newToken()).not.toBe(a);
  });
});

describe('isAppUrl', () => {
  const origin = 'http://127.0.0.1:5000';
  it("accepts the app's own address", () => expect(isAppUrl('http://127.0.0.1:5000/settings?x=1', origin)).toBe(true));
  it('refuses another port, another host, and other schemes', () => {
    for (const url of ['http://127.0.0.1:5001/', 'http://localhost:5000/', 'https://example.com/', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url']) {
      expect(isAppUrl(url, origin), url).toBe(false);
    }
  });
});

describe('isSafeExternal', () => {
  it('accepts a plain https address', () => expect(isSafeExternal('https://github.com/login/device')).toBe(true));
  it('refuses everything else', () => {
    for (const url of ['http://github.com', 'file:///x', 'javascript:alert(1)', 'ftp://x', 'https://user:pw@github.com', 'not a url']) {
      expect(isSafeExternal(url), url).toBe(false);
    }
  });
});
