// supertest types response bodies as `any`; these give tests a narrow shape instead.
export function bodyOf(res: { body: unknown }): Record<string, unknown> {
  return res.body as Record<string, unknown>;
}

export interface ApiRow {
  id: number;
  amount: number;
  commissionAmount: number;
  paidAmount: number | null;
  paymentStatus: string | null;
  workerName: string;
  openingBalance: number;
  paymentForMonth: string | null;
  paymentForDate: string | null;
  paymentForFromDate: string | null;
  actorName: string | null;
  isAgent: boolean;
  paymentType: string;
}

export function rowOf(res: { body: unknown }): ApiRow {
  return res.body as ApiRow;
}
