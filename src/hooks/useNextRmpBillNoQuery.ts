import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';
import type { RmpHandler } from '@/constants/domain';

export const NEXT_RMP_BILL_NO_KEY = ['nextRmpBillNo'] as const;

export function useNextRmpBillNoQuery(handler: RmpHandler | null, enabled: boolean) {
  return useQuery({
    queryKey: [...NEXT_RMP_BILL_NO_KEY, handler],
    queryFn: () => apiClient.getNextRmpBillNo(handler as RmpHandler),
    enabled: enabled && handler !== null,
    staleTime: 0,
  });
}
