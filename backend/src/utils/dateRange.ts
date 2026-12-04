export function dateRangeWhere(from?: string, to?: string) {
  return from || to
    ? {
        date: {
          ...(from ? { gte: from } : {}),
          ...(to ? { lte: to } : {}),
        },
      }
    : {};
}

export function parseOptionalId(raw: unknown): number | undefined {
  return typeof raw === 'string' && raw !== '' && Number.isInteger(Number(raw)) ? Number(raw) : undefined;
}
