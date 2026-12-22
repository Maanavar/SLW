import { describe, expect, it } from 'vitest';
import { savesLocally } from './offlineGuard';

describe('savesLocally', () => {
  it('sends changes to the server when connected', () => {
    expect(savesLocally(true, true)).toBe(false);
  });

  it('refuses to save when the server is unreachable, rather than losing the change later', () => {
    expect(() => savesLocally(false, true)).toThrow(/nothing was saved/);
  });

  it('keeps changes in the browser only when sync is switched off', () => {
    expect(savesLocally(false, false)).toBe(true);
  });
});
