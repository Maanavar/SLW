import { describe, expect, it } from 'vitest';
import { isRmpCustomerRecord, pickNextBillNo } from './rmpBillNoService';

const RAJA = ['2', '4', '6'] as const;
const BHAI_BOOPATHY = ['3', '5', '7'] as const;

describe('pickNextBillNo', () => {
  it('continues from the highest bill in the series', () => {
    expect(pickNextBillNo(['3012', '3014', '3013'], BHAI_BOOPATHY)).toBe('3015');
  });

  it('ignores bills that are not plain 4-digit numbers', () => {
    expect(pickNextBillNo(['3014', '3-99', '30000', 'B3020', ' 3016 '], BHAI_BOOPATHY)).toBe('3017');
  });

  it('keeps the two handler groups independent', () => {
    expect(pickNextBillNo(['2040', '3014'], RAJA)).toBe('2041');
    expect(pickNextBillNo(['2040', '3014'], BHAI_BOOPATHY)).toBe('3015');
  });

  it('starts at the first series when there are no bills yet', () => {
    expect(pickNextBillNo([], RAJA)).toBe('2001');
  });

  it('rolls Raja from 2xxx to 4xxx to 6xxx', () => {
    expect(pickNextBillNo(['2998', '2999'], RAJA)).toBe('4001');
    expect(pickNextBillNo(['2999', '4999'], RAJA)).toBe('6001');
  });

  it('rolls Bhai/Boopathy from 3xxx to 5xxx to 7xxx', () => {
    expect(pickNextBillNo(['3999'], BHAI_BOOPATHY)).toBe('5001');
    expect(pickNextBillNo(['3999', '5999'], BHAI_BOOPATHY)).toBe('7001');
  });

  it('continues inside a later series once it has started', () => {
    expect(pickNextBillNo(['2999', '4001', '4002'], RAJA)).toBe('4003');
  });

  it('returns null once every series is full', () => {
    expect(pickNextBillNo(['6999'], RAJA)).toBeNull();
  });
});

describe('isRmpCustomerRecord', () => {
  it('matches on short code or name', () => {
    expect(isRmpCustomerRecord({ shortCode: ' RMP ', name: 'x' })).toBe(true);
    expect(isRmpCustomerRecord({ shortCode: 'x', name: 'Ramani Motors Pvt Ltd' })).toBe(true);
    expect(isRmpCustomerRecord({ shortCode: 'NM', name: 'x' })).toBe(false);
  });
});
