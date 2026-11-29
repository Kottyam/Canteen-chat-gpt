-- ID-only canteens (v374): let the Canteen-ID admin of an ID-only canteen use the
-- non-destructive-to-canteen Data & Maintenance tools (Delete Order History, Delete Bill History).
--
-- Additive only:
--  * NEW function public.is_id_only_canteen_admin(): true only for the active Canteen-ID login
--    user (canteens.login_user_id) of a canteen whose owner_id is the placeholder owner created by
--    the manage-canteen-login create_canteen action (auth app_metadata canteen_placeholder_owner=true).
--    Google-owned canteens never have a placeholder owner, so v373 add-on Canteen-ID admins there get false.
--  * The two existing RPCs below are re-created from their exact live definitions with ONE change:
--    the gate `is_google_owner()` becomes `is_google_owner() or is_id_only_canteen_admin()`.
--    Google owners keep identical behaviour; nobody else gains access.
--  * Factory reset (admin_factory_reset), delete_own_canteen, staff/admin RLS are NOT changed.

create or replace function public.is_id_only_canteen_admin()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists(
    select 1
    from public.profiles p
    join public.canteens c on c.id = p.canteen_id and c.login_user_id = p.id
    join auth.users o on o.id = c.owner_id
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.status = 'active'
      and coalesce(o.raw_app_meta_data->>'canteen_placeholder_owner', '') = 'true'
  )
$$;

revoke all on function public.is_id_only_canteen_admin() from public;
revoke all on function public.is_id_only_canteen_admin() from anon;
grant execute on function public.is_id_only_canteen_admin() to authenticated;
grant execute on function public.is_id_only_canteen_admin() to service_role;

CREATE OR REPLACE FUNCTION public.admin_delete_order_history_for_date(p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_canteen uuid:=public.current_canteen_id();
  v_order_ids uuid[]:='{}'::uuid[];
  v_adjustment_ids uuid[]:='{}'::uuid[];
  v_deleted_orders integer:=0;
  v_deleted_items integer:=0;
  v_deleted_adjustments integer:=0;
  v_deleted_notifications integer:=0;
  v_deleted_order_amount numeric:=0;
  v_deleted_guest_amount numeric:=0;
  v_deleted_admin_amount numeric:=0;
  r record;
  v_days integer;
begin
  if not (public.is_google_owner() or public.is_id_only_canteen_admin()) then raise exception 'Owner authorization required'; end if;
  if v_canteen is null then raise exception 'Canteen context required'; end if;
  if p_date is null then raise exception 'Order history date is required'; end if;
  select coalesce(array_agg(o.id),'{}'::uuid[]) into v_order_ids from public.orders o where o.canteen_id=v_canteen and o.ordered_for=p_date;
  select coalesce(array_agg(a.id),'{}'::uuid[]) into v_adjustment_ids from public.employee_adjustments a where a.canteen_id=v_canteen and a.adjustment_date=p_date;
  create temporary table if not exists _gocanteen_history_impact(employee_id uuid primary key,bill_month integer,bill_year integer,food_total numeric not null default 0,guest_total numeric not null default 0,admin_total numeric not null default 0) on commit drop;
  truncate _gocanteen_history_impact;
  insert into _gocanteen_history_impact(employee_id,bill_month,bill_year,food_total,guest_total,admin_total)
  select o.employee_id,extract(month from o.ordered_for)::integer,extract(year from o.ordered_for)::integer,coalesce(sum(case when oi.item_source<>'guest' then greatest(coalesce(oi.line_total,oi.quantity*oi.unit_price),0) else 0 end),0),coalesce(sum(case when oi.item_source='guest' then greatest(coalesce(oi.line_total,oi.quantity*oi.unit_price),0) else 0 end),0),0
  from public.orders o left join public.order_items oi on oi.order_id=o.id where o.canteen_id=v_canteen and o.ordered_for=p_date group by o.employee_id,o.ordered_for;
  if coalesce(array_length(v_adjustment_ids,1),0)>0 then
    insert into _gocanteen_history_impact(employee_id,bill_month,bill_year,food_total,guest_total,admin_total)
    select a.employee_id,extract(month from a.adjustment_date)::integer,extract(year from a.adjustment_date)::integer,0,0,coalesce(sum(greatest(coalesce(a.amount,0),0)),0)
    from public.employee_adjustments a where a.canteen_id=v_canteen and a.id=any(v_adjustment_ids) group by a.employee_id,a.adjustment_date
    on conflict(employee_id) do update set admin_total=_gocanteen_history_impact.admin_total+excluded.admin_total;
  end if;
  select coalesce(sum(case when oi.item_source<>'guest' then greatest(coalesce(oi.line_total,oi.quantity*oi.unit_price),0) else 0 end),0),coalesce(sum(case when oi.item_source='guest' then greatest(coalesce(oi.line_total,oi.quantity*oi.unit_price),0) else 0 end),0) into v_deleted_order_amount,v_deleted_guest_amount from public.order_items oi where coalesce(array_length(v_order_ids,1),0)>0 and oi.order_id=any(v_order_ids) and oi.canteen_id=v_canteen;
  if coalesce(array_length(v_adjustment_ids,1),0)>0 then select coalesce(sum(greatest(coalesce(a.amount,0),0)),0) into v_deleted_admin_amount from public.employee_adjustments a where a.id=any(v_adjustment_ids) and a.canteen_id=v_canteen; end if;
  if coalesce(array_length(v_order_ids,1),0)>0 or coalesce(array_length(v_adjustment_ids,1),0)>0 then
    delete from public.notifications n where n.canteen_id=v_canteen and ((n.payload ? 'order_id' and (n.payload->>'order_id')::uuid=any(v_order_ids)) or (n.payload ? 'adjustment_id' and (n.payload->>'adjustment_id')::uuid=any(v_adjustment_ids)));
    get diagnostics v_deleted_notifications=row_count;
  end if;
  if coalesce(array_length(v_adjustment_ids,1),0)>0 then delete from public.employee_adjustments where id=any(v_adjustment_ids) and canteen_id=v_canteen; get diagnostics v_deleted_adjustments=row_count; end if;
  if coalesce(array_length(v_order_ids,1),0)>0 then
    delete from public.order_items where order_id=any(v_order_ids) and canteen_id=v_canteen;
    get diagnostics v_deleted_items=row_count;
    delete from public.orders where id=any(v_order_ids) and canteen_id=v_canteen and ordered_for=p_date;
    get diagnostics v_deleted_orders=row_count;
  end if;
  for r in select * from _gocanteen_history_impact loop
    select count(distinct o.ordered_for)::integer into v_days from public.orders o where o.employee_id=r.employee_id and o.canteen_id=v_canteen and extract(month from o.ordered_for)=r.bill_month and extract(year from o.ordered_for)=r.bill_year and coalesce(o.status,'')<>'cancelled';
    update public.monthly_bills mb set food_total=greatest(coalesce(mb.food_total,0)-coalesce(r.food_total,0),0),guest_food_total=greatest(coalesce(mb.guest_food_total,0)-coalesce(r.guest_total,0),0),admin_added_total=greatest(coalesce(mb.admin_added_total,0)-coalesce(r.admin_total,0),0),total=greatest(coalesce(mb.food_total,0)-coalesce(r.food_total,0),0)+greatest(coalesce(mb.admin_added_total,0)-coalesce(r.admin_total,0),0),days_ordered=coalesce(v_days,0),updated_at=now() where mb.employee_id=r.employee_id and mb.canteen_id=v_canteen and mb.bill_month=r.bill_month and mb.bill_year=r.bill_year and mb.published=false;
  end loop;
  return jsonb_build_object('date',p_date,'deleted_orders',v_deleted_orders,'deleted_order_items',v_deleted_items,'deleted_admin_added_adjustments',v_deleted_adjustments,'deleted_notifications',v_deleted_notifications,'deleted_member_food_amount',v_deleted_order_amount,'deleted_guest_food_amount',v_deleted_guest_amount,'deleted_admin_added_amount',v_deleted_admin_amount);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_delete_bill_history_for_date(p_date date)
 RETURNS TABLE(deleted_bills integer, deleted_payments integer, deleted_notifications integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ declare v_canteen uuid:=public.current_canteen_id(); v_month integer:=extract(month from p_date)::integer; v_year integer:=extract(year from p_date)::integer; v_bill_ids uuid[]; v_payment_ids uuid[]; v_bills integer:=0; v_payments integer:=0; v_notifications integer:=0; begin if not (public.is_google_owner() or public.is_id_only_canteen_admin()) then raise exception 'Owner authorization required'; end if; if p_date is null then raise exception 'A bill history month is required'; end if; select coalesce(array_agg(b.id),'{}'::uuid[]) into v_bill_ids from public.monthly_bills b where b.canteen_id=v_canteen and b.published and b.bill_month=v_month and b.bill_year=v_year; if coalesce(array_length(v_bill_ids,1),0)=0 then return query select 0,0,0; return; end if; select coalesce(array_agg(p.id),'{}'::uuid[]) into v_payment_ids from public.bill_payments p where p.bill_id=any(v_bill_ids) and p.canteen_id=v_canteen; delete from public.notifications n where n.canteen_id=v_canteen and ((n.payload ? 'payment_id' and (n.payload->>'payment_id')::text=any(select x::text from unnest(v_payment_ids)x)) or (n.payload ? 'bill_id' and (n.payload->>'bill_id')::text=any(select x::text from unnest(v_bill_ids)x))); get diagnostics v_notifications=row_count; if coalesce(array_length(v_payment_ids,1),0)>0 then delete from public.bill_payments where id=any(v_payment_ids) and canteen_id=v_canteen; get diagnostics v_payments=row_count; end if; delete from public.monthly_bills where id=any(v_bill_ids) and canteen_id=v_canteen; get diagnostics v_bills=row_count; return query select v_bills,v_payments,v_notifications; end; $function$;
