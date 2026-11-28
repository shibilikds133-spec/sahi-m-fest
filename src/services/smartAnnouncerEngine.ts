/**
 * Pure client-side calculation engine for Smart Announcer.
 * - Zero Supabase / React Native imports so it runs in-memory and in Node tests.
 * - Uses exact Main Leaderboard tie-break rules (total_points, 1st, 2nd, 3rd, grade_a).
 * - Computes 5-item (configurable) sets with manual team targeting + suspense scoring,
 *   plus clear unreachability warnings when #1 cannot be reached in the set.
 */

export interface TeamStanding {
  organisation_id: string;
  organisation_name: string;
  total_points: number;
  first_place_count: number;
  second_place_count: number;
  third_place_count: number;
  grade_a_count: number;
  grace_marks_awarded?: number;
}

export interface PendingItemTeamImpact {
  organisation_id: string;
  organisation_name: string;
  points: number;
  first_place_count: number;
  second_place_count: number;
  third_place_count: number;
  grade_a_count: number;
}

export interface PendingItemEntry {
  result_id: string;
  rank: number | null;
  grade: string | null;
  points_awarded: number;
  total_score: number | null;
  code_letter: string | null;
  participant_name: string;
  chest_number: string;
  organisation_id: string | null;
  organisation_name: string;
}

export interface PendingAnnouncerItem {
  item_id: string;
  item_name: string;
  item_name_ml: string;
  item_code: string;
  category_codes: string[];
  is_group: boolean;
  latest_published_at: string | null;
  team_impacts: PendingItemTeamImpact[];
  entries: PendingItemEntry[];
}

export interface AnnouncerTeamOption {
  id: string;
  name: string;
}

export interface SmartAnnouncerLeaderboardSettings {
  is_public_visible: boolean;
  ranking_mode: string;
  item_limit: number | null;
}

export interface SmartAnnouncerQueueState {
  queue_cleared_at: string | null;
  dismissed_item_ids: string[];
  active_set_item_ids: string[];
}

export interface SmartAnnouncerSnapshot {
  festival: {
    id: string;
    custom_name: string | null;
    level: string | null;
  } | null;
  overall_standings: TeamStanding[];
  pending_items: PendingAnnouncerItem[];
  teams: AnnouncerTeamOption[];
  leaderboard_settings: SmartAnnouncerLeaderboardSettings;
  queue_state: SmartAnnouncerQueueState;
  fallbackMode?: boolean;
}

export interface PlannedSetItem {
  item: PendingAnnouncerItem;
  stepNumber: number;
  targetTeamDelta: number;
  projectedTop3: TeamStanding[];
  projectedLeaderId: string | null;
  projectedLeaderName: string;
  stepGap12: number;
  stepSuspenseScore: number;
  leadChangedAtStep: boolean;
  targetRankAfterStep: number | null;
}

export interface SmartSetPlan {
  targetTeamId: string | null;
  targetTeamName: string | null;
  requestedSetSize: number;
  effectiveSetSize: number;
  reachable: boolean;
  bestPossibleRank: number | null;
  currentRank: number | null;
  pointsShortOfFirst: number;
  targetProjectedPoints: number;
  leaderProjectedPoints: number;
  warningMessageMl: string | null;
  items: PlannedSetItem[];
  remainingItems: PendingAnnouncerItem[];
  currentTop3: TeamStanding[];
  projectedTop3: TeamStanding[];
  projectedStandings: TeamStanding[];
  suspenseScore: number;
  gap12: number;
  gap23: number;
  leadChanged: boolean;
  targetPointsByTeamId: Record<string, number>;
}

const toNum = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Exact Main Leaderboard sort order matching `get_public_leaderboard`.
 */
export function sortStandings(standings: TeamStanding[]): TeamStanding[] {
  return [...standings].sort((a, b) => {
    if (b.total_points !== a.total_points) return b.total_points - a.total_points;
    if (b.first_place_count !== a.first_place_count) return b.first_place_count - a.first_place_count;
    if (b.second_place_count !== a.second_place_count) return b.second_place_count - a.second_place_count;
    if (b.third_place_count !== a.third_place_count) return b.third_place_count - a.third_place_count;
    if (b.grade_a_count !== a.grade_a_count) return b.grade_a_count - a.grade_a_count;
    return a.organisation_name.localeCompare(b.organisation_name);
  });
}

export function applyItemsToStandings(
  baseline: TeamStanding[],
  items: PendingAnnouncerItem[],
): TeamStanding[] {
  const map = new Map<string, TeamStanding>();

  for (const row of baseline) {
    if (!row.organisation_id) continue;
    map.set(row.organisation_id, {
      organisation_id: row.organisation_id,
      organisation_name: row.organisation_name,
      total_points: toNum(row.total_points),
      first_place_count: toNum(row.first_place_count),
      second_place_count: toNum(row.second_place_count),
      third_place_count: toNum(row.third_place_count),
      grade_a_count: toNum(row.grade_a_count),
      grace_marks_awarded: toNum(row.grace_marks_awarded),
    });
  }

  for (const item of items) {
    for (const impact of item.team_impacts || []) {
      if (!impact.organisation_id) continue;
      const existing = map.get(impact.organisation_id);
      if (existing) {
        existing.total_points += toNum(impact.points);
        existing.first_place_count += toNum(impact.first_place_count);
        existing.second_place_count += toNum(impact.second_place_count);
        existing.third_place_count += toNum(impact.third_place_count);
        existing.grade_a_count += toNum(impact.grade_a_count);
      } else {
        map.set(impact.organisation_id, {
          organisation_id: impact.organisation_id,
          organisation_name: impact.organisation_name || 'Unknown Team',
          total_points: toNum(impact.points),
          first_place_count: toNum(impact.first_place_count),
          second_place_count: toNum(impact.second_place_count),
          third_place_count: toNum(impact.third_place_count),
          grade_a_count: toNum(impact.grade_a_count),
          grace_marks_awarded: 0,
        });
      }
    }
  }

  return sortStandings(Array.from(map.values()));
}

export function computeSuspenseMetrics(
  sortedStandings: TeamStanding[],
  previousLeaderId: string | null,
): { gap12: number; gap23: number; suspenseScore: number; leadChanged: boolean } {
  const p1 = sortedStandings[0]?.total_points ?? 0;
  const p2 = sortedStandings[1]?.total_points ?? 0;
  const p3 = sortedStandings[2]?.total_points ?? 0;

  const gap12 = sortedStandings.length >= 2 ? Math.max(0, p1 - p2) : 0;
  const gap23 = sortedStandings.length >= 3 ? Math.max(0, p2 - p3) : 0;
  const leadChanged =
    previousLeaderId !== null &&
    sortedStandings.length > 0 &&
    sortedStandings[0].organisation_id !== previousLeaderId;

  // Weight gap12 twice as heavily as gap23 so a 1st-place tie beats a large 1st-vs-2nd lead.
  const suspenseScore = 2 * gap12 + gap23;
  return { gap12, gap23, suspenseScore, leadChanged };
}

function getTeamRank(sorted: TeamStanding[], teamId: string | null): number | null {
  if (!teamId) return sorted.length > 0 ? 1 : null;
  const idx = sorted.findIndex((t) => t.organisation_id === teamId);
  return idx >= 0 ? idx + 1 : sorted.length + 1;
}

function getTeamPoints(sorted: TeamStanding[], teamId: string): number {
  const found = sorted.find((t) => t.organisation_id === teamId);
  return found ? found.total_points : 0;
}

function getItemPointsForTeam(item: PendingAnnouncerItem, teamId: string): number {
  let total = 0;
  for (const impact of item.team_impacts || []) {
    if (impact.organisation_id === teamId) total += toNum(impact.points);
  }
  return total;
}

function getItemNetGainForTeam(item: PendingAnnouncerItem, teamId: string): number {
  const targetPts = getItemPointsForTeam(item, teamId);
  let maxOther = 0;
  for (const impact of item.team_impacts || []) {
    if (impact.organisation_id !== teamId) {
      const pts = toNum(impact.points);
      if (pts > maxOther) maxOther = pts;
    }
  }
  return targetPts - maxOther;
}

interface CandidateEval {
  targetRank: number;
  pointsShort: number;
  suspenseScore: number;
  leadChanged: boolean;
  sorted: TeamStanding[];
}

function evaluateSubset(
  baseline: TeamStanding[],
  items: PendingAnnouncerItem[],
  targetTeamId: string | null,
  baselineLeaderId: string | null,
): CandidateEval {
  const sorted = applyItemsToStandings(baseline, items);
  const metrics = computeSuspenseMetrics(sorted, baselineLeaderId);

  if (!targetTeamId) {
    return {
      targetRank: 1,
      pointsShort: 0,
      suspenseScore: metrics.suspenseScore,
      leadChanged: metrics.leadChanged,
      sorted,
    };
  }

  const targetRank = getTeamRank(sorted, targetTeamId) ?? sorted.length + 1;
  const leaderPts = sorted[0]?.total_points ?? 0;
  const targetPts = getTeamPoints(sorted, targetTeamId);
  const pointsShort = targetRank === 1 ? 0 : Math.max(0, leaderPts - targetPts);

  return {
    targetRank,
    pointsShort,
    suspenseScore: metrics.suspenseScore,
    leadChanged: metrics.leadChanged,
    sorted,
  };
}

/**
 * Returns < 0 if `a` is strictly better than `b`.
 */
function compareEvaluations(
  a: CandidateEval,
  b: CandidateEval,
  targetTeamId: string | null,
): number {
  if (targetTeamId) {
    const aReached = a.targetRank === 1 ? 0 : 1;
    const bReached = b.targetRank === 1 ? 0 : 1;
    if (aReached !== bReached) return aReached - bReached;

    if (aReached === 0) {
      // Both reach #1: prefer higher suspense (lower suspenseScore), then lead change.
      if (a.suspenseScore !== b.suspenseScore) return a.suspenseScore - b.suspenseScore;
      if (a.leadChanged !== b.leadChanged) return a.leadChanged ? -1 : 1;
      return 0;
    }

    // Neither reaches #1: prefer better achievable rank, then smaller points gap to #1, then tighter suspense.
    if (a.targetRank !== b.targetRank) return a.targetRank - b.targetRank;
    if (a.pointsShort !== b.pointsShort) return a.pointsShort - b.pointsShort;
    if (a.suspenseScore !== b.suspenseScore) return a.suspenseScore - b.suspenseScore;
    return 0;
  }

  // All Teams Auto Suspense: lower suspenseScore first, then lead change.
  if (a.suspenseScore !== b.suspenseScore) return a.suspenseScore - b.suspenseScore;
  if (a.leadChanged !== b.leadChanged) return a.leadChanged ? -1 : 1;
  return 0;
}

function buildSeedCandidates(
  baseline: TeamStanding[],
  pendingItems: PendingAnnouncerItem[],
  k: number,
  targetTeamId: string | null,
  baselineLeaderId: string | null,
): number[][] {
  const seeds: number[][] = [];
  const indexed = pendingItems.map((item, idx) => ({ item, idx }));

  if (targetTeamId) {
    const byNetGain = [...indexed]
      .sort((a, b) => getItemNetGainForTeam(b.item, targetTeamId) - getItemNetGainForTeam(a.item, targetTeamId))
      .slice(0, k)
      .map((x) => x.idx);
    seeds.push(byNetGain);

    const byTargetPoints = [...indexed]
      .sort((a, b) => getItemPointsForTeam(b.item, targetTeamId) - getItemPointsForTeam(a.item, targetTeamId))
      .slice(0, k)
      .map((x) => x.idx);
    seeds.push(byTargetPoints);

    // Also try pairing positive-impact items with tight-suspense items via beam search.
    const beamWidth = 28;
    let beam: Array<{ idxs: number[]; eval: CandidateEval }> = [{
      idxs: [],
      eval: evaluateSubset(baseline, [], targetTeamId, baselineLeaderId),
    }];

    for (let step = 0; step < k; step++) {
      const nextMap = new Map<string, { idxs: number[]; eval: CandidateEval }>();
      for (const state of beam) {
        const used = new Set(state.idxs);
        for (let i = 0; i < pendingItems.length; i++) {
          if (used.has(i)) continue;
          const nextIdxs = [...state.idxs, i].sort((x, y) => x - y);
          const key = nextIdxs.join(',');
          if (nextMap.has(key)) continue;
          const nextItems = nextIdxs.map((idx) => pendingItems[idx]);
          nextMap.set(key, {
            idxs: nextIdxs,
            eval: evaluateSubset(baseline, nextItems, targetTeamId, baselineLeaderId),
          });
        }
      }
      beam = Array.from(nextMap.values())
        .sort((a, b) => compareEvaluations(a.eval, b.eval, targetTeamId))
        .slice(0, beamWidth);
    }
    if (beam.length > 0) seeds.push(beam[0].idxs);
  } else {
    // Auto Suspense: beam search across k steps.
    const beamWidth = 24;
    let beam: Array<{ idxs: number[]; eval: CandidateEval }> = [{
      idxs: [],
      eval: evaluateSubset(baseline, [], null, baselineLeaderId),
    }];

    for (let step = 0; step < k; step++) {
      const nextMap = new Map<string, { idxs: number[]; eval: CandidateEval }>();
      for (const state of beam) {
        const used = new Set(state.idxs);
        for (let i = 0; i < pendingItems.length; i++) {
          if (used.has(i)) continue;
          const nextIdxs = [...state.idxs, i].sort((x, y) => x - y);
          const key = nextIdxs.join(',');
          if (nextMap.has(key)) continue;
          const nextItems = nextIdxs.map((idx) => pendingItems[idx]);
          nextMap.set(key, {
            idxs: nextIdxs,
            eval: evaluateSubset(baseline, nextItems, null, baselineLeaderId),
          });
        }
      }
      beam = Array.from(nextMap.values())
        .sort((a, b) => compareEvaluations(a.eval, b.eval, null))
        .slice(0, beamWidth);
    }
    if (beam.length > 0) seeds.push(beam[0].idxs);
    seeds.push(indexed.slice(0, k).map((x) => x.idx));
  }

  return seeds;
}

function refineSubsetBySwaps(
  baseline: TeamStanding[],
  pendingItems: PendingAnnouncerItem[],
  initialIndices: number[],
  targetTeamId: string | null,
  baselineLeaderId: string | null,
): number[] {
  let current = [...initialIndices];
  let bestEval = evaluateSubset(
    baseline,
    current.map((idx) => pendingItems[idx]),
    targetTeamId,
    baselineLeaderId,
  );

  const maxPasses = 40;
  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;
    const inSet = new Set(current);

    for (let pos = 0; pos < current.length; pos++) {
      for (let cand = 0; cand < pendingItems.length; cand++) {
        if (inSet.has(cand)) continue;
        const trial = [...current];
        trial[pos] = cand;
        const trialEval = evaluateSubset(
          baseline,
          trial.map((idx) => pendingItems[idx]),
          targetTeamId,
          baselineLeaderId,
        );
        if (compareEvaluations(trialEval, bestEval, targetTeamId) < 0) {
          current = trial;
          bestEval = trialEval;
          improved = true;
          break;
        }
      }
      if (improved) break;
    }

    if (!improved) break;
  }

  return current;
}

/**
 * Orders the chosen `k` items step-by-step to keep suspense tight throughout
 * and place the overtaking / highest-impact reveal at the end of the set.
 */
function orderChosenItemsForSuspense(
  baseline: TeamStanding[],
  chosenItems: PendingAnnouncerItem[],
  targetTeamId: string | null,
): PlannedSetItem[] {
  const remaining = [...chosenItems];
  const planned: PlannedSetItem[] = [];
  let running = sortStandings(baseline);

  while (remaining.length > 0) {
    const prevLeaderId = running[0]?.organisation_id ?? null;
    const isLast = remaining.length === 1;
    let bestIdx = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestNextStandings: TeamStanding[] = running;
    let bestMetrics = computeSuspenseMetrics(running, prevLeaderId);

    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i];
      const next = applyItemsToStandings(running, [candidate]);
      const metrics = computeSuspenseMetrics(next, prevLeaderId);

      // Keep suspense tight at each step, and if targetTeamId is active,
      // save the biggest overtaking reveal for the climax when multiple items remain.
      let score = metrics.suspenseScore;
      if (metrics.leadChanged) score -= 2;
      if (targetTeamId && !isLast) {
        const nextRank = getTeamRank(next, targetTeamId) ?? next.length + 1;
        if (nextRank === 1) {
          // Slightly defer hitting #1 until the later steps if another valid item keeps suspense tight.
          score += 5;
        }
      }

      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
        bestNextStandings = next;
        bestMetrics = metrics;
      }
    }

    const [picked] = remaining.splice(bestIdx, 1);
    const targetDelta = targetTeamId ? getItemPointsForTeam(picked, targetTeamId) : 0;

    planned.push({
      item: picked,
      stepNumber: planned.length + 1,
      targetTeamDelta: targetDelta,
      projectedTop3: bestNextStandings.slice(0, 3),
      projectedLeaderId: bestNextStandings[0]?.organisation_id ?? null,
      projectedLeaderName: bestNextStandings[0]?.organisation_name ?? 'None',
      stepGap12: bestMetrics.gap12,
      stepSuspenseScore: bestMetrics.suspenseScore,
      leadChangedAtStep: bestMetrics.leadChanged,
      targetRankAfterStep: targetTeamId ? getTeamRank(bestNextStandings, targetTeamId) : null,
    });

    running = bestNextStandings;
  }

  return planned;
}

export function planAnnouncerSet(
  overallStandings: TeamStanding[],
  pendingItems: PendingAnnouncerItem[],
  options: {
    selectedTeamId: string | null;
    selectedTeamName?: string | null;
    setSize?: number;
  },
): SmartSetPlan {
  const requestedSetSize = Math.max(1, Math.min(20, Math.floor(options.setSize ?? 5)));
  const targetTeamId = options.selectedTeamId || null;

  // Ensure baseline includes target team even if it currently has 0 public points.
  const baselineSeed = [...overallStandings];
  if (targetTeamId && !baselineSeed.some((t) => t.organisation_id === targetTeamId)) {
    baselineSeed.push({
      organisation_id: targetTeamId,
      organisation_name: options.selectedTeamName || 'Selected Team',
      total_points: 0,
      first_place_count: 0,
      second_place_count: 0,
      third_place_count: 0,
      grade_a_count: 0,
      grace_marks_awarded: 0,
    });
  }

  const currentSorted = sortStandings(baselineSeed);
  const currentLeaderId = currentSorted[0]?.organisation_id ?? null;
  const currentRank = targetTeamId ? getTeamRank(currentSorted, targetTeamId) : null;
  const targetTeamName = targetTeamId
    ? options.selectedTeamName ||
      currentSorted.find((t) => t.organisation_id === targetTeamId)?.organisation_name ||
      'Selected Team'
    : null;

  const k = Math.min(requestedSetSize, pendingItems.length);
  if (k === 0) {
    const emptyMetrics = computeSuspenseMetrics(currentSorted, currentLeaderId);
    return {
      targetTeamId,
      targetTeamName,
      requestedSetSize,
      effectiveSetSize: 0,
      reachable: targetTeamId ? currentRank === 1 : true,
      bestPossibleRank: currentRank,
      currentRank,
      pointsShortOfFirst:
        targetTeamId && currentSorted.length > 0
          ? Math.max(0, currentSorted[0].total_points - getTeamPoints(currentSorted, targetTeamId))
          : 0,
      targetProjectedPoints: targetTeamId ? getTeamPoints(currentSorted, targetTeamId) : 0,
      leaderProjectedPoints: currentSorted[0]?.total_points ?? 0,
      warningMessageMl: null,
      items: [],
      remainingItems: [],
      currentTop3: currentSorted.slice(0, 3),
      projectedTop3: currentSorted.slice(0, 3),
      projectedStandings: currentSorted,
      suspenseScore: emptyMetrics.suspenseScore,
      gap12: emptyMetrics.gap12,
      gap23: emptyMetrics.gap23,
      leadChanged: false,
      targetPointsByTeamId: {},
    };
  }

  const seeds = buildSeedCandidates(currentSorted, pendingItems, k, targetTeamId, currentLeaderId);
  let bestIndices = seeds[0];
  let bestEval = evaluateSubset(
    currentSorted,
    bestIndices.map((idx) => pendingItems[idx]),
    targetTeamId,
    currentLeaderId,
  );

  for (const seed of seeds) {
    const refined = refineSubsetBySwaps(currentSorted, pendingItems, seed, targetTeamId, currentLeaderId);
    const refinedEval = evaluateSubset(
      currentSorted,
      refined.map((idx) => pendingItems[idx]),
      targetTeamId,
      currentLeaderId,
    );
    if (compareEvaluations(refinedEval, bestEval, targetTeamId) < 0) {
      bestIndices = refined;
      bestEval = refinedEval;
    }
  }

  const chosenSet = new Set(bestIndices);
  const chosenItems = bestIndices.map((idx) => pendingItems[idx]);
  const remainingItems = pendingItems.filter((_, idx) => !chosenSet.has(idx));

  const orderedItems = orderChosenItemsForSuspense(currentSorted, chosenItems, targetTeamId);
  const finalStandings = bestEval.sorted;
  const finalMetrics = computeSuspenseMetrics(finalStandings, currentLeaderId);

  const bestPossibleRank = targetTeamId ? bestEval.targetRank : 1;
  const reachable = targetTeamId ? bestPossibleRank === 1 : true;
  const targetProjectedPoints = targetTeamId ? getTeamPoints(finalStandings, targetTeamId) : 0;
  const leaderProjectedPoints = finalStandings[0]?.total_points ?? 0;
  const pointsShortOfFirst = reachable ? 0 : Math.max(0, leaderProjectedPoints - targetProjectedPoints);

  let warningMessageMl: string | null = null;
  if (targetTeamId && !reachable && bestPossibleRank !== null) {
    warningMessageMl =
      `ഈ ${k} മത്സരങ്ങൾ കൊണ്ട് ${targetTeamName}-നെ 1-ാം സ്ഥാനത്ത് എത്തിക്കാൻ കഴിയില്ല. ` +
      `${k} മത്സരങ്ങൾ പൂർത്തിയാകുമ്പോൾ പരമാവധി #${bestPossibleRank} സ്ഥാനം വരെ മാത്രമേ എത്തിക്കാൻ സാധിക്കൂ` +
      (pointsShortOfFirst > 0 ? ` (1-ാം സ്ഥാനവുമായി ${pointsShortOfFirst} പോയിന്റ് വ്യത്യാസം).` : ' (ടൈ ബ്രേക്ക് പ്രകാരം).');
  }

  const targetPointsByTeamId: Record<string, number> = {};
  for (const item of chosenItems) {
    for (const impact of item.team_impacts || []) {
      if (!impact.organisation_id) continue;
      targetPointsByTeamId[impact.organisation_id] =
        (targetPointsByTeamId[impact.organisation_id] ?? 0) + toNum(impact.points);
    }
  }

  return {
    targetTeamId,
    targetTeamName,
    requestedSetSize,
    effectiveSetSize: k,
    reachable,
    bestPossibleRank,
    currentRank,
    pointsShortOfFirst,
    targetProjectedPoints,
    leaderProjectedPoints,
    warningMessageMl,
    items: orderedItems,
    remainingItems,
    currentTop3: currentSorted.slice(0, 3),
    projectedTop3: finalStandings.slice(0, 3),
    projectedStandings: finalStandings,
    suspenseScore: finalMetrics.suspenseScore,
    gap12: finalMetrics.gap12,
    gap23: finalMetrics.gap23,
    leadChanged: finalMetrics.leadChanged,
    targetPointsByTeamId,
  };
}

/**
 * Patches the local snapshot in memory after announcing 1 or more items
 * without re-fetching anything from Supabase.
 */
export function applyAnnouncedItemsLocally(
  snapshot: SmartAnnouncerSnapshot,
  announcedItemIds: string[],
): SmartAnnouncerSnapshot {
  const idSet = new Set(announcedItemIds);
  const announcedItems = snapshot.pending_items.filter((item) => idSet.has(item.item_id));
  const nextStandings = applyItemsToStandings(snapshot.overall_standings, announcedItems);
  const nextPending = snapshot.pending_items.filter((item) => !idSet.has(item.item_id));
  const nextActiveSet = snapshot.queue_state.active_set_item_ids.filter((id) => !idSet.has(id));

  return {
    ...snapshot,
    overall_standings: nextStandings,
    pending_items: nextPending,
    queue_state: {
      ...snapshot.queue_state,
      active_set_item_ids: nextActiveSet,
    },
  };
}

/**
 * Patches the local snapshot in memory when clearing or dismissing items
 * without modifying overall_standings or public.results.
 */
export function applyDismissedItemsLocally(
  snapshot: SmartAnnouncerSnapshot,
  dismissedItemIds: string[],
  clearAll: boolean,
): SmartAnnouncerSnapshot {
  if (clearAll) {
    return {
      ...snapshot,
      pending_items: [],
      queue_state: {
        ...snapshot.queue_state,
        queue_cleared_at: new Date().toISOString(),
        dismissed_item_ids: Array.from(
          new Set([...snapshot.queue_state.dismissed_item_ids, ...dismissedItemIds]),
        ),
        active_set_item_ids: [],
      },
    };
  }

  const dismissSet = new Set(dismissedItemIds);
  return {
    ...snapshot,
    pending_items: snapshot.pending_items.filter((item) => !dismissSet.has(item.item_id)),
    queue_state: {
      ...snapshot.queue_state,
      dismissed_item_ids: Array.from(
        new Set([...snapshot.queue_state.dismissed_item_ids, ...dismissedItemIds]),
      ),
      active_set_item_ids: snapshot.queue_state.active_set_item_ids.filter(
        (id) => !dismissSet.has(id),
      ),
    },
  };
}
