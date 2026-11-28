import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Stack } from 'expo-router';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eraser,
  ExternalLink,
  Eye,
  Link2,
  Radio,
  RefreshCcw,
  Send,
  Sparkles,
  Trophy,
  Users,
  User as UserIcon,
  X,
} from 'lucide-react-native';
import { ui } from '@/constants/designSystem';
import { useAuthStore } from '@/core/store/authStore';
import { useFestival } from '@/core/hooks/useFestival';
import { useSmartAnnouncer } from '@/core/hooks/useSmartAnnouncer';
import {
  PendingAnnouncerItem,
  planAnnouncerSet,
} from '@/services/smartAnnouncerEngine';
import { smartAnnouncerService } from '@/services/smartAnnouncerService';
import {
  AnnouncerConfirmModal,
  ItemPreviewModal,
  SmartAnnouncerErrorBoundary,
} from '@/components/announcer/SmartAnnouncerModals';

type ConfirmState = {
  title: string;
  message: string;
  confirmLabel: string;
  tone: 'primary' | 'warning' | 'danger';
  action: () => Promise<void>;
} | null;

type ToastState = {
  type: 'success' | 'error' | 'info';
  text: string;
} | null;

const PRESET_SET_SIZES = [3, 5, 10];

function SmartAnnouncerContent() {
  const { user, tenant_id } = useAuthStore();
  const { useActiveFestival } = useFestival();
  const { data: currentFestival, isLoading: festivalLoading } = useActiveFestival();

  const {
    snapshot,
    isLoading,
    isFetching,
    error,
    syncSnapshot,
    announceMutation,
    clearQueueMutation,
    saveActiveSetMutation,
  } = useSmartAnnouncer(tenant_id, currentFestival?.id);

  // Manual team switch only — no auto-rotate.
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [setSize, setSetSize] = useState<number>(5);
  const [customSetSizeText, setCustomSetSizeText] = useState<string>('5');
  const [showAllRemaining, setShowAllRemaining] = useState<boolean>(false);

  // UI Modals & Feedback
  const [previewItem, setPreviewItem] = useState<PendingAnnouncerItem | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState>(null);
  const [toast, setToast] = useState<ToastState>(null);

  // Existing Announcer Link Modal
  const [isLinkModalOpen, setIsLinkModalOpen] = useState<boolean>(false);
  const [loadingLink, setLoadingLink] = useState<boolean>(false);
  const [announcerLinkData, setAnnouncerLinkData] = useState<{ token: string; url: string } | null>(
    null,
  );

  const showToast = (type: 'success' | 'error' | 'info', text: string) => {
    setToast({ type, text });
  };

  const selectedTeamName = useMemo(() => {
    if (!selectedTeamId || !snapshot) return null;
    return (
      snapshot.teams.find((t) => t.id === selectedTeamId)?.name ||
      snapshot.overall_standings.find((s) => s.organisation_id === selectedTeamId)
        ?.organisation_name ||
      null
    );
  }, [selectedTeamId, snapshot]);

  // 100% local in-memory calculation (0 Supabase calls when switching teams / set size).
  const plan = useMemo(() => {
    if (!snapshot) return null;
    return planAnnouncerSet(snapshot.overall_standings, snapshot.pending_items, {
      selectedTeamId,
      selectedTeamName,
      setSize,
    });
  }, [snapshot, selectedTeamId, selectedTeamName, setSize]);

  const activeSetSynced = useMemo(() => {
    if (!snapshot || !plan || plan.items.length === 0) return false;
    const activeIds = snapshot.queue_state.active_set_item_ids;
    if (activeIds.length !== plan.items.length) return false;
    return plan.items.every((entry, idx) => entry.item.item_id === activeIds[idx]);
  }, [snapshot, plan]);

  const handleOpenAnnouncerLink = async () => {
    if (!tenant_id || !currentFestival?.id) return;
    setIsLinkModalOpen(true);
    if (announcerLinkData) return;
    setLoadingLink(true);
    try {
      const linkInfo = await smartAnnouncerService.getOrCreateAnnouncerLink(
        tenant_id,
        currentFestival.id,
        user?.id,
      );
      setAnnouncerLinkData(linkInfo);
    } catch (e: any) {
      showToast('error', e?.message || 'Could not load announcer link.');
    } finally {
      setLoadingLink(false);
    }
  };

  const handleCopyLink = async () => {
    if (!announcerLinkData?.url) return;
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(announcerLinkData.url);
        showToast('success', 'Announcer link copied to clipboard.');
      } else {
        showToast('info', announcerLinkData.url);
      }
    } catch {
      showToast('info', announcerLinkData.url);
    }
  };

  const handleSetSizeChange = (nextSize: number) => {
    const clamped = Math.max(1, Math.min(20, Math.floor(nextSize || 5)));
    setSetSize(clamped);
    setCustomSetSizeText(String(clamped));
  };

  const handleSetToAnnouncer = async () => {
    if (!plan || plan.items.length === 0) {
      showToast('info', 'No pending items in this set to send to the announcer link.');
      return;
    }
    try {
      const itemIds = plan.items.map((entry) => entry.item.item_id);
      await saveActiveSetMutation.mutateAsync(itemIds);
      showToast(
        'success',
        `${itemIds.length} competitions set on the Announcer Link. Open or share the link anytime.`,
      );
    } catch (e: any) {
      showToast('error', e?.message || 'Failed to update the Announcer Link queue.');
    }
  };

  const requestAnnounceSingle = (item: PendingAnnouncerItem) => {
    const label = item.item_name_ml || item.item_name;
    setConfirmState({
      title: 'Announce Competition Result',
      message: `Make "${label}" visible on the public leaderboard and update overall team points immediately?`,
      confirmLabel: 'Announce Now',
      tone: 'primary',
      action: async () => {
        await announceMutation.mutateAsync([item.item_id]);
        setPreviewItem(null);
        showToast('success', `"${label}" announced! Overall standings updated locally.`);
      },
    });
  };

  const requestAnnounceFullSet = () => {
    if (!plan || plan.items.length === 0) return;
    const itemIds = plan.items.map((entry) => entry.item.item_id);
    setConfirmState({
      title: `Announce ${itemIds.length}-Competition Set`,
      message: `Publish all ${itemIds.length} competitions in this planned set to the public leaderboard in a single batch?`,
      confirmLabel: `Announce Set (${itemIds.length})`,
      tone: 'primary',
      action: async () => {
        await announceMutation.mutateAsync(itemIds);
        showToast(
          'success',
          `${itemIds.length} competitions announced in one batch! Standings updated locally.`,
        );
      },
    });
  };

  const requestCleanQueue = () => {
    if (!snapshot) return;
    const pendingIds = snapshot.pending_items.map((item) => item.item_id);
    setConfirmState({
      title: 'Clean Smart Announcer Page',
      message:
        'This removes all current pending items from the Smart Announcer page ONLY. Main Results, scores, and Public Leaderboard data will NOT be touched. Only newly published results after this reset will appear here.',
      confirmLabel: 'Clean Queue',
      tone: 'warning',
      action: async () => {
        await clearQueueMutation.mutateAsync({
          dismissItemIds: pendingIds,
          resetCutoff: true,
        });
        showToast(
          'success',
          'Smart Announcer queue cleaned. Main Results were not modified.',
        );
      },
    });
  };

  const requestDismissSingle = (item: PendingAnnouncerItem) => {
    const label = item.item_name_ml || item.item_name;
    setConfirmState({
      title: 'Remove from Smart Announcer',
      message: `Hide "${label}" from the Smart Announcer queue? The actual result in Main Results will remain completely untouched.`,
      confirmLabel: 'Remove from View',
      tone: 'warning',
      action: async () => {
        await clearQueueMutation.mutateAsync({
          dismissItemIds: [item.item_id],
          resetCutoff: false,
        });
        showToast('info', `"${label}" removed from Smart Announcer view.`);
      },
    });
  };

  const busy =
    announceMutation.isPending ||
    clearQueueMutation.isPending ||
    saveActiveSetMutation.isPending;

  if (festivalLoading || (isLoading && !snapshot)) {
    return (
      <View style={styles.centerScreen}>
        <ActivityIndicator size="large" color={ui.colors.primary} />
        <Text style={styles.loaderText}>Loading Smart Announcer snapshot...</Text>
      </View>
    );
  }

  if (!currentFestival) {
    return (
      <View style={styles.centerScreen}>
        <Radio size={44} color={ui.colors.textSubtle} />
        <Text style={styles.emptyTitle}>No Active Festival</Text>
        <Text style={styles.emptySubtitle}>
          Activate a festival in Settings to plan Smart Announcer sets.
        </Text>
      </View>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Smart Announcer' }} />
      <ScrollView style={styles.pageBg} contentContainerStyle={styles.container}>
        {/* Header Card */}
        <View style={styles.headerCard}>
          <View style={styles.headerTitleGroup}>
            <View style={styles.headerBadgeRow}>
              <View style={styles.livePill}>
                <Radio size={13} color={ui.colors.primary} />
                <Text style={styles.livePillText}>
                  {currentFestival.custom_name || 'Active Festival'}
                </Text>
              </View>
              <View style={styles.countPill}>
                <Text style={styles.countPillText}>
                  {snapshot?.pending_items.length ?? 0} Pending
                </Text>
              </View>
            </View>
            <Text style={styles.pageTitle}>Smart Announcer</Text>
            <Text style={styles.pageSubtitle}>
              Plan suspenseful {setSize}-item sets from live overall standings — zero repeated server calls.
            </Text>
          </View>

          <View style={styles.headerActions}>
            <TouchableOpacity
              style={[styles.secondaryBtn, isFetching && styles.disabledBtn]}
              onPress={() => syncSnapshot()}
              disabled={isFetching}
            >
              <RefreshCcw size={15} color={ui.colors.text} />
              <Text style={styles.secondaryBtnText}>
                {isFetching ? 'Syncing...' : 'Sync Results'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={handleOpenAnnouncerLink}
            >
              <Link2 size={15} color={ui.colors.primary} />
              <Text style={[styles.secondaryBtnText, { color: ui.colors.primary }]}>
                Announcer Link
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.cleanBtn,
                (!snapshot || snapshot.pending_items.length === 0) && styles.disabledBtn,
              ]}
              onPress={requestCleanQueue}
              disabled={!snapshot || snapshot.pending_items.length === 0 || busy}
            >
              <Eraser size={15} color="#B45309" />
              <Text style={styles.cleanBtnText}>Clean Queue</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Feedback / Error / Leaderboard Mode Notices */}
        {error ? (
          <View style={styles.errorBanner}>
            <AlertTriangle size={16} color={ui.colors.danger} />
            <Text style={styles.errorBannerText}>{error.message}</Text>
          </View>
        ) : null}

        {snapshot?.leaderboard_settings.ranking_mode === 'LIMITED' &&
        snapshot.leaderboard_settings.item_limit ? (
          <View style={styles.infoBanner}>
            <AlertTriangle size={15} color="#B45309" />
            <Text style={styles.infoBannerText}>
              Public Leaderboard is in LIMITED mode (first {snapshot.leaderboard_settings.item_limit}{' '}
              items). Overall baseline reflects those limited items.
            </Text>
          </View>
        ) : null}

        {toast ? (
          <View
            style={[
              styles.toastBanner,
              toast.type === 'error'
                ? styles.toastError
                : toast.type === 'info'
                  ? styles.toastInfo
                  : styles.toastSuccess,
            ]}
          >
            <Text
              style={[
                styles.toastText,
                toast.type === 'error'
                  ? { color: ui.colors.danger }
                  : toast.type === 'info'
                    ? { color: ui.colors.info }
                    : { color: ui.colors.success },
              ]}
            >
              {toast.text}
            </Text>
            <TouchableOpacity onPress={() => setToast(null)}>
              <X size={16} color={ui.colors.textMuted} />
            </TouchableOpacity>
          </View>
        ) : null}

        {/* Live Overall Standings Strip */}
        {snapshot && snapshot.overall_standings.length > 0 && (
          <View style={styles.sectionCard}>
            <View style={styles.sectionHeaderRow}>
              <View style={styles.sectionTitleWrap}>
                <Trophy size={16} color={ui.colors.primary} />
                <Text style={styles.sectionTitle}>Current Overall Standings</Text>
              </View>
              <Text style={styles.sectionHint}>Matches Main Public Leaderboard</Text>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.standingsStrip}
            >
              {snapshot.overall_standings.map((team, idx) => {
                const isSelected = selectedTeamId === team.organisation_id;
                const delta = plan?.targetPointsByTeamId[team.organisation_id] ?? 0;
                return (
                  <TouchableOpacity
                    key={team.organisation_id}
                    style={[
                      styles.standingChipCard,
                      idx === 0 && styles.standingFirstCard,
                      isSelected && styles.standingSelectedCard,
                    ]}
                    onPress={() =>
                      setSelectedTeamId((prev) =>
                        prev === team.organisation_id ? null : team.organisation_id,
                      )
                    }
                  >
                    <View style={styles.standingRankRow}>
                      <Text
                        style={[
                          styles.standingRank,
                          idx === 0 && { color: '#B45309' },
                        ]}
                      >
                        #{idx + 1}
                      </Text>
                      {delta > 0 && (
                        <View style={styles.deltaBadge}>
                          <Text style={styles.deltaBadgeText}>+{delta}</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.standingTeamName} numberOfLines={1}>
                      {team.organisation_name}
                    </Text>
                    <Text style={styles.standingPoints}>{team.total_points} pts</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* Strategy & Manual Team Selection Card */}
        {snapshot && (
          <View style={styles.sectionCard}>
            <View style={styles.controlsTopRow}>
              <View style={{ flex: 1, minWidth: 220 }}>
                <Text style={styles.sectionTitle}>Target Team Focus (Manual Switch)</Text>
                <Text style={styles.sectionHint}>
                  Select a team to build a {setSize}-item set that pushes it toward #1 with maximum suspense.
                  Selection stays fixed until you switch it.
                </Text>
              </View>

              <View style={styles.setSizeWrap}>
                <Text style={styles.setSizeLabel}>Set Size:</Text>
                {PRESET_SET_SIZES.map((sz) => (
                  <TouchableOpacity
                    key={sz}
                    style={[styles.sizePill, setSize === sz && styles.sizePillActive]}
                    onPress={() => handleSetSizeChange(sz)}
                  >
                    <Text
                      style={[
                        styles.sizePillText,
                        setSize === sz && styles.sizePillTextActive,
                      ]}
                    >
                      {sz}
                    </Text>
                  </TouchableOpacity>
                ))}
                <TextInput
                  value={customSetSizeText}
                  onChangeText={(txt) => {
                    const cleaned = txt.replace(/[^0-9]/g, '');
                    setCustomSetSizeText(cleaned);
                    const parsed = Number(cleaned);
                    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 20) {
                      setSetSize(parsed);
                    }
                  }}
                  keyboardType="number-pad"
                  maxLength={2}
                  style={styles.sizeInput}
                  accessibilityLabel="Custom set size"
                />
              </View>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.teamChipsRow}
            >
              <TouchableOpacity
                style={[
                  styles.teamChip,
                  selectedTeamId === null && styles.teamChipActive,
                ]}
                onPress={() => setSelectedTeamId(null)}
              >
                <Sparkles
                  size={14}
                  color={selectedTeamId === null ? '#FFFFFF' : ui.colors.primary}
                />
                <Text
                  style={[
                    styles.teamChipText,
                    selectedTeamId === null && styles.teamChipTextActive,
                  ]}
                >
                  All Teams (Auto Suspense)
                </Text>
              </TouchableOpacity>

              {snapshot.teams.map((team) => {
                const active = selectedTeamId === team.id;
                return (
                  <TouchableOpacity
                    key={team.id}
                    style={[styles.teamChip, active && styles.teamChipActive]}
                    onPress={() => setSelectedTeamId(team.id)}
                  >
                    <Text
                      style={[styles.teamChipText, active && styles.teamChipTextActive]}
                    >
                      {team.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* Empty Queue State */}
        {snapshot && snapshot.pending_items.length === 0 ? (
          <View style={styles.emptyCard}>
            <Radio size={44} color={ui.colors.primary} />
            <Text style={styles.emptyTitle}>Smart Announcer Queue is Clean</Text>
            <Text style={styles.emptySubtitle}>
              No pending unpublished-to-public items in the queue. Newly published results from
              Schedule Results will appear here when you click Sync Results.
            </Text>
          </View>
        ) : null}

        {/* Planned 5-Item Set Summary + Orange Warning */}
        {plan && plan.items.length > 0 ? (
          <>
            {plan.targetTeamId && !plan.reachable && plan.warningMessageMl ? (
              <View style={styles.orangeWarningCard}>
                <AlertTriangle size={22} color="#EA580C" style={{ marginTop: 2 }} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.orangeWarningTitle}>
                    1st Place Not Reachable in {plan.effectiveSetSize} Competitions
                  </Text>
                  <Text style={styles.orangeWarningBody}>{plan.warningMessageMl}</Text>
                </View>
              </View>
            ) : null}

            <View style={styles.summaryCard}>
              <View style={styles.summaryTopRow}>
                <View style={{ flex: 1, minWidth: 240 }}>
                  <Text style={styles.summaryEyebrow}>
                    {plan.targetTeamName
                      ? `PLANNED ${plan.effectiveSetSize}-ITEM SET · FOCUS: ${plan.targetTeamName.toUpperCase()}`
                      : `PLANNED ${plan.effectiveSetSize}-ITEM SUSPENSE SET`}
                  </Text>
                  <Text style={styles.summaryHeadline}>
                    {plan.targetTeamName
                      ? plan.reachable
                        ? `${plan.targetTeamName} reaches #1 after these ${plan.effectiveSetSize} competitions`
                        : `${plan.targetTeamName} reaches max #${plan.bestPossibleRank} after these ${plan.effectiveSetSize} competitions`
                      : `Top-2 gap after set: ${plan.gap12} pts · Suspense Score: ${plan.suspenseScore}`}
                  </Text>
                </View>

                <View style={styles.summaryActions}>
                  <TouchableOpacity
                    style={[
                      styles.setLinkBtn,
                      activeSetSynced && styles.setLinkBtnSynced,
                      busy && styles.disabledBtn,
                    ]}
                    onPress={handleSetToAnnouncer}
                    disabled={busy}
                  >
                    {saveActiveSetMutation.isPending ? (
                      <ActivityIndicator size="small" color={ui.colors.primary} />
                    ) : (
                      <>
                        <Send size={15} color={ui.colors.primary} />
                        <Text style={styles.setLinkBtnText}>
                          {activeSetSynced ? 'Active on Announcer Link' : 'Set to Announcer'}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.announceSetBtn, busy && styles.disabledBtn]}
                    onPress={requestAnnounceFullSet}
                    disabled={busy}
                  >
                    {announceMutation.isPending ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <CheckCircle2 size={16} color="#FFFFFF" />
                        <Text style={styles.announceSetBtnText}>
                          Announce Full Set ({plan.items.length})
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              </View>

              {/* Projected Top 3 */}
              <View style={styles.projectedGrid}>
                {plan.projectedTop3.map((team, idx) => (
                  <View key={team.organisation_id} style={styles.projectedMiniCard}>
                    <Text style={styles.projectedRankLabel}>Projected #{idx + 1}</Text>
                    <Text style={styles.projectedTeamName} numberOfLines={1}>
                      {team.organisation_name}
                    </Text>
                    <Text style={styles.projectedPts}>{team.total_points} pts</Text>
                  </View>
                ))}
              </View>
            </View>

            {/* Planned Set Items */}
            <View style={styles.listGap}>
              {plan.items.map((planned) => {
                const { item } = planned;
                return (
                  <View
                    key={item.item_id}
                    style={[
                      styles.itemCard,
                      planned.stepNumber === 1 && styles.itemCardPrimary,
                    ]}
                  >
                    <View style={styles.itemCardTop}>
                      <View style={styles.stepBadge}>
                        <Text style={styles.stepBadgeText}>#{planned.stepNumber}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <View style={styles.itemTitleRow}>
                          <Text style={styles.itemTitle}>
                            {item.item_name_ml || item.item_name}
                          </Text>
                          {planned.stepNumber === 1 && (
                            <View style={styles.recommendedPill}>
                              <Text style={styles.recommendedPillText}>Recommended Next</Text>
                            </View>
                          )}
                          {planned.leadChangedAtStep && (
                            <View style={styles.leadChangePill}>
                              <Text style={styles.leadChangePillText}>Lead Change</Text>
                            </View>
                          )}
                        </View>
                        {item.item_name_ml &&
                        item.item_name &&
                        item.item_name_ml !== item.item_name ? (
                          <Text style={styles.itemSubtitle}>{item.item_name}</Text>
                        ) : null}

                        <View style={styles.itemMetaChips}>
                          {item.item_code ? (
                            <View style={styles.metaChip}>
                              <Text style={styles.metaChipText}>{item.item_code}</Text>
                            </View>
                          ) : null}
                          <View style={styles.metaChip}>
                            {item.is_group ? (
                              <Users size={11} color={ui.colors.primary} style={{ marginRight: 4 }} />
                            ) : (
                              <UserIcon size={11} color={ui.colors.primary} style={{ marginRight: 4 }} />
                            )}
                            <Text style={styles.metaChipText}>
                              {item.is_group ? 'Group' : 'Individual'}
                            </Text>
                          </View>
                          {item.category_codes.map((code) => (
                            <View key={code} style={styles.metaChip}>
                              <Text style={styles.metaChipText}>{code.toUpperCase()}</Text>
                            </View>
                          ))}
                          {plan.targetTeamId && planned.targetTeamDelta > 0 ? (
                            <View style={styles.targetDeltaChip}>
                              <Text style={styles.targetDeltaChipText}>
                                {plan.targetTeamName}: +{planned.targetTeamDelta} pts
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>

                      <TouchableOpacity
                        style={styles.dismissBtn}
                        onPress={() => requestDismissSingle(item)}
                        disabled={busy}
                        accessibilityLabel="Dismiss from Smart Announcer"
                      >
                        <X size={16} color={ui.colors.textMuted} />
                      </TouchableOpacity>
                    </View>

                    <View style={styles.itemCardBottom}>
                      <View style={styles.stepImpactBox}>
                        <Text style={styles.stepImpactLabel}>
                          After #{planned.stepNumber}: Leader{' '}
                          <Text style={{ fontFamily: 'Poppins_700Bold', color: ui.colors.text }}>
                            {planned.projectedLeaderName}
                          </Text>
                          {' · '}Top-2 Gap {planned.stepGap12} pts
                          {planned.targetRankAfterStep
                            ? ` · ${plan.targetTeamName} #${planned.targetRankAfterStep}`
                            : ''}
                        </Text>
                        <View style={styles.stepTop3Row}>
                          {planned.projectedTop3.map((t, idx) => (
                            <Text key={t.organisation_id} style={styles.stepTop3Text}>
                              {idx + 1}. {t.organisation_name} ({t.total_points})
                            </Text>
                          ))}
                        </View>
                      </View>

                      <View style={styles.itemActions}>
                        <TouchableOpacity
                          style={styles.previewBtn}
                          onPress={() => setPreviewItem(item)}
                        >
                          <Eye size={15} color={ui.colors.text} />
                          <Text style={styles.previewBtnText}>Preview</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={[styles.announceBtn, busy && styles.disabledBtn]}
                          onPress={() => requestAnnounceSingle(item)}
                          disabled={busy}
                        >
                          <CheckCircle2 size={15} color="#FFFFFF" />
                          <Text style={styles.announceBtnText}>Announce</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>

            {/* Remaining Pending Items (outside the planned set) */}
            {plan.remainingItems.length > 0 && (
              <View style={styles.sectionCard}>
                <TouchableOpacity
                  style={styles.collapseHeader}
                  onPress={() => setShowAllRemaining((v) => !v)}
                >
                  <Text style={styles.sectionTitle}>
                    Other Pending Competitions ({plan.remainingItems.length})
                  </Text>
                  {showAllRemaining ? (
                    <ChevronUp size={18} color={ui.colors.textMuted} />
                  ) : (
                    <ChevronDown size={18} color={ui.colors.textMuted} />
                  )}
                </TouchableOpacity>

                {showAllRemaining && (
                  <View style={{ marginTop: 12, gap: 10 }}>
                    {plan.remainingItems.map((item) => (
                      <View key={item.item_id} style={styles.remainingRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.remainingTitle}>
                            {item.item_name_ml || item.item_name}
                          </Text>
                          <Text style={styles.remainingSub}>
                            {item.item_code ? `${item.item_code} · ` : ''}
                            {item.is_group ? 'Group' : 'Individual'}
                          </Text>
                        </View>
                        <View style={styles.itemActions}>
                          <TouchableOpacity
                            style={styles.previewBtn}
                            onPress={() => setPreviewItem(item)}
                          >
                            <Eye size={14} color={ui.colors.text} />
                            <Text style={styles.previewBtnText}>Preview</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.announceBtn, busy && styles.disabledBtn]}
                            onPress={() => requestAnnounceSingle(item)}
                            disabled={busy}
                          >
                            <CheckCircle2 size={14} color="#FFFFFF" />
                            <Text style={styles.announceBtnText}>Announce</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={styles.dismissBtn}
                            onPress={() => requestDismissSingle(item)}
                            disabled={busy}
                          >
                            <X size={15} color={ui.colors.textMuted} />
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )}
          </>
        ) : null}

        {/* Existing Announcer Link Modal (No QR bloat) */}
        <Modal
          visible={isLinkModalOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setIsLinkModalOpen(false)}
        >
          <Pressable
            style={styles.modalOverlay}
            onPress={() => setIsLinkModalOpen(false)}
          >
            <Pressable style={styles.linkModalCard} onPress={() => {}}>
              <View style={styles.linkModalHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.linkModalTitle}>Stage Announcer Link</Text>
                  <Text style={styles.linkModalSub}>
                    Share this existing link with your stage announcer (no login needed).
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setIsLinkModalOpen(false)}>
                  <X size={20} color={ui.colors.textMuted} />
                </TouchableOpacity>
              </View>

              {loadingLink ? (
                <ActivityIndicator
                  size="large"
                  color={ui.colors.primary}
                  style={{ marginVertical: 28 }}
                />
              ) : announcerLinkData ? (
                <View style={{ gap: 14 }}>
                  <View style={styles.tokenBox}>
                    <Text style={styles.tokenBoxLabel}>Access Code</Text>
                    <Text style={styles.tokenBoxValue}>{announcerLinkData.token}</Text>
                  </View>

                  <View style={styles.urlBox}>
                    <Text style={styles.urlBoxText} selectable>
                      {announcerLinkData.url}
                    </Text>
                  </View>

                  <View style={styles.linkModalActions}>
                    <TouchableOpacity style={styles.secondaryBtn} onPress={handleCopyLink}>
                      <Copy size={15} color={ui.colors.text} />
                      <Text style={styles.secondaryBtnText}>Copy Link</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.announceBtn}
                      onPress={() => Linking.openURL(announcerLinkData.url)}
                    >
                      <ExternalLink size={15} color="#FFFFFF" />
                      <Text style={styles.announceBtnText}>Open Portal</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : null}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Instant Local Preview Modal */}
        <ItemPreviewModal
          item={previewItem}
          onClose={() => setPreviewItem(null)}
          onAnnounce={requestAnnounceSingle}
          announcing={announceMutation.isPending}
        />

        {/* Cross-Platform Confirmation Modal (Web + Mobile safe) */}
        <AnnouncerConfirmModal
          visible={Boolean(confirmState)}
          title={confirmState?.title ?? ''}
          message={confirmState?.message ?? ''}
          confirmLabel={confirmState?.confirmLabel ?? 'Confirm'}
          tone={confirmState?.tone ?? 'primary'}
          loading={busy}
          onCancel={() => setConfirmState(null)}
          onConfirm={async () => {
            if (!confirmState) return;
            try {
              await confirmState.action();
              setConfirmState(null);
            } catch (e: any) {
              setConfirmState(null);
              showToast('error', e?.message || 'Action failed.');
            }
          }}
        />
      </ScrollView>
    </>
  );
}

export default function SmartAnnouncerPage() {
  return (
    <SmartAnnouncerErrorBoundary>
      <SmartAnnouncerContent />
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
    maxWidth: 1120,
    width: '100%',
    alignSelf: 'center',
    paddingBottom: 48,
  },
  centerScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 12,
    backgroundColor: ui.colors.background,
  },
  loaderText: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 14,
    color: ui.colors.textMuted,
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
    gap: 16,
    ...ui.shadow,
  },
  headerTitleGroup: {
    flex: 1,
    minWidth: 260,
  },
  headerBadgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: ui.colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  livePillText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 11,
    color: ui.colors.primary,
  },
  countPill: {
    backgroundColor: ui.colors.surfaceMuted,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: ui.colors.border,
  },
  countPillText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 11,
    color: ui.colors.text,
  },
  pageTitle: {
    fontFamily: 'Poppins_900Black',
    fontSize: 24,
    color: ui.colors.text,
  },
  pageSubtitle: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.textMuted,
    marginTop: 2,
  },
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
    borderWidth: 1,
    borderColor: ui.colors.border,
    backgroundColor: ui.colors.surface,
  },
  secondaryBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: ui.colors.text,
  },
  cleanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
    borderWidth: 1,
    borderColor: '#FDE68A',
    backgroundColor: ui.colors.warningSoft,
  },
  cleanBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: '#B45309',
  },
  disabledBtn: {
    opacity: 0.55,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: ui.colors.dangerSoft,
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: ui.radius.lg,
    padding: 12,
  },
  errorBannerText: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.danger,
    flex: 1,
  },
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: ui.colors.warningSoft,
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: ui.radius.lg,
    padding: 12,
  },
  infoBannerText: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12.5,
    color: '#92400E',
    flex: 1,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderWidth: 1,
    borderRadius: ui.radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  toastSuccess: {
    backgroundColor: ui.colors.successSoft,
    borderColor: '#BBF7D0',
  },
  toastError: {
    backgroundColor: ui.colors.dangerSoft,
    borderColor: '#FECACA',
  },
  toastInfo: {
    backgroundColor: ui.colors.infoSoft,
    borderColor: '#BFDBFE',
  },
  toastText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    flex: 1,
  },
  sectionCard: {
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 16,
    gap: 12,
    ...ui.shadow,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  sectionTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sectionTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 15,
    color: ui.colors.text,
  },
  sectionHint: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12,
    color: ui.colors.textMuted,
  },
  standingsStrip: {
    gap: 10,
    paddingVertical: 2,
  },
  standingChipCard: {
    minWidth: 140,
    maxWidth: 185,
    backgroundColor: ui.colors.surfaceMuted,
    borderRadius: ui.radius.lg,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 12,
    gap: 3,
  },
  standingFirstCard: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FDE68A',
  },
  standingSelectedCard: {
    borderColor: ui.colors.primary,
    borderWidth: 2,
    backgroundColor: ui.colors.primarySoft,
  },
  standingRankRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  standingRank: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 12,
    color: ui.colors.textMuted,
  },
  deltaBadge: {
    backgroundColor: ui.colors.primary,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  deltaBadgeText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 10,
    color: '#FFFFFF',
  },
  standingTeamName: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13,
    color: ui.colors.text,
  },
  standingPoints: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 14,
    color: ui.colors.primary,
  },
  controlsTopRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  setSizeWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  setSizeLabel: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: ui.colors.textMuted,
    marginRight: 2,
  },
  sizePill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: ui.radius.sm,
    backgroundColor: ui.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: ui.colors.border,
  },
  sizePillActive: {
    backgroundColor: ui.colors.primary,
    borderColor: ui.colors.primary,
  },
  sizePillText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 12,
    color: ui.colors.text,
  },
  sizePillTextActive: {
    color: '#FFFFFF',
  },
  sizeInput: {
    width: 44,
    height: 32,
    borderRadius: ui.radius.sm,
    borderWidth: 1,
    borderColor: ui.colors.border,
    backgroundColor: ui.colors.surface,
    textAlign: 'center',
    fontFamily: 'Montserrat_700Bold',
    fontSize: 12,
    color: ui.colors.text,
  },
  teamChipsRow: {
    gap: 8,
    paddingVertical: 2,
  },
  teamChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: ui.colors.border,
    backgroundColor: ui.colors.surfaceMuted,
  },
  teamChipActive: {
    backgroundColor: ui.colors.primary,
    borderColor: ui.colors.primary,
  },
  teamChipText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: ui.colors.text,
  },
  teamChipTextActive: {
    color: '#FFFFFF',
  },
  emptyCard: {
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 40,
    alignItems: 'center',
    gap: 10,
    ...ui.shadow,
  },
  emptyTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 18,
    color: ui.colors.text,
    textAlign: 'center',
  },
  emptySubtitle: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.textMuted,
    textAlign: 'center',
    maxWidth: 480,
  },
  orangeWarningCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: '#FFF7ED',
    borderWidth: 1.5,
    borderColor: '#FB923C',
    borderRadius: ui.radius.xl,
    padding: 16,
  },
  orangeWarningTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 14,
    color: '#C2410C',
    marginBottom: 4,
  },
  orangeWarningBody: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13.5,
    lineHeight: 20,
    color: '#EA580C',
  },
  summaryCard: {
    backgroundColor: ui.colors.primarySoft,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: '#99F6E4',
    padding: 18,
    gap: 14,
  },
  summaryTopRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  summaryEyebrow: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 11,
    letterSpacing: 0.6,
    color: ui.colors.primary,
  },
  summaryHeadline: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 16,
    color: ui.colors.text,
    marginTop: 2,
  },
  summaryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  setLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: ui.colors.surface,
    borderWidth: 1,
    borderColor: ui.colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
  },
  setLinkBtnSynced: {
    backgroundColor: '#CCFBF1',
  },
  setLinkBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: ui.colors.primary,
  },
  announceSetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: ui.colors.primary,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
  },
  announceSetBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: '#FFFFFF',
  },
  projectedGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  projectedMiniCard: {
    flex: 1,
    minWidth: 150,
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.lg,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 12,
  },
  projectedRankLabel: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 10.5,
    color: ui.colors.textMuted,
    textTransform: 'uppercase',
  },
  projectedTeamName: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13.5,
    color: ui.colors.text,
    marginTop: 2,
  },
  projectedPts: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 14,
    color: ui.colors.primary,
    marginTop: 2,
  },
  listGap: {
    gap: 12,
  },
  itemCard: {
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 16,
    gap: 12,
    ...ui.shadow,
  },
  itemCardPrimary: {
    borderColor: ui.colors.primary,
    borderWidth: 2,
  },
  itemCardTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  stepBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: ui.colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBadgeText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 13,
    color: ui.colors.primary,
  },
  itemTitleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  itemTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 16,
    color: ui.colors.text,
  },
  itemSubtitle: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12.5,
    color: ui.colors.textMuted,
    marginTop: 2,
  },
  recommendedPill: {
    backgroundColor: ui.colors.primary,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  recommendedPillText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 10,
    color: '#FFFFFF',
    textTransform: 'uppercase',
  },
  leadChangePill: {
    backgroundColor: ui.colors.warningSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  leadChangePillText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 10,
    color: '#B45309',
    textTransform: 'uppercase',
  },
  itemMetaChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: ui.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: ui.colors.border,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  metaChipText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 10.5,
    color: ui.colors.text,
  },
  targetDeltaChip: {
    backgroundColor: ui.colors.successSoft,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  targetDeltaChipText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 10.5,
    color: ui.colors.success,
  },
  dismissBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: ui.colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemCardBottom: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: ui.colors.surfaceMuted,
  },
  stepImpactBox: {
    flex: 1,
    minWidth: 240,
    backgroundColor: ui.colors.surfaceMuted,
    borderRadius: ui.radius.md,
    padding: 10,
    gap: 4,
  },
  stepImpactLabel: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12,
    color: ui.colors.textMuted,
  },
  stepTop3Row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  stepTop3Text: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 11,
    color: ui.colors.text,
  },
  itemActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  previewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 9,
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
  announceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: ui.radius.md,
    backgroundColor: ui.colors.primary,
  },
  announceBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12.5,
    color: '#FFFFFF',
  },
  collapseHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  remainingRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    borderRadius: ui.radius.lg,
    borderWidth: 1,
    borderColor: ui.colors.border,
    backgroundColor: ui.colors.surfaceMuted,
  },
  remainingTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 14,
    color: ui.colors.text,
  },
  remainingSub: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12,
    color: ui.colors.textMuted,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  linkModalCard: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 22,
    gap: 16,
    ...ui.shadow,
  },
  linkModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  linkModalTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 18,
    color: ui.colors.text,
  },
  linkModalSub: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12.5,
    color: ui.colors.textMuted,
    marginTop: 2,
  },
  tokenBox: {
    backgroundColor: ui.colors.primarySoft,
    borderRadius: ui.radius.lg,
    padding: 14,
    alignItems: 'center',
  },
  tokenBoxLabel: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 10.5,
    color: ui.colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  tokenBoxValue: {
    fontFamily: 'Poppins_900Black',
    fontSize: 26,
    color: ui.colors.primary,
    letterSpacing: 4,
    marginTop: 4,
  },
  urlBox: {
    backgroundColor: ui.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: ui.colors.border,
    borderRadius: ui.radius.md,
    padding: 12,
  },
  urlBoxText: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12.5,
    color: ui.colors.text,
  },
  linkModalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
});
