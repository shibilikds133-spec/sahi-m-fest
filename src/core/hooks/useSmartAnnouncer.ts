import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SmartAnnouncerSnapshot,
  applyAnnouncedItemsLocally,
  applyDismissedItemsLocally,
} from '../../services/smartAnnouncerEngine';
import { smartAnnouncerService } from '../../services/smartAnnouncerService';

export const SMART_ANNOUNCER_QUERY_KEY = (
  tenantId?: string | null,
  festivalId?: string | null,
) => ['smart-announcer-snapshot', tenantId ?? 'none', festivalId ?? 'none'] as const;

/**
 * Fetch-once, compute-locally hook for Smart Announcer.
 * - `staleTime: Infinity` and `refetchOnWindowFocus: false` prevent repeated Supabase reads.
 * - Mutations patch the in-memory snapshot immediately without triggering follow-up fetches.
 */
export function useSmartAnnouncer(
  tenantId?: string | null,
  festivalId?: string | null,
) {
  const queryClient = useQueryClient();
  const queryKey = SMART_ANNOUNCER_QUERY_KEY(tenantId, festivalId);

  const snapshotQuery = useQuery<SmartAnnouncerSnapshot>({
    queryKey,
    queryFn: () => smartAnnouncerService.fetchAdminSnapshot(tenantId!, festivalId!),
    enabled: Boolean(tenantId && festivalId),
    staleTime: Infinity,
    gcTime: 1000 * 60 * 30,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  });

  const markPublicCachesStaleLazily = () => {
    queryClient.invalidateQueries({
      queryKey: ['admin-leaderboard'],
      refetchType: 'none',
    });
    queryClient.invalidateQueries({
      predicate: (q) =>
        Array.isArray(q.queryKey) &&
        (q.queryKey[0] === 'public-leaderboard' ||
          q.queryKey[0] === 'public-published-results' ||
          q.queryKey[0] === 'festival-results'),
      refetchType: 'none',
    });
  };

  const announceMutation = useMutation({
    mutationFn: (itemIds: string[]) =>
      smartAnnouncerService.announceItems(tenantId!, festivalId!, itemIds),
    onSuccess: (_res, itemIds) => {
      queryClient.setQueryData<SmartAnnouncerSnapshot>(queryKey, (prev) =>
        prev ? applyAnnouncedItemsLocally(prev, itemIds) : prev,
      );
      markPublicCachesStaleLazily();
    },
  });

  const clearQueueMutation = useMutation({
    mutationFn: (params: { dismissItemIds: string[]; resetCutoff: boolean }) =>
      smartAnnouncerService.clearQueue(
        tenantId!,
        festivalId!,
        params.dismissItemIds,
        params.resetCutoff,
      ),
    onSuccess: (_res, params) => {
      queryClient.setQueryData<SmartAnnouncerSnapshot>(queryKey, (prev) =>
        prev
          ? applyDismissedItemsLocally(prev, params.dismissItemIds, params.resetCutoff)
          : prev,
      );
    },
  });

  const saveActiveSetMutation = useMutation({
    mutationFn: (itemIds: string[]) =>
      smartAnnouncerService.saveActiveSet(tenantId!, festivalId!, itemIds),
    onSuccess: (savedIds) => {
      queryClient.setQueryData<SmartAnnouncerSnapshot>(queryKey, (prev) =>
        prev
          ? {
              ...prev,
              queue_state: {
                ...prev.queue_state,
                active_set_item_ids: savedIds,
              },
            }
          : prev,
      );
    },
  });

  return {
    snapshot: snapshotQuery.data ?? null,
    isLoading: snapshotQuery.isLoading,
    isFetching: snapshotQuery.isFetching,
    error: snapshotQuery.error as Error | null,
    syncSnapshot: snapshotQuery.refetch,
    announceMutation,
    clearQueueMutation,
    saveActiveSetMutation,
  };
}
