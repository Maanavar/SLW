import { describe, expect, it } from 'vitest';
import { extractDcNumberFromOcrText } from './rmpDcOcrService';

// Header lines as the offline reader actually returned them for four real slips.
const ADDRESS = '557, Avinashi Road, Ammapalayam, Tirupur - 641 652.';

describe('extractDcNumberFromOcrText', () => {
  it.each([
    ['Authorized dealer for Mahindra & Mahindra 374', '374'],
    ['Authorized dealer for Mahindra & Mahindra 1109', '1109'],
    ['Authorized dealer for Mahindra & Mahindra 375', '375'],
    ['Authorized dealer for Mahindra & Mahindra 1101', '1101'],
  ])('reads the DC number from "%s"', (headerLine, expected) => {
    const text = `Ramani Motors Private Limited wD.\n${ADDRESS}\n${headerLine}\nMelis NRT A de: Of je2.`;
    expect(extractDcNumberFromOcrText(text)).toBe(expected);
  });

  it('copes with the ampersand read as 8 or dropped', () => {
    expect(extractDcNumberFromOcrText('dealer for Mahindra 8 Mahindra 1101')).toBe('1101');
    expect(extractDcNumberFromOcrText('dealer for Mahindra Mahindra 375')).toBe('375');
  });

  it('falls back to a number at the end of the dealer line', () => {
    expect(extractDcNumberFromOcrText('Authorised dealer for Mahlndra & Mahindr 1109')).toBe('1109');
  });

  it('never takes the pincode from the address line', () => {
    expect(extractDcNumberFromOcrText(`Ramani Motors Private Limited\n${ADDRESS}\nWORK ORDER`)).toBeNull();
  });

  it('returns null for unreadable text', () => {
    expect(extractDcNumberFromOcrText('if TTY —— trem\nGSES) fi ili')).toBeNull();
  });
});
