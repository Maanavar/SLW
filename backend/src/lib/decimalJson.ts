import { Prisma } from '@prisma/client';

// Decimal#toJSON returns a string, and JSON.stringify calls it before any replacer runs, so
// `app.set('json replacer')` can never turn money into a number. The frontend types every
// monetary field as `number`; sending strings made `0 + "1250.50"` concatenate. Every Decimal
// this process serialises comes from Prisma, so patching the prototype once covers responses,
// the response cache, backups and activity-log snapshots alike.
Object.defineProperty(Prisma.Decimal.prototype, 'toJSON', {
  value: function toJSON(this: Prisma.Decimal): number {
    return this.toNumber();
  },
  configurable: true,
  writable: true,
});
