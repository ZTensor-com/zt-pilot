import { describe, expect, it } from 'vitest';
import { parseBuildInfo, releasePageUrl, updateMode } from '../../electron/build-info';

describe('parseBuildInfo', () => {
  it('reads what the build recorded', () => {
    expect(parseBuildInfo('{"githubClientId":"Ov23liAbCdEf123456","signed":true,"repository":"acme/pilot"}')).toEqual({ githubClientId: 'Ov23liAbCdEf123456', signed: true, repository: 'acme/pilot' });
  });
  it('treats a build that did not say as unsigned', () => {
    expect(parseBuildInfo('{}')).toEqual({ signed: false });
  });
  it('is unsigned only unless signed is exactly true', () => {
    expect(parseBuildInfo('{"signed":"yes"}').signed).toBe(false);
  });
  it('falls back to nothing on a missing or broken file', () => {
    expect(parseBuildInfo(undefined)).toEqual({ signed: false });
    expect(parseBuildInfo('not json')).toEqual({ signed: false });
    expect(parseBuildInfo('[1]')).toEqual({ signed: false });
  });
  it('drops a repository or client id that does not look right', () => {
    expect(parseBuildInfo('{"repository":"https://evil.example/x","githubClientId":"has spaces"}')).toEqual({ signed: false });
    expect(parseBuildInfo('{"repository":"a/b/c"}')).toEqual({ signed: false });
  });
});

describe('updateMode', () => {
  it('installs itself only when signed', () => expect(updateMode({ signed: true, repository: 'a/b' })).toBe('install'));
  it('sends an unsigned build to the release page, which macOS would not let it replace itself from', () => expect(updateMode({ signed: false, repository: 'a/b' })).toBe('page'));
  it('has nothing to offer when it does not know its repository', () => expect(updateMode({ signed: false })).toBe('none'));
  it('still installs when signed even without a known repository', () => expect(updateMode({ signed: true })).toBe('install'));
});

describe('releasePageUrl', () => {
  it('points at the release of that version', () => expect(releasePageUrl({ signed: false, repository: 'acme/pilot' }, '0.2.0')).toBe('https://github.com/acme/pilot/releases/tag/v0.2.0'));
  it('falls back to the releases list when the version looks odd', () => expect(releasePageUrl({ signed: false, repository: 'acme/pilot' }, '../x?y')).toBe('https://github.com/acme/pilot/releases'));
  it('is undefined without a repository', () => expect(releasePageUrl({ signed: false }, '0.2.0')).toBeUndefined());
});
