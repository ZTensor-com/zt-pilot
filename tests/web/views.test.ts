// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { deleteView, MAX_VIEWS, queryOf, readViews, saveView, VIEWS_KEY } from '../../web/src/lib/views';

beforeEach(() => window.localStorage.clear());

describe('queryOf', () => {
  it('keeps the filters that make a view, in a fixed order, and drops the rest and the empty ones', () => {
    const params = new URLSearchParams('q=fix&branch=main&junk=1&version=&view=runs&person=ada');
    expect(queryOf(params)).toBe('branch=main&person=ada&q=fix&view=runs');
  });
  it('is the same for the same filters however they were typed', () => {
    expect(queryOf(new URLSearchParams('a=1&branch=x&status=failed'))).toBe(queryOf(new URLSearchParams('status=failed&branch=x')));
  });
  it('is empty with no filters', () => expect(queryOf(new URLSearchParams())).toBe(''));
});

describe('saved views', () => {
  it('starts empty', () => expect(readViews()).toEqual([]));

  it('keeps a view by name, and keeps it between reads', () => {
    saveView('Failing on main', 'branch=main&status=failed');
    expect(readViews()).toEqual([{ name: 'Failing on main', query: 'branch=main&status=failed' }]);
  });

  it('replaces a view saved again under the same name, ignoring case and spaces at the ends', () => {
    saveView('Main', 'branch=main');
    saveView('  main ', 'branch=main&status=failed');
    expect(readViews()).toEqual([{ name: 'main', query: 'branch=main&status=failed' }]);
  });

  it('keeps views in the order they were first saved', () => {
    saveView('B', 'q=b');
    saveView('A', 'q=a');
    expect(readViews().map((v) => v.name)).toEqual(['B', 'A']);
  });

  it('refuses a view with no name or no filters, and cuts a long name', () => {
    expect(saveView('   ', 'q=a')).toBe(false);
    expect(saveView('Empty', '')).toBe(false);
    expect(readViews()).toEqual([]);
    saveView('x'.repeat(100), 'q=a');
    expect(readViews()[0].name).toHaveLength(40);
  });

  it('keeps only so many, and says no to one more', () => {
    for (let i = 0; i < MAX_VIEWS; i++) expect(saveView(`v${i}`, `q=${i}`)).toBe(true);
    expect(saveView('one too many', 'q=x')).toBe(false);
    expect(readViews()).toHaveLength(MAX_VIEWS);
    expect(saveView('v0', 'q=changed')).toBe(true);
  });

  it('deletes a view by name', () => {
    saveView('A', 'q=a');
    saveView('B', 'q=b');
    deleteView('a');
    expect(readViews().map((v) => v.name)).toEqual(['B']);
  });

  it('ignores storage that is damaged, or holds something else', () => {
    for (const bad of ['not json', '{"a":1}', '[1,2]', '[{"name":5,"query":"q=a"}]', '[{"name":"ok"}]', 'null']) {
      window.localStorage.setItem(VIEWS_KEY, bad);
      expect(readViews(), bad).toEqual([]);
    }
  });

  it('drops the bad entries from storage that is partly good, and re-cleans a stored query', () => {
    window.localStorage.setItem(VIEWS_KEY, JSON.stringify([{ name: 'ok', query: 'status=failed&junk=1' }, { name: 5, query: 'q=a' }]));
    expect(readViews()).toEqual([{ name: 'ok', query: 'status=failed' }]);
  });
});
