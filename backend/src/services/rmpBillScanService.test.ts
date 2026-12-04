import { afterEach, describe, expect, it } from 'vitest';
import { getScanMode, normalizeScanOutput, normalizeVehicleNo } from './rmpBillScanService';

const TODAY = '2026-12-04';
const WORK_TYPES = ['Flywheel Skimming', 'Flywheel Ring', 'Drum Skimming', 'Other'];

function rawScan(overrides: Partial<Parameters<typeof normalizeScanOutput>[0]> = {}) {
  return {
    dcNo: '1101',
    date: '2026-11-30',
    vehicleNo: 'TN 39 CD 2866',
    vehicleModel: 'Scorpio',
    roNo: '45894018',
    lines: [{ text: 'Drum facing', workTypeName: 'Drum Skimming', quantity: 2 }],
    handler: 'Bhai' as const,
    handlerReason: '110x pad, signature starts with Z',
    uncertainFields: [],
    ...overrides,
  };
}

describe('normalizeVehicleNo', () => {
  it('formats registration numbers with spaces', () => {
    expect(normalizeVehicleNo('tn39cd2866')).toEqual({ value: 'TN 39 CD 2866', valid: true });
    expect(normalizeVehicleNo('TN-94-J-0777')).toEqual({ value: 'TN 94 J 0777', valid: true });
  });

  it('flags text that does not look like a registration number', () => {
    expect(normalizeVehicleNo('INgy J pat').valid).toBe(false);
  });

  it('treats a blank value as missing, not invalid', () => {
    expect(normalizeVehicleNo(null)).toEqual({ value: null, valid: true });
  });
});

describe('normalizeScanOutput', () => {
  it('passes a clean read through with nothing to check', () => {
    const result = normalizeScanOutput(rawScan(), WORK_TYPES, TODAY);
    expect(result).toMatchObject({
      dcNo: '1101',
      date: '2026-11-30',
      vehicleNo: 'TN 39 CD 2866',
      roNo: '45894018',
      handler: 'Bhai',
      uncertainFields: [],
    });
    expect(result.lines).toEqual([{ text: 'Drum facing', workTypeName: 'Drum Skimming', quantity: 2 }]);
  });

  it('maps an unknown work type to "Other" and asks for a check', () => {
    const result = normalizeScanOutput(
      rawScan({ lines: [{ text: 'Thread Inspection', workTypeName: null, quantity: 6 }] }),
      WORK_TYPES,
      TODAY
    );
    expect(result.lines[0].workTypeName).toBe('Other');
    expect(result.uncertainFields).toContain('lines');
  });

  it('leaves the work type empty when there is no "Other" work type', () => {
    const result = normalizeScanOutput(
      rawScan({ lines: [{ text: 'Thread Inspection', workTypeName: 'Made Up', quantity: 6 }] }),
      ['Drum Skimming'],
      TODAY
    );
    expect(result.lines[0].workTypeName).toBeNull();
  });

  it('matches work type names regardless of case', () => {
    const result = normalizeScanOutput(
      rawScan({ lines: [{ text: 'Flywheel Facing', workTypeName: 'flywheel skimming', quantity: 1 }] }),
      WORK_TYPES,
      TODAY
    );
    expect(result.lines[0].workTypeName).toBe('Flywheel Skimming');
  });

  it('keeps only digits in DC and RO numbers', () => {
    const result = normalizeScanOutput(rawScan({ dcNo: 'No. 374', roNo: 'RO: 4605 5783' }), WORK_TYPES, TODAY);
    expect(result.dcNo).toBe('374');
    expect(result.roNo).toBe('46055783');
  });

  it('flags a future date and drops an impossible one', () => {
    expect(normalizeScanOutput(rawScan({ date: '2026-12-25' }), WORK_TYPES, TODAY).uncertainFields).toContain('date');
    const impossible = normalizeScanOutput(rawScan({ date: '2026-02-30' }), WORK_TYPES, TODAY);
    expect(impossible.date).toBeNull();
    expect(impossible.uncertainFields).toContain('date');
  });

  it('flags a missing handler and a quantity that is not positive', () => {
    const result = normalizeScanOutput(
      rawScan({ handler: null, lines: [{ text: 'Flywheel Ring', workTypeName: 'Flywheel Ring', quantity: 0 }] }),
      WORK_TYPES,
      TODAY
    );
    expect(result.uncertainFields).toContain('handler');
    expect(result.lines[0].quantity).toBe(1);
  });
});

describe('getScanMode', () => {
  const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };

  afterEach(() => {
    process.env.ANTHROPIC_API_KEY = saved.key;
    process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
    if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
    if (saved.token === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
  });

  it('reads offline until a key is configured', () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    expect(getScanMode()).toBe('offline');
    process.env.ANTHROPIC_API_KEY = '   ';
    expect(getScanMode()).toBe('offline');
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    expect(getScanMode()).toBe('claude');
  });
});
