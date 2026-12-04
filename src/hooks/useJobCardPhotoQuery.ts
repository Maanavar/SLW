import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';
import type { PhotoUpload } from '@/types';

export const JOB_CARD_PHOTO_KEY = ['jobCardPhoto'] as const;

export function useJobCardPhotoQuery(jobCardId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...JOB_CARD_PHOTO_KEY, jobCardId],
    queryFn: () => apiClient.getJobCardPhoto(jobCardId as string),
    enabled: enabled && Boolean(jobCardId),
    staleTime: 10 * 60 * 1000,
  });
}

export function useSaveJobCardPhotoMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ jobCardId, photo }: { jobCardId: string; photo: PhotoUpload }) =>
      apiClient.saveJobCardPhoto(jobCardId, photo),
    onSuccess: (_result, { jobCardId }) =>
      queryClient.invalidateQueries({ queryKey: [...JOB_CARD_PHOTO_KEY, jobCardId] }),
  });
}

export function useScanStatusQuery(enabled: boolean) {
  return useQuery({
    queryKey: ['rmpScanStatus'],
    queryFn: () => apiClient.getScanStatus(),
    enabled,
    staleTime: 5 * 60 * 1000,
  });
}

export function useScanRmpBillMutation() {
  return useMutation({
    mutationFn: (photo: PhotoUpload) => apiClient.scanRmpBill(photo),
  });
}
