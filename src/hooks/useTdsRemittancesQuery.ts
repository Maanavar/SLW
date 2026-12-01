import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';
import type { TdsRemittance } from '@/types';

export const TDS_REMITTANCES_KEY = ['tdsRemittances'] as const;

export function useTdsRemittancesQuery() {
  return useQuery({
    queryKey: TDS_REMITTANCES_KEY,
    queryFn: () => apiClient.getTdsRemittances(),
    staleTime: 2 * 60 * 1000,
  });
}

export function useTdsRemittanceMutations() {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: TDS_REMITTANCES_KEY });

  const create = useMutation({
    mutationFn: (payload: Omit<TdsRemittance, 'id' | 'createdAt'>) =>
      apiClient.createTdsRemittance(payload),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: number) => apiClient.deleteTdsRemittance(id),
    onSuccess: invalidate,
  });

  return { create, remove };
}
