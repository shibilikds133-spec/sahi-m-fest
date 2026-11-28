import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import {
  CheckCircle2,
  Eye,
  Radio,
  RefreshCcw,
  ShieldAlert,
  Trophy,
  X,
} from 'lucide-react-native';
import { ui } from '@/constants/designSystem';
import {
  PendingAnnouncerItem,
  SmartAnnouncerSnapshot,
  applyAnnouncedItemsLocally,
  planAnnouncerSet,
} from '@/services/smartAnnouncerEngine';
import { smartAnnouncerService } from '@/services/smartAnnouncerService';
import {
  AnnouncerConfirmModal,
  ItemPreviewModal,
  SmartAnnouncerErrorBoundary,
} from '@/components/announcer/SmartAnnouncerModals';

function AnnouncerPortalContent() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const [snapshot, setSnapshot] = useState<SmartAnnouncerSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [previewItem, setPreviewItem] = useState<PendingAnnouncerItem | null>(null);
  const [confirmItem, setConfirmItem] = useState<PendingAnnouncerItem | null>(null);

  const loadSnapshot = useCallback(async () => {
    if (!token) {
      setError('Missing announcer access token.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await smartAnnouncerService.fetchPortalSnapshot(String(token));
      setSnapshot(data);
    } catch (err: any) {
      setError(err?.message || 'Invalid or expired announcer link.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadSnapshot();
  }, [loadSnapshot]);

  // Show admin's active set first if configured; otherwise run local suspense planner.
  const displayItems = useMemo(() => {
    if (!snapshot) return [];
    const activeIds = snapshot.queue_state.active_set_item_ids;
    if (activeIds.length > 0) {
      const map = new Map(snapshot.pending_items.map((i) => [i.item_id, i]));
      const activeItems = activeIds
        .map((id) => map.get(id))
        .filter((x): x is PendingAnnouncerItem => Boolean(x));
      if (activeItems.length > 0) return activeItems;
    }
    const localPlan = planAnnouncerSet(snapshot.overall_standings, snapshot.pending_items, {
      selectedTeamId: null,
      setSize: Math.min(10, Math.max(5, snapshot.pending_items.length)),
    });
    return localPlan.items.map((p) => p.item);
  }, [snapshot]);

  const handleConfirmAnnounce = async () => {
    if (!confirmItem || !token) return;
    const item = confirmItem;
    setPublishingId(item.item_id);
    try {
      await smartAnnouncerService.togglePortalItem(String(token), item.item_id, true);
      setSnapshot((prev) => (prev ? applyAnnouncedItemsLocally(prev, [item.item_id]) : prev));
      setConfirmItem(null);
      setPreviewItem(null);
      setBanner({
        type: 'success',
        text: `"${item.item_name_ml || item.item_name}" announced! Overall points updated.`,
      });
    } catch (err: any) {
      setConfirmItem(null);
      setBanner({
        type: 'error',
        text: err?.message || 'Failed to announce competition result.',
      });
    } finally {
      setPublishingId(null);
    }
  };

  if (error) {
    return (
      <View style={styles.centerScreen}>
        <ShieldAlert size={48} color={ui.colors.danger} />
        <Text style={[styles.emptyTitle, { color: ui.colors.danger }]}>Access Denied</Text>
        <Text style={styles.emptySub}>{error}</Text>
      </View>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Announcer Portal', headerShown: false }} />
      <ScrollView style={styles.pageBg} contentContainerStyle={styles.container}>
        <View style={styles.headerCard}>
          <View style={{ flex: 1 }}>
            <View style={styles.badgePill}>
              <Radio size={13} color={ui.colors.primary} />
              <Text style={styles.badgePillText}>Stage Announcer Portal</Text>
            </View>
            <Text style={styles.title}>
              {snapshot?.festival?.custom_name || 'Live Result Announcements'}
            </Text>
            <Text style={styles.subtitle}>
              {displayItems.length} competition{displayItems.length === 1 ? '' : 's'} queued for announcement
            </Text>
          </View>

          <TouchableOpacity
            style={[styles.refreshBtn, loading && styles.disabled]}
            onPress={loadSnapshot}
            disabled={loading}
          >
            <RefreshCcw size={16} color="#FFFFFF" />
            <Text style={styles.refreshBtnText}>Sync</Text>
          </TouchableOpacity>
        </View>

        {banner ? (
          <View
            style={[
              styles.banner,
              banner.type === 'error' ? styles.bannerError : styles.bannerSuccess,
            ]}
          >
            <Text
              style={[
                styles.bannerText,
                { color: banner.type === 'error' ? ui.colors.danger : ui.colors.success },
              ]}
            >
              {banner.text}
            </Text>
            <TouchableOpacity onPress={() => setBanner(null)}>
              <X size={16} color={ui.colors.textMuted} />
            </TouchableOpacity>
          </View>
        ) : null}

        {snapshot && snapshot.overall_standings.length > 0 && (
          <View style={styles.standingsCard}>
            <View style={styles.standingsHeader}>
              <Trophy size={15} color={ui.colors.primary} />
              <Text style={styles.standingsTitle}>Live Overall Standings</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              {snapshot.overall_standings.slice(0, 6).map((team, idx) => (
                <View key={team.organisation_id} style={styles.standingChip}>
                  <Text style={styles.standingRank}>#{idx + 1}</Text>
                  <Text style={styles.standingName} numberOfLines={1}>
                    {team.organisation_name}
                  </Text>
                  <Text style={styles.standingPts}>{team.total_points} pts</Text>
                </View>
              ))}
            </ScrollView>
          </View>
        )}

        {loading && !snapshot ? (
          <View style={styles.centerScreen}>
            <ActivityIndicator size="large" color={ui.colors.primary} />
            <Text style={styles.subtitle}>Loading announcer queue...</Text>
          </View>
        ) : displayItems.length === 0 ? (
          <View style={styles.emptyCard}>
            <Radio size={44} color={ui.colors.primary} />
            <Text style={styles.emptyTitle}>Queue Empty</Text>
            <Text style={styles.emptySub}>
              No pending competitions right now. Tap Sync once the admin sets the next batch.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 12 }}>
            {displayItems.map((item, idx) => (
              <View key={item.item_id} style={[styles.card, idx === 0 && styles.cardFirst]}>
                <View style={styles.cardMain}>
                  <View style={styles.orderBadge}>
                    <Text style={styles.orderBadgeText}>#{idx + 1}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.itemTitle}>{item.item_name_ml || item.item_name}</Text>
                    {item.item_name_ml && item.item_name && item.item_name_ml !== item.item_name ? (
                      <Text style={styles.itemSub}>{item.item_name}</Text>
                    ) : null}
                  </View>
                </View>

                <View style={styles.cardActions}>
                  <TouchableOpacity
                    style={styles.previewBtn}
                    onPress={() => setPreviewItem(item)}
                  >
                    <Eye size={15} color={ui.colors.text} />
                    <Text style={styles.previewBtnText}>Preview</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.publishBtn, publishingId === item.item_id && styles.disabled]}
                    onPress={() => setConfirmItem(item)}
                    disabled={publishingId === item.item_id}
                  >
                    {publishingId === item.item_id ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <CheckCircle2 size={15} color="#FFFFFF" />
                        <Text style={styles.publishBtnText}>Announce</Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        )}

        <ItemPreviewModal
          item={previewItem}
          onClose={() => setPreviewItem(null)}
          onAnnounce={(item) => setConfirmItem(item)}
          announcing={Boolean(publishingId)}
        />

        <AnnouncerConfirmModal
          visible={Boolean(confirmItem)}
          title="Announce Competition Result"
          message={`Publish "${confirmItem?.item_name_ml || confirmItem?.item_name || ''}" to the public leaderboard now?`}
          confirmLabel="Announce Now"
          loading={Boolean(publishingId)}
          onCancel={() => setConfirmItem(null)}
          onConfirm={handleConfirmAnnounce}
        />
      </ScrollView>
    </>
  );
}

export default function AnnouncerPortal() {
  return (
    <SmartAnnouncerErrorBoundary>
      <AnnouncerPortalContent />
    </SmartAnnouncerErrorBoundary>
  );
}

const styles = StyleSheet.create({
  pageBg: {
    flex: 1,
    backgroundColor: ui.colors.background,
  },
  container: {
    padding: 20,
    gap: 16,
    maxWidth: 920,
    width: '100%',
    alignSelf: 'center',
    paddingBottom: 40,
  },
  centerScreen: {
    flex: 1,
    padding: 40,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: ui.colors.background,
  },
  headerCard: {
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 20,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    ...ui.shadow,
  },
  badgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    backgroundColor: ui.colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    marginBottom: 8,
  },
  badgePillText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 11,
    color: ui.colors.primary,
  },
  title: {
    fontFamily: 'Poppins_900Black',
    fontSize: 22,
    color: ui.colors.text,
  },
  subtitle: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.textMuted,
    marginTop: 2,
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: ui.colors.primary,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
  },
  refreshBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13,
    color: '#FFFFFF',
  },
  disabled: {
    opacity: 0.6,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: ui.radius.lg,
    borderWidth: 1,
  },
  bannerSuccess: {
    backgroundColor: ui.colors.successSoft,
    borderColor: '#BBF7D0',
  },
  bannerError: {
    backgroundColor: ui.colors.dangerSoft,
    borderColor: '#FECACA',
  },
  bannerText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13,
    flex: 1,
  },
  standingsCard: {
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 16,
    gap: 10,
    ...ui.shadow,
  },
  standingsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  standingsTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 14,
    color: ui.colors.text,
  },
  standingChip: {
    minWidth: 130,
    maxWidth: 170,
    backgroundColor: ui.colors.surfaceMuted,
    borderRadius: ui.radius.lg,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 10,
    gap: 2,
  },
  standingRank: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 11,
    color: ui.colors.textMuted,
  },
  standingName: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13,
    color: ui.colors.text,
  },
  standingPts: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 13,
    color: ui.colors.primary,
  },
  emptyCard: {
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 36,
    alignItems: 'center',
    gap: 10,
    ...ui.shadow,
  },
  emptyTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 18,
    color: ui.colors.text,
  },
  emptySub: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.textMuted,
    textAlign: 'center',
    maxWidth: 420,
  },
  card: {
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 16,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    ...ui.shadow,
  },
  cardFirst: {
    borderColor: ui.colors.primary,
    borderWidth: 2,
  },
  cardMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    minWidth: 220,
  },
  orderBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: ui.colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  orderBadgeText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 13,
    color: ui.colors.primary,
  },
  itemTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 16,
    color: ui.colors.text,
  },
  itemSub: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12.5,
    color: ui.colors.textMuted,
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  previewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
    borderWidth: 1,
    borderColor: ui.colors.border,
    backgroundColor: ui.colors.surface,
  },
  previewBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: ui.colors.text,
  },
  publishBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
    backgroundColor: ui.colors.primary,
  },
  publishBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: '#FFFFFF',
  },
});
