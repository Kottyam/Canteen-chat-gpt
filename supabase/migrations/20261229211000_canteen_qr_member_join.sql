-- Canteen QR member self-join. ADDITIVE ONLY: no existing tables, triggers, or functions are modified.
-- Tables (private, RLS enabled, zero direct anon/authenticated access):
--   * gocanteen_private.canteen_join_links
--   * gocanteen_private.canteen_join_rate_limits
-- Admin SECURITY DEFINER RPCs (authenticated only, derives canteen from auth.uid(), owner or members permission):
--   * public.get_or_create_canteen_join_link()
--   * public.regenerate_canteen_join_link()
--   * public.set_canteen_join_link_enabled(boolean)
-- Service-role only RPCs (used by qr-join-member Edge Function):
--   * public.resolve_canteen_join_token(text)
--   * public.consume_canteen_join_rate_limit(text, integer, integer)

create schema if not exists gocanteen_private;

create table if not exists gocanteen_private.canteen_join_links (
  canteen_id uuid primary key references public.canteens(id) on delete cascade,
  token text not null unique,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  rotated_at timestamptz not null default now(),
  constraint canteen_join_links_token_format_chk check (token ~ '^[A-Za-z0-9_-]{16,64}$')
);

alter table gocanteen_private.canteen_join_links enable row level security;
revoke all on table gocanteen_private.canteen_join_links from public, anon, authenticated;
grant select, insert, update, delete on table gocanteen_private.canteen_join_links to service_role;

create table if not exists gocanteen_private.canteen_join_rate_limits (
  bucket_key text not null,
  window_start timestamptz not null,
  window_seconds integer not null check (window_seconds > 0),
  hit_count integer not null default 1 check (hit_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (bucket_key, window_start)
);

create index if not exists canteen_join_rate_limits_updated_at_idx
  on gocanteen_private.canteen_join_rate_limits (updated_at);

alter table gocanteen_private.canteen_join_rate_limits enable row level security;
revoke all on table gocanteen_private.canteen_join_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on table gocanteen_private.canteen_join_rate_limits to service_role;

create or replace function gocanteen_private.generate_canteen_join_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select rtrim(translate(encode(extensions.gen_random_bytes(16), 'base64'), '+/', '-_'), '=');
$$;

revoke all on function gocanteen_private.generate_canteen_join_token() from public, anon, authenticated;

-- Mirrors create-employee authorization: active admin who is canteens.owner_id
-- or has enabled admin_permissions 'members' for their canteen.
create or replace function gocanteen_private.assert_canteen_join_link_admin()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_canteen_id uuid;
  v_is_owner boolean := false;
  v_has_perm boolean := false;
  v_archived boolean := true;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  select p.canteen_id
    into v_canteen_id
    from public.profiles p
   where p.id = v_uid
     and p.role = 'admin'
     and p.status = 'active'
     and p.canteen_id is not null
   limit 1;

  if v_canteen_id is null then
    raise exception 'You are not authorized to manage Member QR settings.' using errcode = '42501';
  end if;

  select c.archived, (c.owner_id = v_uid)
    into v_archived, v_is_owner
    from public.canteens c
   where c.id = v_canteen_id;

  if not found or coalesce(v_archived, true) then
    raise exception 'Canteen is not available.' using errcode = '42501';
  end if;

  if not coalesce(v_is_owner, false) then
    select exists(
      select 1
        from public.admin_permissions ap
       where ap.admin_id = v_uid
         and ap.canteen_id = v_canteen_id
         and ap.permission = 'members'
         and ap.enabled = true
    ) into v_has_perm;
  end if;

  if not coalesce(v_is_owner, false) and not coalesce(v_has_perm, false) then
    raise exception 'You are not authorized to manage Member QR settings.' using errcode = '42501';
  end if;

  return v_canteen_id;
end;
$$;

revoke all on function gocanteen_private.assert_canteen_join_link_admin() from public, anon, authenticated;

create or replace function public.get_or_create_canteen_join_link()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_canteen_id uuid;
  v_name text;
  v_login_mode text;
  v_row gocanteen_private.canteen_join_links%rowtype;
begin
  v_canteen_id := gocanteen_private.assert_canteen_join_link_admin();

  select c.name, c.member_login_mode
    into v_name, v_login_mode
    from public.canteens c
   where c.id = v_canteen_id;

  if coalesce(v_login_mode, 'sr') <> 'mobile' then
    return jsonb_build_object(
      'supported', false,
      'member_login_mode', coalesce(v_login_mode, 'sr'),
      'canteen_name', v_name,
      'token', null,
      'enabled', false
    );
  end if;

  insert into gocanteen_private.canteen_join_links (canteen_id, token, enabled)
  values (v_canteen_id, gocanteen_private.generate_canteen_join_token(), true)
  on conflict (canteen_id) do nothing;

  select *
    into v_row
    from gocanteen_private.canteen_join_links l
   where l.canteen_id = v_canteen_id;

  return jsonb_build_object(
    'supported', true,
    'member_login_mode', v_login_mode,
    'canteen_name', v_name,
    'token', v_row.token,
    'enabled', v_row.enabled,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at,
    'rotated_at', v_row.rotated_at
  );
end;
$$;

revoke all on function public.get_or_create_canteen_join_link() from public, anon, authenticated;
grant execute on function public.get_or_create_canteen_join_link() to authenticated;

create or replace function public.regenerate_canteen_join_link()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_canteen_id uuid;
  v_name text;
  v_login_mode text;
  v_now timestamptz := now();
  v_row gocanteen_private.canteen_join_links%rowtype;
begin
  v_canteen_id := gocanteen_private.assert_canteen_join_link_admin();

  select c.name, c.member_login_mode
    into v_name, v_login_mode
    from public.canteens c
   where c.id = v_canteen_id;

  if coalesce(v_login_mode, 'sr') <> 'mobile' then
    raise exception 'QR joining is only available for mobile-login canteens.' using errcode = '22023';
  end if;

  insert into gocanteen_private.canteen_join_links (canteen_id, token, enabled, created_at, updated_at, rotated_at)
  values (v_canteen_id, gocanteen_private.generate_canteen_join_token(), true, v_now, v_now, v_now)
  on conflict (canteen_id) do update
    set token = gocanteen_private.generate_canteen_join_token(),
        updated_at = v_now,
        rotated_at = v_now
  returning * into v_row;

  return jsonb_build_object(
    'supported', true,
    'member_login_mode', v_login_mode,
    'canteen_name', v_name,
    'token', v_row.token,
    'enabled', v_row.enabled,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at,
    'rotated_at', v_row.rotated_at
  );
end;
$$;

revoke all on function public.regenerate_canteen_join_link() from public, anon, authenticated;
grant execute on function public.regenerate_canteen_join_link() to authenticated;

create or replace function public.set_canteen_join_link_enabled(p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_canteen_id uuid;
  v_name text;
  v_login_mode text;
  v_now timestamptz := now();
  v_enabled boolean := coalesce(p_enabled, false);
  v_row gocanteen_private.canteen_join_links%rowtype;
begin
  v_canteen_id := gocanteen_private.assert_canteen_join_link_admin();

  select c.name, c.member_login_mode
    into v_name, v_login_mode
    from public.canteens c
   where c.id = v_canteen_id;

  if coalesce(v_login_mode, 'sr') <> 'mobile' then
    raise exception 'QR joining is only available for mobile-login canteens.' using errcode = '22023';
  end if;

  insert into gocanteen_private.canteen_join_links (canteen_id, token, enabled, created_at, updated_at, rotated_at)
  values (v_canteen_id, gocanteen_private.generate_canteen_join_token(), v_enabled, v_now, v_now, v_now)
  on conflict (canteen_id) do update
    set enabled = v_enabled,
        updated_at = v_now
  returning * into v_row;

  return jsonb_build_object(
    'supported', true,
    'member_login_mode', v_login_mode,
    'canteen_name', v_name,
    'token', v_row.token,
    'enabled', v_row.enabled,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at,
    'rotated_at', v_row.rotated_at
  );
end;
$$;

revoke all on function public.set_canteen_join_link_enabled(boolean) from public, anon, authenticated;
grant execute on function public.set_canteen_join_link_enabled(boolean) to authenticated;

-- Service-role only: resolves a join token + canteen operating eligibility without exposing gocanteen_private.
create or replace function public.resolve_canteen_join_token(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'found', true,
        'canteen_id', c.id,
        'canteen_name', c.name,
        'member_login_mode', coalesce(c.member_login_mode, 'sr'),
        'archived', coalesce(c.archived, false),
        'enabled', l.enabled,
        'subscription_allowed',
          case
            when s.id is null then true
            when s.status = 'trial' then s.trial_end is not null and s.trial_end > now()
            when s.status = 'active' then s.subscription_end is not null and s.subscription_end > now()
            when s.status = 'payment_pending' then (
              (s.trial_end is not null and s.trial_end > now())
              or (s.subscription_end is not null and s.subscription_end > now())
            )
            else false
          end
      )
      from gocanteen_private.canteen_join_links l
      join public.canteens c on c.id = l.canteen_id
      left join public.canteen_subscriptions s on s.canteen_id = c.id
      where l.token = p_token
      limit 1
    ),
    jsonb_build_object('found', false)
  );
$$;

revoke all on function public.resolve_canteen_join_token(text) from public, anon, authenticated;
grant execute on function public.resolve_canteen_join_token(text) to service_role;

-- Service-role only: atomic fixed-window rate limiter with opportunistic stale-row cleanup.
create or replace function public.consume_canteen_join_rate_limit(
  p_bucket_key text,
  p_window_seconds integer,
  p_max_hits integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_count integer;
  v_retry_after integer;
begin
  if p_bucket_key is null or length(trim(p_bucket_key)) = 0 then
    raise exception 'bucket_key is required' using errcode = '22023';
  end if;
  if p_window_seconds is null or p_window_seconds <= 0 then
    raise exception 'window_seconds must be positive' using errcode = '22023';
  end if;
  if p_max_hits is null or p_max_hits <= 0 then
    raise exception 'max_hits must be positive' using errcode = '22023';
  end if;

  v_window_start := to_timestamp(floor(extract(epoch from v_now) / p_window_seconds) * p_window_seconds);

  insert into gocanteen_private.canteen_join_rate_limits (
    bucket_key, window_start, window_seconds, hit_count, updated_at
  )
  values (p_bucket_key, v_window_start, p_window_seconds, 1, v_now)
  on conflict (bucket_key, window_start) do update
    set hit_count = gocanteen_private.canteen_join_rate_limits.hit_count + 1,
        updated_at = v_now
  returning hit_count into v_count;

  if v_count = 1 then
    delete from gocanteen_private.canteen_join_rate_limits
     where updated_at < v_now - interval '2 days';
  end if;

  v_retry_after := greatest(
    1,
    ceil(extract(epoch from (v_window_start + make_interval(secs => p_window_seconds) - v_now)))::integer
  );

  return jsonb_build_object(
    'allowed', v_count <= p_max_hits,
    'count', v_count,
    'limit', p_max_hits,
    'retry_after_seconds', v_retry_after
  );
end;
$$;

revoke all on function public.consume_canteen_join_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_canteen_join_rate_limit(text, integer, integer) to service_role;
