-- Production-ready isolated Smart Announcer schema & RPCs.
-- Zero modifications to core results triggers, scoring RPCs, or public leaderboard RPCs.

BEGIN;

-- 1. Ensure announcer_tokens exists under official migrations and tighten RLS.
CREATE TABLE IF NOT EXISTS public.announcer_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  festival_id uuid NOT NULL REFERENCES public.festival_calendar(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  CONSTRAINT announcer_tokens_pkey PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS idx_announcer_tokens_festival_active
  ON public.announcer_tokens(festival_id, is_active);

ALTER TABLE public.announcer_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active announcer tokens" ON public.announcer_tokens;
DROP POLICY IF EXISTS "Tenant admins can manage announcer tokens" ON public.announcer_tokens;

CREATE POLICY "Tenant admins can manage announcer tokens"
  ON public.announcer_tokens
  FOR ALL
  TO authenticated
  USING (
    public.is_superadmin()
    OR tenant_id = public.get_my_tenant_id()
  )
  WITH CHECK (
    public.is_superadmin()
    OR tenant_id = public.get_my_tenant_id()
  );

REVOKE ALL ON public.announcer_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.announcer_tokens TO authenticated;

-- 2. Isolated Smart Announcer queue state (never mutates public.results when clearing/dismissing).
CREATE TABLE IF NOT EXISTS public.announcer_queue_state (
  festival_id uuid PRIMARY KEY REFERENCES public.festival_calendar(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  queue_cleared_at timestamptz,
  dismissed_item_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  active_set_item_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id)
);

CREATE INDEX IF NOT EXISTS idx_announcer_queue_state_tenant
  ON public.announcer_queue_state(tenant_id);

ALTER TABLE public.announcer_queue_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant admins can view announcer queue state" ON public.announcer_queue_state;
CREATE POLICY "Tenant admins can view announcer queue state"
  ON public.announcer_queue_state
  FOR SELECT
  TO authenticated
  USING (
    public.is_superadmin()
    OR tenant_id = public.get_my_tenant_id()
  );

REVOKE ALL ON public.announcer_queue_state FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.announcer_queue_state TO authenticated;

-- 3. Internal admin authorization helper for Smart Announcer RPCs.
CREATE OR REPLACE FUNCTION public._assert_smart_announcer_admin(
  p_tenant_id uuid,
  p_festival_id uuid
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_authorized boolean := false;
BEGIN
  IF p_tenant_id IS NULL OR p_festival_id IS NULL THEN
    RAISE EXCEPTION 'Tenant and festival identifiers are required.' USING ERRCODE = '22023';
  END IF;

  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND (
        p.is_superadmin IS TRUE
        OR (
          p.role IN ('admin', 'tenant_admin', 'festival_admin')
          AND p.tenant_id = p_tenant_id
          AND (public.get_my_tenant_id() IS NULL OR public.get_my_tenant_id() = p_tenant_id)
        )
      )
  ) INTO v_authorized;

  IF NOT v_authorized THEN
    RAISE EXCEPTION 'Administrator access to this tenant is required.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.festival_calendar fc
    WHERE fc.id = p_festival_id
      AND fc.tenant_id = p_tenant_id
  ) THEN
    RAISE EXCEPTION 'Festival does not belong to the specified tenant.' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._assert_smart_announcer_admin(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 4. Internal single-snapshot builder shared by Admin & Portal RPCs.
--    Uses get_public_leaderboard for exact Main Leaderboard parity and returns ONLY
--    overall standings + non-cleared pending items (never already-published result rows).
CREATE OR REPLACE FUNCTION public._build_smart_announcer_payload(
  p_tenant_id uuid,
  p_festival_id uuid,
  p_caller_is_authenticated_admin boolean
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_festival jsonb;
  v_settings jsonb;
  v_is_public_visible boolean := false;
  v_ranking_mode text := 'ALL';
  v_item_limit integer := NULL;
  v_enable_grace_marks boolean := false;
  v_cleared_at timestamptz := NULL;
  v_dismissed_ids uuid[] := '{}'::uuid[];
  v_active_set_ids uuid[] := '{}'::uuid[];
  v_root_org_id uuid := NULL;
  v_standings jsonb := '[]'::jsonb;
  v_pending_items jsonb := '[]'::jsonb;
  v_teams jsonb := '[]'::jsonb;
BEGIN
  SELECT jsonb_build_object(
    'id', fc.id,
    'custom_name', fc.custom_name,
    'level', fc.level
  )
  INTO v_festival
  FROM public.festival_calendar fc
  WHERE fc.id = p_festival_id AND fc.tenant_id = p_tenant_id;

  SELECT t.organisation_id INTO v_root_org_id
  FROM public.tenants t
  WHERE t.id = p_tenant_id;

  SELECT
    COALESCE(fls.is_public_visible, false),
    COALESCE(fls.ranking_mode, 'ALL'),
    fls.item_limit
  INTO v_is_public_visible, v_ranking_mode, v_item_limit
  FROM public.festival_leaderboard_settings fls
  WHERE fls.festival_id = p_festival_id
  LIMIT 1;

  v_settings := jsonb_build_object(
    'is_public_visible', COALESCE(v_is_public_visible, false),
    'ranking_mode', COALESCE(v_ranking_mode, 'ALL'),
    'item_limit', v_item_limit
  );

  SELECT
    aqs.queue_cleared_at,
    COALESCE(aqs.dismissed_item_ids, '{}'::uuid[]),
    COALESCE(aqs.active_set_item_ids, '{}'::uuid[])
  INTO v_cleared_at, v_dismissed_ids, v_active_set_ids
  FROM public.announcer_queue_state aqs
  WHERE aqs.festival_id = p_festival_id;

  v_dismissed_ids := COALESCE(v_dismissed_ids, '{}'::uuid[]);
  v_active_set_ids := COALESCE(v_active_set_ids, '{}'::uuid[]);

  -- 4a. Overall Team Standings (exact Main Leaderboard parity).
  IF p_caller_is_authenticated_admin OR COALESCE(v_is_public_visible, false) IS TRUE THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'organisation_id', lb.organisation_id,
          'organisation_name', lb.organisation_name,
          'total_points', COALESCE(lb.total_points, 0),
          'first_place_count', COALESCE(lb.first_place_count, 0),
          'second_place_count', COALESCE(lb.second_place_count, 0),
          'third_place_count', COALESCE(lb.third_place_count, 0),
          'grade_a_count', COALESCE(lb.grade_a_count, 0),
          'grace_marks_awarded', COALESCE(lb.grace_marks_awarded, 0)
        )
        ORDER BY
          COALESCE(lb.total_points, 0) DESC,
          COALESCE(lb.first_place_count, 0) DESC,
          COALESCE(lb.second_place_count, 0) DESC,
          COALESCE(lb.third_place_count, 0) DESC,
          COALESCE(lb.grade_a_count, 0) DESC,
          lb.organisation_name ASC
      ),
      '[]'::jsonb
    )
    INTO v_standings
    FROM public.get_public_leaderboard(p_tenant_id, p_festival_id) lb;
  ELSE
    -- Token-authorized portal fallback when global is_public_visible is false:
    -- mirrors get_public_leaderboard aggregation (public_visible = true + grace_marks + item_limit).
    SELECT COALESCE(pc.enable_grace_marks, false)
    INTO v_enable_grace_marks
    FROM public.points_config pc
    WHERE pc.festival_id = p_festival_id
    ORDER BY pc.config_version DESC
    LIMIT 1;

    WITH limited_items AS (
      SELECT r.item_id
      FROM public.results r
      WHERE r.festival_id = p_festival_id
        AND r.published IS TRUE
        AND COALESCE(r.result_status, 'published') = 'published'
        AND COALESCE(r.public_visible, false) IS TRUE
      GROUP BY r.item_id
      ORDER BY MIN(r.published_at) ASC, r.item_id ASC
      LIMIT (
        CASE
          WHEN COALESCE(v_ranking_mode, 'ALL') = 'LIMITED' AND v_item_limit IS NOT NULL AND v_item_limit > 0
            THEN v_item_limit
          ELSE 999999
        END
      )
    ),
    deduped_results AS (
      SELECT DISTINCT ON (COALESCE(res.registration_id, res.id), res.item_id)
        res.id AS result_id,
        res.points_awarded,
        res.rank,
        res.grade,
        res.registration_id
      FROM public.results res
      LEFT JOIN public.registrations reg ON reg.id = res.registration_id
      WHERE res.festival_id = p_festival_id
        AND res.published IS TRUE
        AND COALESCE(res.result_status, 'published') = 'published'
        AND COALESCE(res.public_visible, false) IS TRUE
        AND reg.status IS DISTINCT FROM 'rejected'
        AND res.item_id IN (SELECT li.item_id FROM limited_items li)
      ORDER BY COALESCE(res.registration_id, res.id), res.item_id,
               res.published_at DESC NULLS LAST, res.id DESC
    ),
    result_totals AS (
      SELECT
        org.id AS organisation_id,
        COALESCE(org.name, 'Unassigned') AS organisation_name,
        COALESCE(SUM(COALESCE(dr.points_awarded, 0)), 0)::bigint AS result_points,
        COUNT(*) FILTER (WHERE dr.rank = 1)::bigint AS first_place_count,
        COUNT(*) FILTER (WHERE dr.rank = 2)::bigint AS second_place_count,
        COUNT(*) FILTER (WHERE dr.rank = 3)::bigint AS third_place_count,
        COUNT(*) FILTER (WHERE dr.grade = 'A')::bigint AS grade_a_count
      FROM deduped_results dr
      LEFT JOIN public.registrations reg ON reg.id = dr.registration_id
      LEFT JOIN public.participants participant ON participant.id = reg.participant_id
      LEFT JOIN public.organisations org ON org.id = COALESCE(reg.organisation_id, participant.organisation_id)
      WHERE org.id IS NOT NULL
      GROUP BY org.id, org.name
    ),
    grace_totals AS (
      SELECT
        go.id AS organisation_id,
        COALESCE(go.name, 'Unassigned') AS organisation_name,
        COALESCE(SUM(gm.points), 0)::bigint AS grace_points
      FROM public.grace_marks gm
      JOIN public.organisations go ON go.id = gm.org_id
      WHERE v_enable_grace_marks
        AND gm.festival_id = p_festival_id
        AND gm.tenant_id = p_tenant_id
        AND gm.submission_id IS NOT NULL
      GROUP BY go.id, go.name
    ),
    merged AS (
      SELECT
        COALESCE(rt.organisation_id, gt.organisation_id) AS organisation_id,
        COALESCE(rt.organisation_name, gt.organisation_name) AS organisation_name,
        (COALESCE(rt.result_points, 0) + COALESCE(gt.grace_points, 0))::bigint AS total_points,
        COALESCE(rt.first_place_count, 0)::bigint AS first_place_count,
        COALESCE(rt.second_place_count, 0)::bigint AS second_place_count,
        COALESCE(rt.third_place_count, 0)::bigint AS third_place_count,
        COALESCE(rt.grade_a_count, 0)::bigint AS grade_a_count,
        COALESCE(gt.grace_points, 0)::bigint AS grace_marks_awarded
      FROM result_totals rt
      FULL OUTER JOIN grace_totals gt ON gt.organisation_id = rt.organisation_id
    )
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'organisation_id', m.organisation_id,
          'organisation_name', m.organisation_name,
          'total_points', m.total_points,
          'first_place_count', m.first_place_count,
          'second_place_count', m.second_place_count,
          'third_place_count', m.third_place_count,
          'grade_a_count', m.grade_a_count,
          'grace_marks_awarded', m.grace_marks_awarded
        )
        ORDER BY
          m.total_points DESC,
          m.first_place_count DESC,
          m.second_place_count DESC,
          m.third_place_count DESC,
          m.grade_a_count DESC,
          m.organisation_name ASC
      ),
      '[]'::jsonb
    )
    INTO v_standings
    FROM merged m;
  END IF;

  -- 4b. Pending (unpublished to public) items ONLY, excluding cleared & dismissed items.
  WITH deduped_pending AS (
    SELECT DISTINCT ON (COALESCE(res.registration_id, res.id), res.item_id)
      res.id AS result_id,
      res.item_id,
      res.registration_id,
      res.rank,
      res.grade,
      COALESCE(res.points_awarded, 0) AS points_awarded,
      res.total_score,
      res.published_at,
      itm.item_name_en,
      itm.item_name_ml,
      itm.item_code,
      COALESCE(itm.category_codes, ARRAY[]::text[]) AS category_codes,
      COALESCE(itm.participation_type = 'group', false) AS is_group,
      reg.code_letter,
      COALESCE(
        NULLIF(participant.name, ''),
        NULLIF(leader.name, ''),
        org.name,
        'Unknown'
      ) AS participant_name,
      COALESCE(participant.chest_number, '') AS chest_number,
      org.id AS organisation_id,
      COALESCE(org.name, 'Unassigned') AS organisation_name
    FROM public.results res
    JOIN public.items itm ON itm.id = res.item_id
    LEFT JOIN public.registrations reg ON reg.id = res.registration_id
    LEFT JOIN public.participants participant ON participant.id = reg.participant_id
    LEFT JOIN public.participants leader ON leader.id = reg.group_leader_participant_id
    LEFT JOIN public.organisations org
      ON org.id = COALESCE(reg.organisation_id, participant.organisation_id)
    WHERE res.festival_id = p_festival_id
      AND res.published IS TRUE
      AND COALESCE(res.result_status, 'draft') = 'published'
      AND COALESCE(res.public_visible, false) IS FALSE
      AND reg.status IS DISTINCT FROM 'rejected'
      AND NOT (res.item_id = ANY(v_dismissed_ids))
    ORDER BY
      COALESCE(res.registration_id, res.id),
      res.item_id,
      res.published_at DESC NULLS LAST,
      res.id DESC
  ),
  item_meta AS (
    SELECT
      dp.item_id,
      COALESCE(MAX(NULLIF(dp.item_name_en, '')), MAX(dp.item_name_ml), MAX(dp.item_code), 'Competition') AS item_name,
      COALESCE(MAX(NULLIF(dp.item_name_ml, '')), MAX(dp.item_name_en), MAX(dp.item_code), '') AS item_name_ml,
      COALESCE(MAX(dp.item_code), '') AS item_code,
      (ARRAY_AGG(dp.category_codes))[1] AS category_codes,
      BOOL_OR(dp.is_group) AS is_group,
      MAX(dp.published_at) AS latest_published_at
    FROM deduped_pending dp
    GROUP BY dp.item_id
    HAVING v_cleared_at IS NULL OR MAX(dp.published_at) > v_cleared_at
  ),
  item_team_impacts AS (
    SELECT
      dp.item_id,
      jsonb_agg(
        jsonb_build_object(
          'organisation_id', ti.organisation_id,
          'organisation_name', ti.organisation_name,
          'points', ti.points,
          'first_place_count', ti.first_place_count,
          'second_place_count', ti.second_place_count,
          'third_place_count', ti.third_place_count,
          'grade_a_count', ti.grade_a_count
        )
        ORDER BY ti.points DESC, ti.organisation_name ASC
      ) AS team_impacts
    FROM (
      SELECT
        dp2.item_id,
        dp2.organisation_id,
        MAX(dp2.organisation_name) AS organisation_name,
        SUM(dp2.points_awarded)::numeric AS points,
        COUNT(*) FILTER (WHERE dp2.rank = 1)::integer AS first_place_count,
        COUNT(*) FILTER (WHERE dp2.rank = 2)::integer AS second_place_count,
        COUNT(*) FILTER (WHERE dp2.rank = 3)::integer AS third_place_count,
        COUNT(*) FILTER (WHERE dp2.grade = 'A')::integer AS grade_a_count
      FROM deduped_pending dp2
      WHERE dp2.organisation_id IS NOT NULL
      GROUP BY dp2.item_id, dp2.organisation_id
    ) ti
    JOIN item_meta dp ON dp.item_id = ti.item_id
    GROUP BY dp.item_id
  ),
  item_entries AS (
    SELECT
      dp.item_id,
      jsonb_agg(
        jsonb_build_object(
          'result_id', dp.result_id,
          'rank', dp.rank,
          'grade', dp.grade,
          'points_awarded', dp.points_awarded,
          'total_score', dp.total_score,
          'code_letter', dp.code_letter,
          'participant_name', dp.participant_name,
          'chest_number', dp.chest_number,
          'organisation_id', dp.organisation_id,
          'organisation_name', dp.organisation_name
        )
        ORDER BY dp.rank ASC NULLS LAST, dp.total_score DESC NULLS LAST, dp.participant_name ASC
      ) AS entries
    FROM deduped_pending dp
    JOIN item_meta im ON im.item_id = dp.item_id
    GROUP BY dp.item_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'item_id', im.item_id,
        'item_name', im.item_name,
        'item_name_ml', im.item_name_ml,
        'item_code', im.item_code,
        'category_codes', to_jsonb(COALESCE(im.category_codes, ARRAY[]::text[])),
        'is_group', im.is_group,
        'latest_published_at', im.latest_published_at,
        'team_impacts', COALESCE(iti.team_impacts, '[]'::jsonb),
        'entries', COALESCE(ie.entries, '[]'::jsonb)
      )
      ORDER BY im.latest_published_at DESC NULLS LAST, im.item_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_pending_items
  FROM item_meta im
  LEFT JOIN item_team_impacts iti ON iti.item_id = im.item_id
  LEFT JOIN item_entries ie ON ie.item_id = im.item_id;

  -- 4c. Active competing teams (non-archived hierarchy teams + any team with standings/pending points).
  WITH RECURSIVE org_tree AS (
    SELECT o.id, o.name, o.org_type, o.parent_id, o.archived_at
    FROM public.organisations o
    WHERE o.tenant_id = p_tenant_id OR o.id = v_root_org_id
    UNION
    SELECT child.id, child.name, child.org_type, child.parent_id, child.archived_at
    FROM public.organisations child
    JOIN org_tree parent ON child.parent_id = parent.id
  ),
  active_teams AS (
    SELECT DISTINCT ot.id, ot.name
    FROM org_tree ot
    WHERE ot.archived_at IS NULL
      AND ot.id <> COALESCE(v_root_org_id, '00000000-0000-0000-0000-000000000000'::uuid)
      AND NOT EXISTS (
        SELECT 1 FROM org_tree ch
        WHERE ch.parent_id = ot.id AND ch.archived_at IS NULL
      )
    UNION
    SELECT
      (s->>'organisation_id')::uuid AS id,
      s->>'organisation_name' AS name
    FROM jsonb_array_elements(v_standings) s
    WHERE NULLIF(s->>'organisation_id', '') IS NOT NULL
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('id', at.id, 'name', at.name)
      ORDER BY at.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_teams
  FROM active_teams at;

  RETURN jsonb_build_object(
    'festival', v_festival,
    'overall_standings', v_standings,
    'pending_items', v_pending_items,
    'teams', v_teams,
    'leaderboard_settings', v_settings,
    'queue_state', jsonb_build_object(
      'queue_cleared_at', v_cleared_at,
      'dismissed_item_ids', to_jsonb(v_dismissed_ids),
      'active_set_item_ids', to_jsonb(v_active_set_ids)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public._build_smart_announcer_payload(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- 5. Admin Single-Snapshot RPC (1 call on page load).
CREATE OR REPLACE FUNCTION public.get_smart_announcer_snapshot(
  p_tenant_id uuid,
  p_festival_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._assert_smart_announcer_admin(p_tenant_id, p_festival_id);
  RETURN public._build_smart_announcer_payload(p_tenant_id, p_festival_id, true);
END;
$$;

REVOKE ALL ON FUNCTION public.get_smart_announcer_snapshot(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_smart_announcer_snapshot(uuid, uuid) TO authenticated;

-- 6. Admin Atomic Batch/Single Visibility RPC (never modifies scores/grades/ranks).
CREATE OR REPLACE FUNCTION public.set_announcer_items_public_visibility(
  p_tenant_id uuid,
  p_festival_id uuid,
  p_item_ids uuid[],
  p_is_public boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := now();
  v_updated_count integer := 0;
BEGIN
  PERFORM public._assert_smart_announcer_admin(p_tenant_id, p_festival_id);

  IF p_item_ids IS NULL OR COALESCE(array_length(p_item_ids, 1), 0) = 0 THEN
    RETURN jsonb_build_object('updated_count', 0, 'item_ids', '[]'::jsonb, 'published_at', v_now);
  END IF;

  UPDATE public.results
  SET
    public_visible = p_is_public,
    published_at = CASE WHEN p_is_public THEN COALESCE(published_at, v_now) ELSE published_at END,
    updated_at = v_now,
    updated_by = auth.uid()
  WHERE festival_id = p_festival_id
    AND item_id = ANY(p_item_ids)
    AND published IS TRUE
    AND COALESCE(result_status, 'draft') = 'published';

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF p_is_public THEN
    UPDATE public.announcer_queue_state
    SET
      active_set_item_ids = COALESCE(
        (
          SELECT ARRAY(
            SELECT id
            FROM unnest(active_set_item_ids) AS id
            WHERE NOT (id = ANY(p_item_ids))
          )
        ),
        '{}'::uuid[]
      ),
      updated_at = v_now,
      updated_by = auth.uid()
    WHERE festival_id = p_festival_id;
  END IF;

  RETURN jsonb_build_object(
    'updated_count', v_updated_count,
    'item_ids', to_jsonb(p_item_ids),
    'published_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_announcer_items_public_visibility(uuid, uuid, uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_announcer_items_public_visibility(uuid, uuid, uuid[], boolean) TO authenticated;

-- 7. Clean / Dismiss Queue RPC (NEVER touches public.results).
CREATE OR REPLACE FUNCTION public.clear_smart_announcer_queue(
  p_tenant_id uuid,
  p_festival_id uuid,
  p_dismiss_item_ids uuid[] DEFAULT NULL,
  p_reset_cutoff boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := now();
  v_state public.announcer_queue_state;
BEGIN
  PERFORM public._assert_smart_announcer_admin(p_tenant_id, p_festival_id);

  INSERT INTO public.announcer_queue_state (
    festival_id,
    tenant_id,
    queue_cleared_at,
    dismissed_item_ids,
    active_set_item_ids,
    updated_at,
    updated_by
  )
  VALUES (
    p_festival_id,
    p_tenant_id,
    CASE WHEN p_reset_cutoff THEN v_now ELSE NULL END,
    COALESCE(p_dismiss_item_ids, '{}'::uuid[]),
    '{}'::uuid[],
    v_now,
    auth.uid()
  )
  ON CONFLICT (festival_id) DO UPDATE SET
    queue_cleared_at = CASE
      WHEN p_reset_cutoff THEN v_now
      ELSE public.announcer_queue_state.queue_cleared_at
    END,
    dismissed_item_ids = COALESCE(
      (
        SELECT ARRAY(
          SELECT DISTINCT x
          FROM unnest(
            COALESCE(public.announcer_queue_state.dismissed_item_ids, '{}'::uuid[])
            || COALESCE(p_dismiss_item_ids, '{}'::uuid[])
          ) AS x
        )
      ),
      '{}'::uuid[]
    ),
    active_set_item_ids = CASE
      WHEN p_reset_cutoff THEN '{}'::uuid[]
      ELSE COALESCE(
        (
          SELECT ARRAY(
            SELECT x
            FROM unnest(COALESCE(public.announcer_queue_state.active_set_item_ids, '{}'::uuid[])) AS x
            WHERE p_dismiss_item_ids IS NULL OR NOT (x = ANY(p_dismiss_item_ids))
          )
        ),
        '{}'::uuid[]
      )
    END,
    updated_at = v_now,
    updated_by = auth.uid()
  RETURNING * INTO v_state;

  RETURN jsonb_build_object(
    'queue_cleared_at', v_state.queue_cleared_at,
    'dismissed_item_ids', to_jsonb(v_state.dismissed_item_ids),
    'active_set_item_ids', to_jsonb(v_state.active_set_item_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.clear_smart_announcer_queue(uuid, uuid, uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_smart_announcer_queue(uuid, uuid, uuid[], boolean) TO authenticated;

-- 8. Save planned set for the existing /announcer/[token] link.
CREATE OR REPLACE FUNCTION public.save_announcer_active_set(
  p_tenant_id uuid,
  p_festival_id uuid,
  p_item_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now timestamptz := now();
  v_ids uuid[] := COALESCE(p_item_ids, '{}'::uuid[]);
BEGIN
  PERFORM public._assert_smart_announcer_admin(p_tenant_id, p_festival_id);

  INSERT INTO public.announcer_queue_state (
    festival_id,
    tenant_id,
    active_set_item_ids,
    updated_at,
    updated_by
  )
  VALUES (
    p_festival_id,
    p_tenant_id,
    v_ids,
    v_now,
    auth.uid()
  )
  ON CONFLICT (festival_id) DO UPDATE SET
    active_set_item_ids = v_ids,
    updated_at = v_now,
    updated_by = auth.uid();

  RETURN jsonb_build_object('active_set_item_ids', to_jsonb(v_ids), 'updated_at', v_now);
END;
$$;

REVOKE ALL ON FUNCTION public.save_announcer_active_set(uuid, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_announcer_active_set(uuid, uuid, uuid[]) TO authenticated;

-- 9. Existing /announcer/[token] link single-snapshot + hardened toggle RPCs.
CREATE OR REPLACE FUNCTION public.get_announcer_portal_snapshot(
  p_token text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_token public.announcer_tokens;
BEGIN
  SELECT * INTO v_token
  FROM public.announcer_tokens
  WHERE token = btrim(COALESCE(p_token, ''))
    AND is_active IS TRUE
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid or inactive announcer token.' USING ERRCODE = '42501';
  END IF;

  IF v_token.expires_at IS NOT NULL AND v_token.expires_at < now() THEN
    RAISE EXCEPTION 'Announcer token has expired.' USING ERRCODE = '42501';
  END IF;

  RETURN public._build_smart_announcer_payload(v_token.tenant_id, v_token.festival_id, false);
END;
$$;

REVOKE ALL ON FUNCTION public.get_announcer_portal_snapshot(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_announcer_portal_snapshot(text) TO anon, authenticated;

DROP FUNCTION IF EXISTS public.toggle_announcer_result_visibility(text, uuid, boolean);
CREATE OR REPLACE FUNCTION public.toggle_announcer_result_visibility(
  p_token text,
  p_item_id uuid,
  p_is_public boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_token public.announcer_tokens;
  v_now timestamptz := now();
  v_updated_count integer := 0;
BEGIN
  SELECT * INTO v_token
  FROM public.announcer_tokens
  WHERE token = btrim(COALESCE(p_token, ''))
    AND is_active IS TRUE
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid or inactive announcer token.' USING ERRCODE = '42501';
  END IF;

  IF v_token.expires_at IS NOT NULL AND v_token.expires_at < v_now THEN
    RAISE EXCEPTION 'Announcer token has expired.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.results
  SET
    public_visible = p_is_public,
    published_at = CASE WHEN p_is_public THEN COALESCE(published_at, v_now) ELSE published_at END,
    updated_at = v_now
  WHERE festival_id = v_token.festival_id
    AND item_id = p_item_id
    AND published IS TRUE
    AND COALESCE(result_status, 'draft') = 'published';

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF p_is_public THEN
    UPDATE public.announcer_queue_state
    SET
      active_set_item_ids = COALESCE(
        (
          SELECT ARRAY(
            SELECT id
            FROM unnest(active_set_item_ids) AS id
            WHERE id <> p_item_id
          )
        ),
        '{}'::uuid[]
      ),
      updated_at = v_now
    WHERE festival_id = v_token.festival_id;
  END IF;

  RETURN jsonb_build_object(
    'updated_count', v_updated_count,
    'item_id', p_item_id,
    'is_public', p_is_public,
    'published_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.toggle_announcer_result_visibility(text, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.toggle_announcer_result_visibility(text, uuid, boolean) TO anon, authenticated;

-- 10. Harden legacy get_strategic_publish_order against anonymous calls.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'get_strategic_publish_order'
  ) THEN
    REVOKE ALL ON FUNCTION public.get_strategic_publish_order(uuid, uuid) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.get_strategic_publish_order(uuid, uuid) TO authenticated;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
