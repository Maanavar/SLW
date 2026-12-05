import { describe, expect, it } from 'vitest';
import { describeBillNoJump } from './billNoUtils';

describe('describeBillNoJump', () => {
  it('is quiet for the expected number and for small steps', () => {
    expect(describeBillNoJump('2041', '2041')).toBeNull();
    expect(describeBillNoJump('2045', '2041')).toBeNull();
    expect(describeBillNoJump('2030', '2041')).toBeNull();
  });

  it('warns on a jump into another series', () => {
    expect(describeBillNoJump('6001', '2041')).toMatch(/different series/);
  });

  it('warns on a large jump inside the series', () => {
    expect(describeBillNoJump('2999', '2041')).toMatch(/958 ahead/);
  });

  it('ignores anything that is not a 4-digit number', () => {
    expect(describeBillNoJump('INV-9', '2041')).toBeNull();
    expect(describeBillNoJump('2999', '')).toBeNull();
  });
});
