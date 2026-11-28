const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  sortStandings,
  applyItemsToStandings,
  computeSuspenseMetrics,
  planAnnouncerSet,
  applyAnnouncedItemsLocally,
  applyDismissedItemsLocally,
} = require('../src/services/smartAnnouncerEngine.ts');

function makeTeam(id, name, total_points, first = 0, second = 0, third = 0, gradeA = 0) {
  return {
    organisation_id: id,
    organisation_name: name,
    total_points,
    first_place_count: first,
    second_place_count: second,
    third_place_count: third,
    grade_a_count: gradeA,
  };
}

function makeItem(itemId, name, impacts) {
  return {
    item_id: itemId,
    item_name: name,
    item_name_ml: name,
    item_code: itemId.toUpperCase(),
    category_codes: ['LP'],
    is_group: false,
    latest_published_at: '2026-11-28T10:00:00Z',
    team_impacts: impacts.map(([orgId, orgName, points, first = 0, second = 0, third = 0, gradeA = 0]) => ({
      organisation_id: orgId,
      organisation_name: orgName,
      points,
      first_place_count: first,
      second_place_count: second,
      third_place_count: third,
      grade_a_count: gradeA,
    })),
    entries: [],
  };
}

test('sortStandings matches Main Public Leaderboard tie-break order', () => {
  const sorted = sortStandings([
    makeTeam('t3', 'Team C', 100, 2, 1, 0, 1),
    makeTeam('t2', 'Team B', 100, 2, 2, 0, 0),
    makeTeam('t1', 'Team A', 100, 3, 0, 0, 0),
    makeTeam('t4', 'Team D', 100, 2, 1, 0, 3),
  ]);
  assert.deepEqual(
    sorted.map((t) => t.organisation_id),
    ['t1', 't2', 't4', 't3'],
  );
});

test('computeSuspenseMetrics scores 1st-place tie strictly higher suspense than runaway gap12', () => {
  const tight = computeSuspenseMetrics(
    [makeTeam('a', 'A', 100), makeTeam('b', 'B', 100), makeTeam('c', 'C', 80)],
    'b',
  );
  const runaway = computeSuspenseMetrics(
    [makeTeam('a', 'A', 100), makeTeam('b', 'B', 81), makeTeam('c', 'C', 80)],
    'a',
  );
  // Old formula (R1-R2)+(R2-R3) gave 20 for both; new 2*gap12 + gap23 strictly prefers the tie.
  assert.ok(tight.suspenseScore < runaway.suspenseScore);
  assert.equal(tight.gap12, 0);
  assert.equal(tight.leadChanged, true);
});

test('planAnnouncerSet picks 5-item set that puts target team at #1 with tightest suspense', () => {
  const baseline = [
    makeTeam('a', 'Alpha', 100),
    makeTeam('b', 'Beta', 90),
    makeTeam('c', 'Gamma', 85),
  ];

  // 7 pending items; Beta can overtake Alpha in 5 items cleanly without runaway lead.
  const pending = [
    makeItem('i1', 'Item 1', [['b', 'Beta', 6, 1], ['a', 'Alpha', 2]]),
    makeItem('i2', 'Item 2', [['b', 'Beta', 5, 1], ['c', 'Gamma', 4]]),
    makeItem('i3', 'Item 3', [['b', 'Beta', 4, 1], ['a', 'Alpha', 1]]),
    makeItem('i4', 'Item 4', [['b', 'Beta', 3], ['a', 'Alpha', 1]]),
    makeItem('i5', 'Item 5', [['b', 'Beta', 3], ['c', 'Gamma', 5, 1]]),
    makeItem('i6', 'Item 6', [['b', 'Beta', 20, 1]]), // huge runaway lead for Beta
    makeItem('i7', 'Item 7', [['a', 'Alpha', 10, 1]]), // hurts Beta
  ];

  const plan = planAnnouncerSet(baseline, pending, {
    selectedTeamId: 'b',
    selectedTeamName: 'Beta',
    setSize: 5,
  });

  assert.equal(plan.effectiveSetSize, 5);
  assert.equal(plan.reachable, true);
  assert.equal(plan.bestPossibleRank, 1);
  assert.equal(plan.warningMessageMl, null);
  assert.equal(plan.projectedTop3[0].organisation_id, 'b');
  // Should avoid the huge runaway item i6 if tighter suspense #1 exists, or stay minimal gap.
  assert.ok(plan.gap12 <= 10);
});

test('planAnnouncerSet emits orange Malayalam warning when #1 is unreachable in 5 items', () => {
  const baseline = [
    makeTeam('a', 'Alpha', 200),
    makeTeam('b', 'Beta', 150),
    makeTeam('c', 'Gamma', 80),
  ];

  // Even the best 5 items only give Gamma +50 (total 130), still behind Alpha (200) and Beta (150).
  const pending = [
    makeItem('i1', 'Item 1', [['c', 'Gamma', 12, 1]]),
    makeItem('i2', 'Item 2', [['c', 'Gamma', 11, 1]]),
    makeItem('i3', 'Item 3', [['c', 'Gamma', 10, 1]]),
    makeItem('i4', 'Item 4', [['c', 'Gamma', 9]]),
    makeItem('i5', 'Item 5', [['c', 'Gamma', 8]]),
    makeItem('i6', 'Item 6', [['c', 'Gamma', 2]]),
  ];

  const plan = planAnnouncerSet(baseline, pending, {
    selectedTeamId: 'c',
    selectedTeamName: 'Gamma',
    setSize: 5,
  });

  assert.equal(plan.effectiveSetSize, 5);
  assert.equal(plan.reachable, false);
  assert.equal(plan.bestPossibleRank, 3);
  assert.equal(plan.pointsShortOfFirst, 70);
  assert.ok(plan.warningMessageMl);
  assert.match(plan.warningMessageMl, /Gamma/);
  assert.match(plan.warningMessageMl, /#3/);
  assert.match(plan.warningMessageMl, /70/);
});

test('local snapshot updates patch overall standings and pending queue with 0 DB calls', () => {
  const snapshot = {
    festival: { id: 'f1', custom_name: 'Fest', level: 'district' },
    overall_standings: [makeTeam('a', 'Alpha', 50, 1), makeTeam('b', 'Beta', 45)],
    pending_items: [
      makeItem('i1', 'Item 1', [['b', 'Beta', 10, 1]]),
      makeItem('i2', 'Item 2', [['a', 'Alpha', 5]]),
    ],
    teams: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }],
    leaderboard_settings: { is_public_visible: true, ranking_mode: 'ALL', item_limit: null },
    queue_state: { queue_cleared_at: null, dismissed_item_ids: [], active_set_item_ids: ['i1'] },
  };

  const afterAnnounce = applyAnnouncedItemsLocally(snapshot, ['i1']);
  assert.equal(afterAnnounce.pending_items.length, 1);
  assert.equal(afterAnnounce.pending_items[0].item_id, 'i2');
  assert.equal(afterAnnounce.overall_standings[0].organisation_id, 'b');
  assert.equal(afterAnnounce.overall_standings[0].total_points, 55);
  assert.equal(afterAnnounce.queue_state.active_set_item_ids.length, 0);

  const afterClean = applyDismissedItemsLocally(afterAnnounce, ['i2'], true);
  assert.equal(afterClean.pending_items.length, 0);
  // Overall standings remain untouched by queue cleanup
  assert.equal(afterClean.overall_standings[0].total_points, 55);
  assert.ok(afterClean.queue_state.queue_cleared_at);
});
