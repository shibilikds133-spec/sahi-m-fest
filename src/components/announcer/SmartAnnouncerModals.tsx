import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AlertTriangle, Award, CheckCircle2, Users, User as UserIcon, X } from 'lucide-react-native';
import { ui } from '@/constants/designSystem';
import { PendingAnnouncerItem } from '@/services/smartAnnouncerEngine';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Isolates Smart Announcer runtime failures so Main Results and Admin Portal
 * navigation are never affected.
 */
export class SmartAnnouncerErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset?: () => void },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode; onReset?: () => void }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected Smart Announcer display error.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('[SmartAnnouncerErrorBoundary]', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.errorContainer}>
          <View style={styles.errorCard}>
            <AlertTriangle size={36} color="#EA580C" />
            <Text style={styles.errorTitle}>Smart Announcer Unavailable</Text>
            <Text style={styles.errorMessage}>{this.state.message}</Text>
            <Text style={styles.errorHint}>
              Main Results and Leaderboard are completely unaffected.
            </Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() => {
                this.setState({ hasError: false, message: '' });
                this.props.onReset?.();
              }}
            >
              <Text style={styles.retryBtnText}>Reload View</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    }
    return this.props.children;
  }
}

export interface ConfirmModalProps {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'warning' | 'danger';
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function AnnouncerConfirmModal({
  visible,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const confirmBg =
    tone === 'danger'
      ? ui.colors.danger
      : tone === 'warning'
        ? '#EA580C'
        : ui.colors.primary;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.overlay} onPress={loading ? undefined : onCancel}>
        <Pressable style={styles.confirmCard} onPress={() => {}}>
          <Text style={styles.confirmTitle}>{title}</Text>
          <Text style={styles.confirmMessage}>{message}</Text>
          <View style={styles.confirmActions}>
            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={onCancel}
              disabled={loading}
            >
              <Text style={styles.cancelBtnText}>{cancelLabel}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.confirmBtn, { backgroundColor: confirmBg }, loading && styles.disabled]}
              onPress={onConfirm}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={styles.confirmBtnText}>{confirmLabel}</Text>
              )}
            </TouchableOpacity>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export interface ItemPreviewModalProps {
  item: PendingAnnouncerItem | null;
  onClose: () => void;
  onAnnounce?: (item: PendingAnnouncerItem) => void;
  announcing?: boolean;
}

export function ItemPreviewModal({
  item,
  onClose,
  onAnnounce,
  announcing = false,
}: ItemPreviewModalProps) {
  return (
    <Modal visible={Boolean(item)} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.previewCard} onPress={() => {}}>
          {item && (
            <>
              <View style={styles.previewHeader}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.previewTitle}>
                    {item.item_name_ml || item.item_name}
                  </Text>
                  {item.item_name_ml && item.item_name && item.item_name_ml !== item.item_name ? (
                    <Text style={styles.previewSubtitle}>{item.item_name}</Text>
                  ) : null}
                  <View style={styles.metaChipRow}>
                    {item.item_code ? (
                      <View style={styles.metaChip}>
                        <Text style={styles.metaChipText}>{item.item_code}</Text>
                      </View>
                    ) : null}
                    <View style={styles.metaChip}>
                      {item.is_group ? (
                        <Users size={12} color={ui.colors.primary} style={{ marginRight: 4 }} />
                      ) : (
                        <UserIcon size={12} color={ui.colors.primary} style={{ marginRight: 4 }} />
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
                  </View>
                </View>
                <TouchableOpacity onPress={onClose} style={styles.closeIconBtn}>
                  <X size={20} color={ui.colors.textMuted} />
                </TouchableOpacity>
              </View>

              <ScrollView style={styles.previewScroll}>
                {item.entries.length === 0 ? (
                  <Text style={styles.emptyPreviewText}>No participant rows found.</Text>
                ) : (
                  item.entries.map((entry, idx) => {
                    const rankColor =
                      entry.rank === 1
                        ? '#EAB308'
                        : entry.rank === 2
                          ? '#94A3B8'
                          : entry.rank === 3
                            ? '#CD7F32'
                            : ui.colors.textSubtle;

                    return (
                      <View
                        key={entry.result_id || `${idx}`}
                        style={[
                          styles.entryRow,
                          entry.rank === 1 && styles.entryRowFirst,
                        ]}
                      >
                        <View style={styles.rankCol}>
                          {entry.rank ? (
                            <>
                              <Award size={20} color={rankColor} />
                              <Text style={styles.rankText}>#{entry.rank}</Text>
                            </>
                          ) : (
                            <Text style={styles.rankDash}>-</Text>
                          )}
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.entryName}>{entry.participant_name}</Text>
                          <View style={styles.entryMetaRow}>
                            <Text style={styles.entryTeam}>{entry.organisation_name}</Text>
                            {entry.chest_number ? (
                              <Text style={styles.entryMeta}>· Chest #{entry.chest_number}</Text>
                            ) : null}
                            {entry.code_letter ? (
                              <Text style={styles.entryMeta}>· Code {entry.code_letter}</Text>
                            ) : null}
                            {entry.grade ? (
                              <Text style={styles.entryGrade}>· Grade {entry.grade}</Text>
                            ) : null}
                          </View>
                        </View>
                        <View style={styles.pointsBadge}>
                          <Text style={styles.pointsBadgeText}>+{entry.points_awarded} pts</Text>
                        </View>
                      </View>
                    );
                  })
                )}
              </ScrollView>

              <View style={styles.previewFooter}>
                <TouchableOpacity style={styles.cancelBtn} onPress={onClose}>
                  <Text style={styles.cancelBtnText}>Close</Text>
                </TouchableOpacity>
                {onAnnounce && (
                  <TouchableOpacity
                    style={[styles.confirmBtn, { backgroundColor: ui.colors.primary }]}
                    onPress={() => onAnnounce(item)}
                    disabled={announcing}
                  >
                    {announcing ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <CheckCircle2 size={16} color="#FFFFFF" />
                        <Text style={styles.confirmBtnText}>Announce Item</Text>
                      </>
                    )}
                  </TouchableOpacity>
                )}
              </View>
            </>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  errorContainer: {
    flex: 1,
    backgroundColor: ui.colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  errorCard: {
    maxWidth: 440,
    width: '100%',
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: '#FDBA74',
    padding: 24,
    alignItems: 'center',
    gap: 10,
    ...ui.shadow,
  },
  errorTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 18,
    color: ui.colors.text,
    textAlign: 'center',
  },
  errorMessage: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.textMuted,
    textAlign: 'center',
  },
  errorHint: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12,
    color: ui.colors.success,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: 8,
    backgroundColor: ui.colors.primary,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
  },
  retryBtnText: {
    fontFamily: 'Poppins_700Bold',
    color: '#FFFFFF',
    fontSize: 13,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  confirmCard: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    padding: 22,
    gap: 12,
    ...ui.shadow,
  },
  confirmTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 17,
    color: ui.colors.text,
  },
  confirmMessage: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13.5,
    lineHeight: 20,
    color: ui.colors.textMuted,
  },
  confirmActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 6,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
    borderWidth: 1,
    borderColor: ui.colors.border,
    backgroundColor: ui.colors.surface,
  },
  cancelBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13,
    color: ui.colors.textMuted,
  },
  confirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: ui.radius.md,
    minWidth: 100,
  },
  confirmBtnText: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 13,
    color: '#FFFFFF',
  },
  disabled: {
    opacity: 0.65,
  },
  previewCard: {
    width: '100%',
    maxWidth: 580,
    maxHeight: '85%',
    backgroundColor: ui.colors.surface,
    borderRadius: ui.radius.xl,
    borderWidth: 1,
    borderColor: ui.colors.border,
    overflow: 'hidden',
    ...ui.shadow,
  },
  previewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: ui.colors.border,
    backgroundColor: ui.colors.surfaceMuted,
  },
  previewTitle: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 18,
    color: ui.colors.text,
  },
  previewSubtitle: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.textMuted,
    marginTop: 2,
  },
  metaChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: ui.colors.surface,
    borderWidth: 1,
    borderColor: ui.colors.border,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  metaChipText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 11,
    color: ui.colors.text,
  },
  closeIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: ui.colors.surface,
    borderWidth: 1,
    borderColor: ui.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewScroll: {
    padding: 18,
  },
  emptyPreviewText: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 13,
    color: ui.colors.textMuted,
    textAlign: 'center',
    paddingVertical: 24,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: ui.radius.lg,
    borderWidth: 1,
    borderColor: ui.colors.border,
    backgroundColor: ui.colors.surface,
    marginBottom: 10,
  },
  entryRowFirst: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  rankCol: {
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 12,
    color: ui.colors.text,
    marginTop: 2,
  },
  rankDash: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 14,
    color: ui.colors.textSubtle,
  },
  entryName: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 14,
    color: ui.colors.text,
  },
  entryMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 3,
  },
  entryTeam: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12,
    color: ui.colors.primary,
  },
  entryMeta: {
    fontFamily: 'Poppins_400Regular',
    fontSize: 12,
    color: ui.colors.textMuted,
  },
  entryGrade: {
    fontFamily: 'Poppins_700Bold',
    fontSize: 12,
    color: ui.colors.text,
  },
  pointsBadge: {
    backgroundColor: ui.colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: ui.radius.sm,
  },
  pointsBadgeText: {
    fontFamily: 'Montserrat_700Bold',
    fontSize: 12,
    color: ui.colors.primary,
  },
  previewFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: ui.colors.border,
    backgroundColor: ui.colors.surfaceMuted,
  },
});
