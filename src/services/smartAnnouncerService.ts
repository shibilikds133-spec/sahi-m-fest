import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../core/config/supabase';
import {
  AnnouncerTeamOption,
  PendingAnnouncerItem,
  PendingItemEntry,
  PendingItemTeamImpact,
  SmartAnnouncerQueueState,
  SmartAnnouncerSnapshot,
  TeamStanding,
  sortStandings,
} from './smartAnnouncerEngine';

const QUEUE_STATE_STORAGE_PREFIX = 'smart_announcer_queue_state:';

const isMissingRpcError = (error: any, rpcName?: string): boolean => {
  if (!error) return false;
  const code = String(error.code ?? '');
  const msg = String(error.message ?? '');
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    (rpcName ? msg.includes(rpcName) && msg.toLowerCase().includes('could not find') : false)
  );
};

const toNum = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

async function readLocalQueueState(festivalId: string): Promise<SmartAnnouncerQueueState> {
  try {
    const raw = await AsyncStorage.getItem(`${QUEUE_STATE_STORAGE_PREFIX}${festivalId}`);
    if (!raw) {
      return { queue_cleared_at: null, dismissed_item_ids: [], active_set_item_ids: [] };
    }
    const parsed = JSON.parse(raw);
    return {
      queue_cleared_at: parsed.queue_cleared_at ?? null,
      dismissed_item_ids: Array.isArray(parsed.dismissed_item_ids) ? parsed.dismissed_item_ids : [],
      active_set_item_ids: Array.isArray(parsed.active_set_item_ids) ? parsed.active_set_item_ids : [],
    };
  } catch {
    return { queue_cleared_at: null, dismissed_item_ids: [], active_set_item_ids: [] };
  }
}

async function writeLocalQueueState(festivalId: string, state: SmartAnnouncerQueueState): Promise<void> {
  try {
    await AsyncStorage.setItem(`${QUEUE_STATE_STORAGE_PREFIX}${festivalId}`, JSON.stringify(state));
  } catch {
    // Best-effort local persistence
  }
}

function normalizeStandings(raw: any[]): TeamStanding[] {
  return sortStandings(
    (raw || [])
      .filter((r) => Boolean(r?.organisation_id))
      .map((r) => ({
        organisation_id: String(r.organisation_id),
        organisation_name: String(r.organisation_name || 'Unassigned'),
        total_points: toNum(r.total_points),
        first_place_count: toNum(r.first_place_count),
        second_place_count: toNum(r.second_place_count),
        third_place_count: toNum(r.third_place_count),
        grade_a_count: toNum(r.grade_a_count),
        grace_marks_awarded: toNum(r.grace_marks_awarded),
      })),
  );
}

function normalizeSnapshot(raw: any): SmartAnnouncerSnapshot {
  const queueStateRaw = raw?.queue_state ?? {};
  const settingsRaw = raw?.leaderboard_settings ?? {};
  return {
    festival: raw?.festival ?? null,
    overall_standings: normalizeStandings(raw?.overall_standings ?? []),
    pending_items: Array.isArray(raw?.pending_items)
      ? raw.pending_items.map((item: any) => ({
          item_id: String(item.item_id),
          item_name: String(item.item_name ?? ''),
          item_name_ml: String(item.item_name_ml ?? ''),
          item_code: String(item.item_code ?? ''),
          category_codes: Array.isArray(item.category_codes) ? item.category_codes : [],
          is_group: Boolean(item.is_group),
          latest_published_at: item.latest_published_at ?? null,
          team_impacts: Array.isArray(item.team_impacts)
            ? item.team_impacts.map((ti: any) => ({
                organisation_id: String(ti.organisation_id),
                organisation_name: String(ti.organisation_name ?? 'Unknown Team'),
                points: toNum(ti.points),
                first_place_count: toNum(ti.first_place_count),
                second_place_count: toNum(ti.second_place_count),
                third_place_count: toNum(ti.third_place_count),
                grade_a_count: toNum(ti.grade_a_count),
              }))
            : [],
          entries: Array.isArray(item.entries)
            ? item.entries.map((e: any) => ({
                result_id: String(e.result_id),
                rank: e.rank === null || e.rank === undefined ? null : toNum(e.rank),
                grade: e.grade ?? null,
                points_awarded: toNum(e.points_awarded),
                total_score: e.total_score === null || e.total_score === undefined ? null : toNum(e.total_score),
                code_letter: e.code_letter ?? null,
                participant_name: String(e.participant_name ?? 'Unknown'),
                chest_number: String(e.chest_number ?? ''),
                organisation_id: e.organisation_id ? String(e.organisation_id) : null,
                organisation_name: String(e.organisation_name ?? 'Unknown Team'),
              }))
            : [],
        }))
      : [],
    teams: Array.isArray(raw?.teams)
      ? raw.teams.map((t: any) => ({ id: String(t.id), name: String(t.name) }))
      : [],
    leaderboard_settings: {
      is_public_visible: Boolean(settingsRaw.is_public_visible),
      ranking_mode: String(settingsRaw.ranking_mode || 'ALL'),
      item_limit:
        settingsRaw.item_limit === null || settingsRaw.item_limit === undefined
          ? null
          : toNum(settingsRaw.item_limit),
    },
    queue_state: {
      queue_cleared_at: queueStateRaw.queue_cleared_at ?? null,
      dismissed_item_ids: Array.isArray(queueStateRaw.dismissed_item_ids)
        ? queueStateRaw.dismissed_item_ids.map(String)
        : [],
      active_set_item_ids: Array.isArray(queueStateRaw.active_set_item_ids)
        ? queueStateRaw.active_set_item_ids.map(String)
        : [],
    },
    fallbackMode: Boolean(raw?.fallbackMode),
  };
}

/**
 * Fallback snapshot builder used only when the new SQL migration has not yet been
 * applied to the target Supabase database. Still executes a single parallel load,
 * uses get_public_leaderboard for exact baseline parity, and filters out all
 * already-published rows before building pending items.
 */
async function buildFallbackAdminSnapshot(
  tenantId: string,
  festivalId: string,
): Promise<SmartAnnouncerSnapshot> {
  const [lbRes, adminResultsRes, orgsRes, settingsRes, localQueueState] = await Promise.all([
    supabase.rpc('get_public_leaderboard', { p_tenant_id: tenantId, p_festival_id: festivalId }),
    supabase.rpc('get_admin_published_results', { p_tenant_id: tenantId, p_festival_id: festivalId }),
    supabase.rpc('get_visible_organisations', { p_tenant_id: tenantId }),
    supabase
      .from('festival_leaderboard_settings')
      .select('is_public_visible, ranking_mode, item_limit')
      .eq('festival_id', festivalId)
      .maybeSingle(),
    readLocalQueueState(festivalId),
  ]);

  if (lbRes.error) throw new Error(lbRes.error.message);
  if (adminResultsRes.error) throw new Error(adminResultsRes.error.message);

  const standings = normalizeStandings(lbRes.data ?? []);
  const dismissedSet = new Set(localQueueState.dismissed_item_ids);
  const clearedAtMs = localQueueState.queue_cleared_at
    ? new Date(localQueueState.queue_cleared_at).getTime()
    : null;

  // Exclude already-public rows immediately so published results never enter Smart Announcer logic.
  const pendingRows = (adminResultsRes.data ?? []).filter(
    (r: any) =>
      r.published === true &&
      r.result_status === 'published' &&
      r.public_visible !== true &&
      r.item_id &&
      !dismissedSet.has(String(r.item_id)),
  );

  // Deduplicate per (registration_id || result_id, item_id) using latest published_at.
  const dedupMap = new Map<string, any>();
  for (const row of pendingRows) {
    const key = `${row.registration_id ?? row.result_id}:${row.item_id}`;
    const prev = dedupMap.get(key);
    if (!prev) {
      dedupMap.set(key, row);
    } else {
      const prevTime = prev.published_at ? new Date(prev.published_at).getTime() : 0;
      const currTime = row.published_at ? new Date(row.published_at).getTime() : 0;
      if (currTime >= prevTime) dedupMap.set(key, row);
    }
  }

  const itemGroups = new Map<string, any[]>();
  for (const row of dedupMap.values()) {
    const id = String(row.item_id);
    const list = itemGroups.get(id) ?? [];
    list.push(row);
    itemGroups.set(id, list);
  }

  const pendingItems: PendingAnnouncerItem[] = [];
  for (const [itemId, rows] of itemGroups.entries()) {
    let latestPubAt: string | null = null;
    let latestMs = 0;
    for (const r of rows) {
      if (r.published_at) {
        const ms = new Date(r.published_at).getTime();
        if (ms > latestMs) {
          latestMs = ms;
          latestPubAt = r.published_at;
        }
      }
    }

    if (clearedAtMs !== null && latestMs <= clearedAtMs) {
      continue;
    }

    const impactMap = new Map<string, PendingItemTeamImpact>();
    const entries: PendingItemEntry[] = [];

    for (const r of rows) {
      const orgId = r.organisation_id ? String(r.organisation_id) : null;
      const orgName = String(r.organisation_name || 'Unassigned');
      const rank = r.rank === null || r.rank === undefined ? null : toNum(r.rank);
      const pts = toNum(r.points_awarded);

      if (orgId) {
        const existing = impactMap.get(orgId) ?? {
          organisation_id: orgId,
          organisation_name: orgName,
          points: 0,
          first_place_count: 0,
          second_place_count: 0,
          third_place_count: 0,
          grade_a_count: 0,
        };
        existing.points += pts;
        if (rank === 1) existing.first_place_count += 1;
        if (rank === 2) existing.second_place_count += 1;
        if (rank === 3) existing.third_place_count += 1;
        if (r.grade === 'A') existing.grade_a_count += 1;
        impactMap.set(orgId, existing);
      }

      entries.push({
        result_id: String(r.result_id),
        rank,
        grade: r.grade ?? null,
        points_awarded: pts,
        total_score: r.total_score === null || r.total_score === undefined ? null : toNum(r.total_score),
        code_letter: null,
        participant_name: String(r.participant_name || orgName || 'Unknown'),
        chest_number: String(r.chest_number || ''),
        organisation_id: orgId,
        organisation_name: orgName,
      });
    }

    entries.sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
    const sample = rows[0];
    pendingItems.push({
      item_id: itemId,
      item_name: String(sample.item_name || sample.item_name_ml || 'Competition'),
      item_name_ml: String(sample.item_name_ml || ''),
      item_code: '',
      category_codes: [],
      is_group: Boolean(sample.is_group),
      latest_published_at: latestPubAt,
      team_impacts: Array.from(impactMap.values()),
      entries,
    });
  }

  const orgRows = Array.isArray(orgsRes.data) ? orgsRes.data : [];
  const parentIds = new Set(orgRows.map((o: any) => o.parent_id).filter(Boolean));
  const leafOrgs = orgRows.filter((o: any) => !parentIds.has(o.id) && o.parent_id !== null);
  const teamMap = new Map<string, AnnouncerTeamOption>();
  for (const o of leafOrgs.length > 0 ? leafOrgs : orgRows) {
    teamMap.set(String(o.id), { id: String(o.id), name: String(o.name) });
  }
  for (const s of standings) {
    if (!teamMap.has(s.organisation_id)) {
      teamMap.set(s.organisation_id, { id: s.organisation_id, name: s.organisation_name });
    }
  }

  return normalizeSnapshot({
    festival: { id: festivalId, custom_name: null, level: null },
    overall_standings: standings,
    pending_items: pendingItems,
    teams: Array.from(teamMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    leaderboard_settings: settingsRes.data ?? {
      is_public_visible: false,
      ranking_mode: 'ALL',
      item_limit: null,
    },
    queue_state: localQueueState,
    fallbackMode: true,
  });
}

export const smartAnnouncerService = {
  async fetchAdminSnapshot(tenantId: string, festivalId: string): Promise<SmartAnnouncerSnapshot> {
    const { data, error } = await supabase.rpc('get_smart_announcer_snapshot', {
      p_tenant_id: tenantId,
      p_festival_id: festivalId,
    });

    if (error) {
      if (isMissingRpcError(error, 'get_smart_announcer_snapshot')) {
        return buildFallbackAdminSnapshot(tenantId, festivalId);
      }
      throw new Error(error.message);
    }

    const snapshot = normalizeSnapshot(data);
    // Merge any locally stored cleared/dismissed state in case user cleared while offline/pre-migration.
    const localState = await readLocalQueueState(festivalId);
    if (localState.queue_cleared_at && !snapshot.queue_state.queue_cleared_at) {
      const clearedMs = new Date(localState.queue_cleared_at).getTime();
      const dismissedSet = new Set(localState.dismissed_item_ids);
      snapshot.pending_items = snapshot.pending_items.filter((item) => {
        if (dismissedSet.has(item.item_id)) return false;
        if (!item.latest_published_at) return false;
        return new Date(item.latest_published_at).getTime() > clearedMs;
      });
    }
    return snapshot;
  },

  async announceItems(
    tenantId: string,
    festivalId: string,
    itemIds: string[],
  ): Promise<{ publishedAt: string; updatedCount: number }> {
    if (itemIds.length === 0) {
      return { publishedAt: new Date().toISOString(), updatedCount: 0 };
    }

    const { data, error } = await supabase.rpc('set_announcer_items_public_visibility', {
      p_tenant_id: tenantId,
      p_festival_id: festivalId,
      p_item_ids: itemIds,
      p_is_public: true,
    });

    if (error) {
      if (isMissingRpcError(error, 'set_announcer_items_public_visibility')) {
        const now = new Date().toISOString();
        const { error: updateError } = await supabase
          .from('results')
          .update({ public_visible: true, published_at: now })
          .eq('festival_id', festivalId)
          .eq('published', true)
          .eq('result_status', 'published')
          .in('item_id', itemIds);
        if (updateError) throw new Error(updateError.message);
        return { publishedAt: now, updatedCount: itemIds.length };
      }
      throw new Error(error.message);
    }

    return {
      publishedAt: data?.published_at ?? new Date().toISOString(),
      updatedCount: toNum(data?.updated_count ?? itemIds.length),
    };
  },

  async clearQueue(
    tenantId: string,
    festivalId: string,
    dismissItemIds: string[],
    resetCutoff: boolean,
  ): Promise<SmartAnnouncerQueueState> {
    const { data, error } = await supabase.rpc('clear_smart_announcer_queue', {
      p_tenant_id: tenantId,
      p_festival_id: festivalId,
      p_dismiss_item_ids: dismissItemIds.length > 0 ? dismissItemIds : null,
      p_reset_cutoff: resetCutoff,
    });

    const prevLocal = await readLocalQueueState(festivalId);
    const mergedLocal: SmartAnnouncerQueueState = {
      queue_cleared_at: resetCutoff
        ? data?.queue_cleared_at ?? new Date().toISOString()
        : prevLocal.queue_cleared_at,
      dismissed_item_ids: Array.from(
        new Set([...prevLocal.dismissed_item_ids, ...dismissItemIds]),
      ),
      active_set_item_ids: resetCutoff
        ? []
        : prevLocal.active_set_item_ids.filter((id) => !dismissItemIds.includes(id)),
    };

    if (error) {
      if (isMissingRpcError(error, 'clear_smart_announcer_queue')) {
        await writeLocalQueueState(festivalId, mergedLocal);
        return mergedLocal;
      }
      throw new Error(error.message);
    }

    const nextState: SmartAnnouncerQueueState = {
      queue_cleared_at: data?.queue_cleared_at ?? mergedLocal.queue_cleared_at,
      dismissed_item_ids: Array.isArray(data?.dismissed_item_ids)
        ? data.dismissed_item_ids.map(String)
        : mergedLocal.dismissed_item_ids,
      active_set_item_ids: Array.isArray(data?.active_set_item_ids)
        ? data.active_set_item_ids.map(String)
        : mergedLocal.active_set_item_ids,
    };
    await writeLocalQueueState(festivalId, nextState);
    return nextState;
  },

  async saveActiveSet(
    tenantId: string,
    festivalId: string,
    itemIds: string[],
  ): Promise<string[]> {
    const { data, error } = await supabase.rpc('save_announcer_active_set', {
      p_tenant_id: tenantId,
      p_festival_id: festivalId,
      p_item_ids: itemIds,
    });

    if (error) {
      if (isMissingRpcError(error, 'save_announcer_active_set')) {
        const local = await readLocalQueueState(festivalId);
        local.active_set_item_ids = itemIds;
        await writeLocalQueueState(festivalId, local);
        return itemIds;
      }
      throw new Error(error.message);
    }

    const savedIds = Array.isArray(data?.active_set_item_ids)
      ? data.active_set_item_ids.map(String)
      : itemIds;
    const local = await readLocalQueueState(festivalId);
    local.active_set_item_ids = savedIds;
    await writeLocalQueueState(festivalId, local);
    return savedIds;
  },

  async getOrCreateAnnouncerLink(
    tenantId: string,
    festivalId: string,
    userId?: string | null,
  ): Promise<{ token: string; url: string }> {
    const { data: existing, error: fetchError } = await supabase
      .from('announcer_tokens')
      .select('token, expires_at')
      .eq('festival_id', festivalId)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (fetchError) throw new Error(fetchError.message);

    const isStillValid =
      existing?.token &&
      (!existing.expires_at || new Date(existing.expires_at).getTime() > Date.now());

    let token = isStillValid ? String(existing!.token) : '';

    if (!token) {
      const generated = Math.random().toString(36).substring(2, 8).toUpperCase();
      const { error: insertError } = await supabase.from('announcer_tokens').insert({
        tenant_id: tenantId,
        festival_id: festivalId,
        token: generated,
        is_active: true,
        created_by: userId ?? null,
      });
      if (insertError) throw new Error(insertError.message);
      token = generated;
    }

    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://sahi-app.com';

    return {
      token,
      url: `${origin}/announcer/${encodeURIComponent(token)}`,
    };
  },

  async fetchPortalSnapshot(token: string): Promise<SmartAnnouncerSnapshot> {
    const cleanToken = token.trim();
    const { data, error } = await supabase.rpc('get_announcer_portal_snapshot', {
      p_token: cleanToken,
    });

    if (error) {
      throw new Error(error.message || 'Invalid or expired announcer link.');
    }

    return normalizeSnapshot(data);
  },

  async togglePortalItem(
    token: string,
    itemId: string,
    isPublic: boolean,
  ): Promise<{ publishedAt: string }> {
    const { data, error } = await supabase.rpc('toggle_announcer_result_visibility', {
      p_token: token.trim(),
      p_item_id: itemId,
      p_is_public: isPublic,
    });

    if (error) throw new Error(error.message || 'Failed to update result visibility.');
    return { publishedAt: data?.published_at ?? new Date().toISOString() };
  },
};
