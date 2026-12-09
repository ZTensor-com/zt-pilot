import { describe, expect, it } from 'vitest';
import { pickVersionFiles, SOURCES, versionFrom } from '../../server/manifest';

describe('versionFrom', () => {
  it('lists the files in the order they are tried, pom.xml first', () => {
    expect(SOURCES[0]).toBe('pom.xml');
    expect(SOURCES).toEqual(expect.arrayContaining(['package.json', 'gradle.properties', 'build.gradle', 'build.gradle.kts', 'Cargo.toml', 'pyproject.toml']));
  });

  it('reads pom.xml with the pom reader', () => {
    expect(versionFrom('pom.xml', '<project><version>1.2.3</version></project>')).toBe('1.2.3');
  });

  describe('package.json', () => {
    it('reads the version', () => expect(versionFrom('package.json', '{"name":"a","version":"1.4.0"}')).toBe('1.4.0'));
    it('is null without one, or when it is not text, or not JSON', () => {
      expect(versionFrom('package.json', '{"name":"a","private":true}')).toBeNull();
      expect(versionFrom('package.json', '{"version":7}')).toBeNull();
      expect(versionFrom('package.json', '{"version":"has space"}')).toBeNull();
      expect(versionFrom('package.json', 'not json')).toBeNull();
      expect(versionFrom('package.json', '[1,2]')).toBeNull();
      expect(versionFrom('package.json', 'null')).toBeNull();
    });
    it('only looks at the top level, not a dependency that has a version', () => {
      expect(versionFrom('package.json', '{"dependencies":{"x":{"version":"9.9.9"}}}')).toBeNull();
    });
  });

  describe('gradle.properties', () => {
    it('reads version=', () => expect(versionFrom('gradle.properties', 'a=b\nversion=1.0.0\nc=d')).toBe('1.0.0'));
    it('allows spaces and a colon', () => {
      expect(versionFrom('gradle.properties', 'version = 2.0.0')).toBe('2.0.0');
      expect(versionFrom('gradle.properties', 'version: 2.1.0')).toBe('2.1.0');
    });
    it('does not take a key that only ends in version, or a comment', () => {
      expect(versionFrom('gradle.properties', 'kotlinVersion=1.9.0\n# version=7.7.7\n! version=8.8.8')).toBeNull();
    });
  });

  describe('build.gradle and build.gradle.kts', () => {
    it('reads a quoted version at the start of a line', () => {
      expect(versionFrom('build.gradle', "plugins { id 'java' }\nversion = '1.2.3'\n")).toBe('1.2.3');
      expect(versionFrom('build.gradle', "version '1.2.4'")).toBe('1.2.4');
      expect(versionFrom('build.gradle.kts', 'version = "2.3.4"')).toBe('2.3.4');
    });
    it('ignores an indented version inside another block, and one that is computed', () => {
      expect(versionFrom('build.gradle', "dependencies {\n  version = '1.0.0'\n}")).toBeNull();
      expect(versionFrom('build.gradle', 'version = project.property("v")')).toBeNull();
      expect(versionFrom('build.gradle.kts', 'version = "$base-SNAPSHOT"')).toBeNull();
    });
  });

  describe('Cargo.toml', () => {
    it('reads the package version', () => expect(versionFrom('Cargo.toml', '[package]\nname = "a"\nversion = "0.3.0"\n[dependencies]\nx = "1"')).toBe('0.3.0'));
    it('reads a workspace package version', () => expect(versionFrom('Cargo.toml', '[workspace.package]\nversion = "1.0.0"')).toBe('1.0.0'));
    it('does not take a version from a dependency table', () => {
      expect(versionFrom('Cargo.toml', '[dependencies.serde]\nversion = "1.0"\n')).toBeNull();
    });
    it('is null when the package takes its version from the workspace', () => {
      expect(versionFrom('Cargo.toml', '[package]\nname = "a"\nversion.workspace = true\n')).toBeNull();
    });
  });

  describe('pyproject.toml', () => {
    it('reads [project] and [tool.poetry]', () => {
      expect(versionFrom('pyproject.toml', '[project]\nname = "a"\nversion = "1.0.0"')).toBe('1.0.0');
      expect(versionFrom('pyproject.toml', '[tool.poetry]\nversion = "0.2.0"')).toBe('0.2.0');
    });
    it('is null when the version is dynamic', () => {
      expect(versionFrom('pyproject.toml', '[project]\nname = "a"\ndynamic = ["version"]')).toBeNull();
    });
    it('accepts single quotes and a trailing comment', () => {
      expect(versionFrom('pyproject.toml', "[project]\nversion = '1.0.1' # release")).toBe('1.0.1');
    });
  });

  it('is null for a file it does not know', () => expect(versionFrom('README.md', 'version=1.0.0')).toBeNull());

  it('cuts a version that is far too long', () => {
    expect(versionFrom('package.json', JSON.stringify({ version: 'v'.repeat(500) }))).toBeNull();
  });

  it('stays fast on hostile input', () => {
    const start = Date.now();
    const lines = ['[package]', 'version = "', 'a'.repeat(250_000)].join('\n');
    versionFrom('Cargo.toml', lines);
    versionFrom('gradle.properties', `version${' '.repeat(250_000)}`);
    versionFrom('build.gradle', `version ${"'".repeat(250_000)}`);
    versionFrom('package.json', `{"version":${'['.repeat(100_000)}`);
    versionFrom('pyproject.toml', '[project]\n' + 'version = '.repeat(25_000));
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe('pickVersionFiles', () => {
  it('keeps only the files that can say a version, nearest the top first', () => {
    expect(pickVersionFiles(['README.md', 'app/src/main.ts', 'app/package.json', 'package.json', 'api/pom.xml'])).toEqual(['package.json', 'api/pom.xml', 'app/package.json']);
  });
  it('puts pom.xml before package.json at the same depth, then orders by path', () => {
    expect(pickVersionFiles(['web/package.json', 'api/package.json', 'svc/pom.xml'])).toEqual(['svc/pom.xml', 'api/package.json', 'web/package.json']);
  });
  it('skips what is not the project itself: dependencies, builds, examples, tests, hidden folders', () => {
    expect(pickVersionFiles(['node_modules/x/package.json', 'vendor/a/package.json', 'dist/package.json', 'examples/a/package.json', 'test/fixtures/package.json', '.github/package.json', 'app/node_modules/y/package.json', 'app/package.json'])).toEqual(['app/package.json']);
  });
  it('does not look deeper than three folders', () => {
    expect(pickVersionFiles(['a/b/c/package.json', 'a/b/c/d/package.json'])).toEqual(['a/b/c/package.json']);
  });
  it('is not fooled by a file that only ends the same way', () => {
    expect(pickVersionFiles(['app/my-package.json', 'app/xpom.xml', 'app/package.json.bak'])).toEqual([]);
  });
  it('gives at most five', () => {
    expect(pickVersionFiles(Array.from({ length: 20 }, (_, i) => `s${i}/package.json`))).toHaveLength(5);
  });
  it('is empty for nothing', () => expect(pickVersionFiles([])).toEqual([]));
});
