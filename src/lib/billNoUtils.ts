const SERIES_PATTERN = /^\d{4}$/;
const MAX_GAP = 20;

/**
 * A manual RMP bill number that is far from the one SLW expects next usually means a typo — and
 * because the next number is "highest used + 1", one stray 6001 would move every later bill into
 * the 6xxx series. Returns a warning to show, or null when the number looks normal. It never
 * blocks saving: a real jump (a new bill book) is legitimate.
 */
export function describeBillNoJump(typed: string, expected: string): string | null {
  const value = typed.trim();
  const next = expected.trim();
  if (!SERIES_PATTERN.test(value) || !SERIES_PATTERN.test(next) || value === next) return null;

  if (value[0] !== next[0]) {
    return `Starts a different series than the expected ${next}. Later bills will continue from ${value}.`;
  }
  const gap = Number(value) - Number(next);
  if (gap > MAX_GAP) {
    return `${gap} ahead of the expected ${next}. Later bills will continue from ${value}.`;
  }
  return null;
}
