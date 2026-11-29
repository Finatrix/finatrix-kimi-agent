-- Proof that group push (migration 20261129000100_group_push.sql) tells the
-- right phones the right amount, and no one else. Same shape as
-- groups_rls_probe.sql: one DO block, acting as each caller in turn, ALWAYS
-- ending with `raise exception 'RESULT ...'`, which rolls everything back.
-- Every check in RESULT must be "ok": true.
--
--   * PGlite: deno run --node-modules-dir=none --no-lock -A supabase/functions/_e2e/push.ts
--   * production, after the migration: the Management API SQL endpoint with
--     read_only: false (it must run as postgres to switch roles). Nothing is
--     sent: claim_group_push only reads the queue, and this transaction rolls
--     back.

do $$
declare
  v_a     uuid := gen_random_uuid();  -- creates the family
  v_b     uuid := gen_random_uuid();  -- joins it
  v_c     uuid := gen_random_uuid();  -- never joins: an outsider
  v_sa    uuid := gen_random_uuid();  -- their sign-ins
  v_sb    uuid := gen_random_uuid();
  v_sc    uuid := gen_random_uuid();
  v_ta    text := 'probeA:' || replace(gen_random_uuid()::text, '-', '') || 'aaaaaaaa';
  v_tb    text := 'probeB:' || replace(gen_random_uuid()::text, '-', '') || 'bbbbbbbb';
  v_tc    text := 'probeC:' || replace(gen_random_uuid()::text, '-', '') || 'cccccccc';
  v_res   jsonb := '[]';
  v_ok    boolean;
  v_n     int;
  v_r     jsonb;
  v_d     jsonb;
  v_g     uuid;
  v_ma    uuid;
  v_mb    uuid;
  v_goal  uuid := gen_random_uuid();
  v_exp   uuid := gen_random_uuid();
begin
  insert into auth.users (id, email)
  select u, 'probe-' || u || '@groups.invalid' from unnest(array[v_a, v_b, v_c]) as u;
  insert into auth.sessions (id, user_id) values (v_sa, v_a), (v_sb, v_b), (v_sc, v_c);

  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated', 'session_id', v_sa)::text, true);
  set local role authenticated;
  v_r := public.create_group('Probe family', '🏡', 'family', 'Asha', 'INR', true);
  v_g := (v_r ->> 'group_id')::uuid;
  select mm.member_id into v_ma from public.my_group_memberships() mm where mm.group_id = v_g;
  reset role;
  set local role service_role;
  perform public.group_join_by_code(v_b, v_r ->> 'code', 'Bala', true);
  reset role;

  -- ── Dormant: no phone registered, nothing queued ───────────────────────
  set local role authenticated;
  insert into public.group_expenses (group_id, amount, category, spent_on, paid_by)
  values (v_g, 10, 'groceries', date '2026-11-29', v_ma);
  reset role;
  select count(*) into v_n from public.push_outbox where group_id = v_g;
  v_res := v_res || jsonb_build_object('check', 'with no phone registered, nothing is queued', 'ok', v_n = 0);

  -- ── Registering ────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated', 'session_id', v_sb)::text, true);
  set local role authenticated;
  select mm.member_id into v_mb from public.my_group_memberships() mm where mm.group_id = v_g;
  perform public.register_push_device(v_tb, 'android');
  begin
    perform 1 from public.push_devices;
    v_ok := false;
  exception when insufficient_privilege then v_ok := true;
  end;
  v_res := v_res || jsonb_build_object('check', 'a signed-in person cannot read the token table', 'ok', v_ok);
  begin
    insert into public.push_devices (user_id, session_id, platform, token) values (v_b, v_sb, 'android', v_tb || 'x');
    v_ok := false;
  exception when insufficient_privilege then v_ok := true;
  end;
  v_res := v_res || jsonb_build_object('check', 'nor write it, except through the function', 'ok', v_ok);
  begin
    perform 1 from public.push_outbox;
    v_ok := false;
  exception when insufficient_privilege then v_ok := true;
  end;
  v_res := v_res || jsonb_build_object('check', 'nor read the queue', 'ok', v_ok);
  begin
    perform public.register_push_device('not-hex-' || repeat('z', 40), 'ios');
    v_ok := false;
  exception when check_violation then v_ok := true;
  end;
  v_res := v_res || jsonb_build_object('check', 'an Apple token must be plain hex', 'ok', v_ok);
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    perform public.register_push_device(v_tb || 'n', 'android');
    v_ok := false;
  exception when insufficient_privilege then v_ok := true;
  end;
  v_res := v_res || jsonb_build_object('check', 'no sign-in in the token, no registration', 'ok', v_ok);
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated', 'session_id', v_sa)::text, true);
  begin
    perform public.register_push_device(v_tb || 'o', 'android');
    v_ok := false;
  exception when insufficient_privilege then v_ok := true;
  end;
  v_res := v_res || jsonb_build_object('check', 'someone else''s sign-in cannot register a phone', 'ok', v_ok);
  reset role;
  select user_id = v_b and session_id = v_sb and not show_details into v_ok from public.push_devices where token = v_tb;
  v_res := v_res || jsonb_build_object('check', 'a phone is stored with its sign-in, details hidden by default', 'ok', coalesce(v_ok, false));

  set local role anon;
  begin
    perform public.register_push_device(v_tb, 'android');
    v_ok := false;
  exception when insufficient_privilege then v_ok := true;
  end;
  v_res := v_res || jsonb_build_object('check', 'signed-out visitors cannot register', 'ok', v_ok);
  reset role;

  -- ── Queueing ───────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated', 'session_id', v_sa)::text, true);
  set local role authenticated;
  insert into public.group_expenses (id, group_id, amount, category, spent_on, paid_by)
  values (v_exp, v_g, 1200, 'groceries', date '2026-11-29', v_ma);
  insert into public.group_expenses (group_id, amount, category, spent_on, paid_by, split_rule, shares)
  values (v_g, 99.50, 'eating_out', date '2026-11-29', v_ma, 'equal',
          jsonb_build_array(jsonb_build_object('member', v_ma), jsonb_build_object('member', v_mb)));
  insert into public.group_settlements (group_id, from_member, to_member, amount, settled_on)
  values (v_g, v_mb, v_ma, 45, date '2026-11-29');
  insert into public.group_goals (id, group_id, name, target) values (v_goal, v_g, 'Goa holiday', 60000);
  insert into public.group_goal_contributions (group_id, goal_id, member_id, amount, added_on)
  values (v_g, v_goal, v_ma, 500, date '2026-11-29');
  -- A resent offline row: inserts nothing, announces nothing.
  insert into public.group_expenses (id, group_id, amount, category, spent_on, paid_by)
  values (v_exp, v_g, 1200, 'groceries', date '2026-11-29', v_ma) on conflict (id) do nothing;
  update public.group_expenses set amount = 1300 where id = v_exp;
  reset role;
  select count(*) = 4 and bool_and(actor_member = v_ma)
     and array_agg(kind order by id) = array['expense', 'split', 'settlement', 'goal']
    into v_ok from public.push_outbox where group_id = v_g;
  v_res := v_res || jsonb_build_object('check', 'a new expense, split, settle-up and goal saving are queued once each; resends and edits are not', 'ok', coalesce(v_ok, false));

  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated', 'session_id', v_sb)::text, true);
  set local role authenticated;
  insert into public.group_expenses (group_id, amount, category, spent_on, paid_by)
  values (v_g, 20, 'groceries', date '2026-11-29', v_mb);
  reset role;
  select count(*) into v_n from public.push_outbox where group_id = v_g;
  v_res := v_res || jsonb_build_object('check', 'nothing is queued when only the person who did it has a phone', 'ok', v_n = 4);

  -- ── Sending: details hidden ────────────────────────────────────────────
  set local role service_role;
  v_r := public.claim_group_push(500);
  reset role;
  select x into v_d from jsonb_array_elements(v_r) x where x ->> 'token' = v_tb;
  v_res := v_res || jsonb_build_object('check', 'the other member''s phone gets all four in one delivery',
    'ok', coalesce(jsonb_array_length(v_d -> 'events') = 4 and v_d ->> 'platform' = 'android', false));
  select bool_and((select array_agg(k order by k) from jsonb_object_keys(e) k) = array['group_id', 'kind']) into v_ok
  from jsonb_array_elements(v_d -> 'events') e;
  v_res := v_res || jsonb_build_object('check', 'with details hidden, no name, amount or group name leaves the database', 'ok', coalesce(v_ok, false));
  select count(*) into v_n from public.push_outbox where group_id = v_g;
  v_res := v_res || jsonb_build_object('check', 'claimed activity leaves the queue', 'ok', v_n = 0);

  -- ── Sending: details allowed ───────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated', 'session_id', v_sb)::text, true);
  set local role authenticated;
  perform public.register_push_device(v_tb, 'android', true);
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated', 'session_id', v_sa)::text, true);
  set local role authenticated;
  perform public.register_push_device(v_ta, 'android', true);
  insert into public.group_settlements (group_id, from_member, to_member, amount, settled_on)
  values (v_g, v_mb, v_ma, 12.25, date '2026-11-29');
  insert into public.group_goal_contributions (group_id, goal_id, member_id, amount, added_on)
  values (v_g, v_goal, v_mb, 750, date '2026-11-29');
  insert into public.group_expenses (id, group_id, amount, category, spent_on, paid_by)
  values (gen_random_uuid(), v_g, 5, 'groceries', date '2026-11-29', v_ma);
  update public.group_expenses set deleted_at = now() where group_id = v_g and amount = 5;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_c, 'role', 'authenticated', 'session_id', v_sc)::text, true);
  set local role authenticated;
  perform public.register_push_device(v_tc, 'android', true);
  reset role;
  set local role service_role;
  v_r := public.claim_group_push(500);
  reset role;
  select x into v_d from jsonb_array_elements(v_r) x where x ->> 'token' = v_tb;
  v_res := v_res || jsonb_build_object('check', 'something deleted before sending is not announced',
    'ok', coalesce(jsonb_array_length(v_d -> 'events') = 2, false));
  v_res := v_res || jsonb_build_object('check', 'with details allowed, a settle-up names who paid whom and how much',
    'ok', coalesce(v_d -> 'events' -> 0 @> '{"kind": "settlement", "from_name": "Bala", "to_name": "Asha", "amount": "12.25", "group_name": "Probe family", "actor": "Asha", "currency": "INR"}'::jsonb, false));
  v_res := v_res || jsonb_build_object('check', 'and a goal saving names the goal and the saver',
    'ok', coalesce(v_d -> 'events' -> 1 @> '{"kind": "goal", "goal_name": "Goa holiday", "saver": "Bala", "amount": "750.00"}'::jsonb, false));
  select count(*) into v_n from jsonb_array_elements(v_r) x where x ->> 'token' in (v_ta, v_tc);
  v_res := v_res || jsonb_build_object('check', 'never to the person who did it, nor to someone outside the group', 'ok', v_n = 0);

  -- ── Turning it off, and taking a token over ────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated', 'session_id', v_sa)::text, true);
  set local role authenticated;
  perform public.forget_push_device(v_tb);
  reset role;
  select count(*) into v_n from public.push_devices where token = v_tb;
  v_res := v_res || jsonb_build_object('check', 'nobody can turn off someone else''s phone', 'ok', v_n = 1);
  set local role authenticated;
  perform public.forget_push_device(v_ta);
  reset role;
  select count(*) into v_n from public.push_devices where token = v_ta;
  v_res := v_res || jsonb_build_object('check', 'turning notifications off removes the phone', 'ok', v_n = 0);
  perform set_config('request.jwt.claims', json_build_object('sub', v_c, 'role', 'authenticated', 'session_id', v_sc)::text, true);
  set local role authenticated;
  perform public.register_push_device(v_ta, 'android');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated', 'session_id', v_sa)::text, true);
  set local role authenticated;
  perform public.register_push_device(v_ta, 'android');
  reset role;
  select count(*) = 1 and bool_and(user_id = v_a) into v_ok from public.push_devices where token = v_ta;
  v_res := v_res || jsonb_build_object('check', 'a phone belongs to one account: the one signed in on it now', 'ok', coalesce(v_ok, false));

  update public.push_devices set updated_at = now() - interval '1 day' where token = v_ta;  -- clearly the oldest
  set local role authenticated;
  for i in 1..12 loop
    perform public.register_push_device(v_ta || i::text, 'android');
  end loop;
  reset role;
  select count(*) = 10 and bool_or(token = v_ta || '12') and not bool_or(token = v_ta) into v_ok
  from public.push_devices where user_id = v_a;
  v_res := v_res || jsonb_build_object('check', 'at most 10 phones a person, the newest kept', 'ok', coalesce(v_ok, false));

  -- ── Old news, signing out, leaving, deleting the account ───────────────
  set local role authenticated;
  insert into public.group_expenses (group_id, amount, category, spent_on, paid_by)
  values (v_g, 30, 'groceries', date '2026-11-29', v_ma);
  reset role;
  update public.push_outbox set created_at = now() - interval '2 hours' where group_id = v_g;
  perform public.prune_group_push();
  select count(*) into v_n from public.push_outbox where group_id = v_g;
  v_res := v_res || jsonb_build_object('check', 'activity over an hour old is dropped, not sent', 'ok', v_n = 0);

  set local role authenticated;
  insert into public.group_expenses (group_id, amount, category, spent_on, paid_by)
  values (v_g, 31, 'groceries', date '2026-11-29', v_ma);
  reset role;
  delete from auth.sessions where id = v_sb;  -- B signs out
  set local role service_role;
  v_r := public.claim_group_push(500);
  reset role;
  select count(*) into v_n from jsonb_array_elements(v_r) x where x ->> 'token' = v_tb;
  v_res := v_res || jsonb_build_object('check', 'after signing out, nothing is sent to that phone', 'ok', v_n = 0);
  select count(*) into v_n from public.push_devices where token = v_tb;
  v_res := v_res || jsonb_build_object('check', 'and its token is removed', 'ok', v_n = 0);

  update auth.sessions set not_after = now() - interval '1 minute' where id = v_sc;
  perform public.prune_group_push();
  select count(*) into v_n from public.push_devices where user_id = v_c;
  v_res := v_res || jsonb_build_object('check', 'an expired sign-in loses its phones too', 'ok', v_n = 0);

  insert into auth.sessions (id, user_id) values (v_sb, v_b);
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated', 'session_id', v_sb)::text, true);
  set local role authenticated;
  perform public.register_push_device(v_tb, 'android', true);
  perform public.leave_group(v_g);
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated', 'session_id', v_sa)::text, true);
  set local role authenticated;
  insert into public.group_expenses (group_id, amount, category, spent_on, paid_by)
  values (v_g, 32, 'groceries', date '2026-11-29', v_ma);
  reset role;
  select count(*) into v_n from public.push_outbox where group_id = v_g;
  v_res := v_res || jsonb_build_object('check', 'someone who left is not told, so nothing is queued', 'ok', v_n = 0);

  delete from auth.users where id = v_b;
  select count(*) into v_n from public.push_devices where user_id = v_b;
  v_res := v_res || jsonb_build_object('check', 'deleting the account removes its phones', 'ok', v_n = 0);

  -- ── Privileges ─────────────────────────────────────────────────────────
  select not has_table_privilege('anon', 'public.push_devices', 'select')
     and not has_table_privilege('authenticated', 'public.push_devices', 'select')
     and not has_table_privilege('authenticated', 'public.push_devices', 'insert')
     and not has_table_privilege('authenticated', 'public.push_devices', 'update')
     and not has_table_privilege('authenticated', 'public.push_devices', 'delete')
     and not has_table_privilege('authenticated', 'public.push_outbox', 'select')
     and (select bool_and(relrowsecurity) from pg_class
          where oid in ('public.push_devices'::regclass, 'public.push_outbox'::regclass))
    into v_ok;
  v_res := v_res || jsonb_build_object('check', 'both tables have row level security and no client privileges', 'ok', coalesce(v_ok, false));
  select not has_function_privilege('authenticated', 'public.claim_group_push(int)', 'execute')
     and not has_function_privilege('anon', 'public.claim_group_push(int)', 'execute')
     and not has_function_privilege('authenticated', 'public.drop_push_tokens(text[])', 'execute')
     and not has_function_privilege('authenticated', 'public.prune_group_push()', 'execute')
     and not has_function_privilege('authenticated', 'public.group_push_ready()', 'execute')
     and not has_function_privilege('authenticated', 'public.group_push_enqueue()', 'execute')
     and not has_function_privilege('anon', 'public.forget_push_device(text)', 'execute')
    into v_ok;
  v_res := v_res || jsonb_build_object('check', 'only the server can read the queue, drop tokens or prune', 'ok', coalesce(v_ok, false));

  raise exception 'RESULT %', v_res::text;
end $$;
