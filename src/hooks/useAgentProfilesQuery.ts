import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';
import type { AgentProfile } from '@/types';
import { TDS_REGISTER_KEY } from './useTdsRegisterQuery';

export const AGENT_PROFILES_KEY = ['agentProfiles'] as const;

export function useAgentProfilesQuery() {
  return useQuery({
    queryKey: AGENT_PROFILES_KEY,
    queryFn: () => apiClient.getAgentProfiles(),
    staleTime: 5 * 60 * 1000,
  });
}

export function useAgentProfileMutations() {
  const queryClient = useQueryClient();
  // The register shows each agent's PAN and section, so it is stale after any edit here.
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: AGENT_PROFILES_KEY });
    void queryClient.invalidateQueries({ queryKey: TDS_REGISTER_KEY });
  };

  const save = useMutation({
    mutationFn: ({ id, ...payload }: Partial<Omit<AgentProfile, 'id'>> & { id?: number; name: string }) =>
      id ? apiClient.updateAgentProfile(id, payload) : apiClient.createAgentProfile(payload),
    onSuccess: invalidate,
  });

  return { save };
}
