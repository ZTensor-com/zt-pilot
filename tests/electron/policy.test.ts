import { describe, expect, it } from 'vitest';
import { cleanBadge, cleanNotice, isAppUrl, isSafeExternal, newToken } from '../../electron/policy';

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

describe('cleanNotice', () => {
  it('keeps a short title and body and an in-app path', () => {
    expect(cleanNotice({ title: 'Failed: o/r', body: 'CI on main', path: '/run?account=a&repo=r&run=1' })).toEqual({ title: 'Failed: o/r', body: 'CI on main', path: '/run?account=a&repo=r&run=1' });
  });
  it('cuts what is too long, so a hostile repository name cannot fill the screen', () => {
    const notice = cleanNotice({ title: 'x'.repeat(500), body: 'y'.repeat(500), path: '/' })!;
    expect(notice.title.length).toBeLessThanOrEqual(120);
    expect(notice.body.length).toBeLessThanOrEqual(240);
  });
  it('turns a path that leaves the app into the front page, and refuses what is not a notice', () => {
    for (const path of ['https://evil.test/', '//evil.test', 'javascript:alert(1)', '..', 7]) {
      expect(cleanNotice({ title: 't', body: 'b', path })!.path, String(path)).toBe('/');
    }
    for (const input of [null, 'x', 5, {}, { title: 5, body: 'b' }, { title: '', body: 'b' }]) expect(cleanNotice(input), String(input)).toBeNull();
  });
  it('treats a missing body as empty', () => expect(cleanNotice({ title: 't' })).toEqual({ title: 't', body: '', path: '/' }));
});

describe('cleanBadge', () => {
  it('keeps a whole number from zero to a few hundred and turns anything else into nothing', () => {
    expect(cleanBadge(3)).toBe(3);
    expect(cleanBadge(0)).toBe(0);
    for (const value of [-1, 1.5, Number.NaN, Infinity, '3', null, 100000]) expect(cleanBadge(value), String(value)).toBe(0);
  });
});
