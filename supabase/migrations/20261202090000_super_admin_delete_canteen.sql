-- Super Admin "Delete Canteen" (permanent). ADDITIVE ONLY: three new functions, nothing existing is changed.
--  * public.super_admin_delete_canteen_counts(uuid)  read-only, Super Admin (authenticated) -> counts for the confirmation dialog
--  * public.super_admin_delete_canteen_data(uuid,uuid)  SERVICE ROLE ONLY -> hard-deletes one ARCHIVED canteen's rows
--  * helpers in gocanteen_private (no grants)
-- Auth users are NOT deleted here (SQL cannot); the manage-canteen-login Edge Function deletes the returned auth_user_ids.
-- admin_factory_reset / delete_own_canteen / member-delete guard are NOT touched.

-- Tables that carry canteen_id, in a deletion order that satisfies every FK (RESTRICT/NO ACTION ones first).
-- notifications is last on purpose: deleting order_items / daily_menu fires triggers that insert notifications.
create or replace function gocanteen_private.canteen_owned_tables()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'public.pooling_bill_lines','public.pooling_bill_runs',
    'public.bill_payments','public.monthly_bills',
    'public.employee_adjustments','public.payments','public.order_items','public.orders',
    'public.daily_menu','public.weekly_menu','public.menu_prices','public.menu_categories',
    'public.expenses','public.additional_revenues',
    'public.holiday_dates','public.holiday_settings','public.holidays','public.order_window_settings','public.payment_settings','public.payment_reminders',
    'public.poll_responses','public.poll_result_snapshots','public.polls',
    'public.pooling_member_periods','public.pooling_special_items','public.pooling_special_shared_costs','public.bill_auto_send_attempts',
    'public.canteen_billing_settings','public.canteen_guest_order_settings','public.employee_food_arrangement_settings','private.employee_food_fixed_allocations',
    'public.member_push_installations',
    'public.subscription_payments','public.canteen_subscriptions',
    'public.admin_permissions','public.admin_audit_log',
    'public.notifications'
  ]::text[]
$$;

-- Auth users that may be removed with the canteen: every profile of the canteen (members, staff logins, the Canteen-ID login)
-- plus the canteen owner ONLY when it is the placeholder owner of an ID-only canteen. A real (Google) owner account is never returned.
create or replace function gocanteen_private.canteen_auth_user_ids(p_canteen_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct x.id order by x.id), '{}'::uuid[]) from (
    select p.id
      from public.profiles p
      join public.canteens c on c.id = p.canteen_id
     where p.canteen_id = p_canteen_id
       and p.id is distinct from c.owner_id
       and coalesce(p.admin_role, '') <> 'super_admin'
    union
    select c.owner_id
      from public.canteens c
      join auth.users u on u.id = c.owner_id
     where c.id = p_canteen_id
       and coalesce(u.raw_app_meta_data ->> 'canteen_placeholder_owner', '') = 'true'
       and not exists (select 1 from public.canteens o where o.owner_id = c.owner_id and o.id <> c.id)
  ) x
$$;

-- Reasons a canteen cannot be deleted (empty array = deletable).
create or replace function gocanteen_private.canteen_delete_blockers(p_canteen_id uuid, p_actor_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select array_remove(array[
    case when c.id is null then 'Canteen not found.' end,
    case when c.id is not null and not coalesce(c.archived, false) then 'Archive this canteen first. Only an archived canteen can be deleted.' end,
    case when exists (select 1 from public.profiles p where p.canteen_id = p_canteen_id and p.admin_role = 'super_admin')
         then 'This canteen holds a Super Admin account and cannot be deleted.' end,
    case when c.id is not null and (c.owner_id = p_actor_id or exists (select 1 from public.profiles me where me.id = p_actor_id and me.canteen_id = p_canteen_id))
         then 'You cannot delete your own canteen.' end
  ], null)
  from (select 1) one left join public.canteens c on c.id = p_canteen_id
$$;

revoke all on function gocanteen_private.canteen_owned_tables() from public, anon, authenticated;
revoke all on function gocanteen_private.canteen_auth_user_ids(uuid) from public, anon, authenticated;
revoke all on function gocanteen_private.canteen_delete_blockers(uuid, uuid) from public, anon, authenticated;

-- Read-only counts for the confirmation dialog. Super Admin only.
create or replace function public.super_admin_delete_canteen_counts(p_canteen_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.canteens%rowtype;
  v_counts jsonb := '{}'::jsonb;
  v_t text; v_n bigint;
  v_blockers text[];
begin
  if not public.is_super_admin() then raise exception 'Super Admin authorization required'; end if;
  select * into v_c from public.canteens where id = p_canteen_id;
  if not found then raise exception 'Canteen not found'; end if;
  foreach v_t in array gocanteen_private.canteen_owned_tables() loop
    execute format('select count(*) from %s where canteen_id = $1', v_t) into v_n using p_canteen_id;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(substr(v_t, position('.' in v_t) + 1), v_n); end if;
  end loop;
  v_blockers := gocanteen_private.canteen_delete_blockers(p_canteen_id, (select auth.uid()));
  return jsonb_build_object(
    'canteen', jsonb_build_object('id', v_c.id, 'name', v_c.name, 'login_id', v_c.login_id, 'archived', coalesce(v_c.archived, false)),
    'counts', v_counts,
    'members_active', (select count(*) from public.profiles where canteen_id = p_canteen_id and role = 'employee' and status <> 'deleted'),
    'members_deleted', (select count(*) from public.profiles where canteen_id = p_canteen_id and role = 'employee' and status = 'deleted'),
    'admins', (select count(*) from public.profiles where canteen_id = p_canteen_id and role = 'admin'),
    'auth_users_to_remove', coalesce(array_length(gocanteen_private.canteen_auth_user_ids(p_canteen_id), 1), 0),
    'blockers', to_jsonb(v_blockers),
    'can_delete', coalesce(array_length(v_blockers, 1), 0) = 0
  );
end $$;

-- The delete itself. SERVICE ROLE ONLY (called by the manage-canteen-login Edge Function after it has checked the typed confirmation).
create or replace function public.super_admin_delete_canteen_data(p_canteen_id uuid, p_actor_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.canteens%rowtype;
  v_blockers text[];
  v_auth_ids uuid[];
  v_counts jsonb := '{}'::jsonb;
  v_t text; v_n bigint;
begin
  -- Re-check: the acting user must be an active Super Admin (the service role has no auth.uid()).
  if p_actor_id is null or not exists (
    select 1 from public.profiles p where p.id = p_actor_id and p.role = 'admin' and p.admin_role = 'super_admin' and p.status = 'active'
  ) then raise exception 'Super Admin authorization required'; end if;

  select * into v_c from public.canteens where id = p_canteen_id for update;
  if not found then raise exception 'Canteen not found'; end if;
  v_blockers := gocanteen_private.canteen_delete_blockers(p_canteen_id, p_actor_id);
  if coalesce(array_length(v_blockers, 1), 0) > 0 then raise exception '%', v_blockers[1]; end if;

  v_auth_ids := gocanteen_private.canteen_auth_user_ids(p_canteen_id);

  -- Same trusted-cleanup marker as admin_factory_reset: skips per-row contribution recalculation while rows are removed.
  create temporary table if not exists gocanteen_destructive_cleanup(marker boolean) on commit drop;
  truncate gocanteen_destructive_cleanup;
  insert into gocanteen_destructive_cleanup values (true);

  foreach v_t in array gocanteen_private.canteen_owned_tables() loop
    execute format('delete from %s where canteen_id = $1', v_t) using p_canteen_id;
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(substr(v_t, position('.' in v_t) + 1), v_n); end if;
  end loop;

  delete from public.member_push_delivery_outbox where profile_id in (select id from public.profiles where canteen_id = p_canteen_id);
  delete from public.profiles where canteen_id = p_canteen_id;
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('profiles', v_n);
  delete from public.canteens where id = p_canteen_id;
  if not found then raise exception 'Canteen deletion failed.'; end if;
  v_counts := v_counts || jsonb_build_object('canteens', 1);

  return jsonb_build_object('deleted', true, 'canteen_id', v_c.id, 'canteen_name', v_c.name, 'login_id', v_c.login_id,
                            'counts', v_counts, 'auth_user_ids', to_jsonb(v_auth_ids));
end $$;

revoke all on function public.super_admin_delete_canteen_counts(uuid) from public, anon, authenticated;
grant execute on function public.super_admin_delete_canteen_counts(uuid) to authenticated, service_role;
revoke all on function public.super_admin_delete_canteen_data(uuid, uuid) from public, anon, authenticated;
grant execute on function public.super_admin_delete_canteen_data(uuid, uuid) to service_role;
