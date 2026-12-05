import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';

export const TDS_REGISTER_KEY = ['tdsRegister'] as const;

export function useTdsRegisterQuery(from: string, to: string) {
  return useQuery({
    queryKey: [...TDS_REGISTER_KEY, from, to],
    queryFn: () => apiClient.getTdsRegister(from, to),
    staleTime: 60 * 1000,
  });
}
