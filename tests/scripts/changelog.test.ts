import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { releaseNotes } from '../../scripts/changelog.mjs';

const log = `# Changelog

Notes for the top.

## [Unreleased]

## [0.2.0] - 2026-12-20

### Added
- Two.

## [0.1.10] - 2026-12-10

### Fixed
- Ten.

## [0.1.1] - 2026-12-08

### Added
- One.

### Fixed
- Another.

## [0.1.0] - 2026-12-01

- First.
`;

describe('releaseNotes', () => {
  it('gives the section of that version, without its heading and without the next version', () => {
    expect(releaseNotes(log, '0.1.1')).toBe('### Added\n- One.\n\n### Fixed\n- Another.');
  });

  it('reads the first and the last section', () => {
    expect(releaseNotes(log, '0.2.0')).toBe('### Added\n- Two.');
    expect(releaseNotes(log, '0.1.0')).toBe('- First.');
  });

  it('does not mistake one version for another that starts the same', () => {
    expect(releaseNotes(log, '0.1.1')).not.toContain('Ten.');
    expect(releaseNotes(log, '0.1')).toBeNull();
    expect(releaseNotes(log, '0.1.10')).toBe('### Fixed\n- Ten.');
  });

  it('gives nothing for a version that has no section, or a section with nothing in it', () => {
    expect(releaseNotes(log, '9.9.9')).toBeNull();
    expect(releaseNotes(log, 'Unreleased')).toBeNull();
  });

  it('takes a heading without brackets or a date', () => {
    expect(releaseNotes('## 1.0.0\n\n- Plain.\n', '1.0.0')).toBe('- Plain.');
  });

  it('treats the version as text, not as a pattern', () => {
    expect(releaseNotes('## [0.1.1]\n- x\n', '0.1.1|.*')).toBeNull();
    expect(releaseNotes('## [0x1y1]\n- x\n', '0.1.1')).toBeNull();
  });

  it('copes with Windows line endings', () => {
    expect(releaseNotes('## [1.0.0]\r\n\r\n- A.\r\n\r\n## [0.9.0]\r\n- B.\r\n', '1.0.0')).toBe('- A.');
  });
});

describe('this repository', () => {
  it('has release notes for the version in package.json, so a release is never published without them', () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const notes = releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version);
    expect(notes, `CHANGELOG.md needs a "## [${version}]" section`).toBeTruthy();
  });
});
