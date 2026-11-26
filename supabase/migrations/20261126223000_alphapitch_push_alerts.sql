create table public.alphapitch_push_devices (
  id uuid primary key,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid references auth.users(id) on delete cascade,
  generation integer not null check (generation > 0),
  token text unique check (length(token) between 20 and 4096),
  expires_at timestamptz,
  check ((user_id is null and token is null and expires_at is null) or
         (user_id is not null and token is not null and expires_at is not null))
);

create index alphapitch_push_devices_user_id
  on public.alphapitch_push_devices (user_id);

create table public.alphapitch_push_deliveries (
  device_id uuid not null references public.alphapitch_push_devices(id) on delete cascade,
  match_key text not null,
  sent_at timestamptz not null default now(),
  primary key (device_id, match_key)
);

create index alphapitch_push_deliveries_device_sent
  on public.alphapitch_push_deliveries (device_id, sent_at desc);

create table public.alphapitch_push_tests (
  user_id uuid primary key references auth.users(id) on delete cascade,
  tested_at timestamptz not null default now()
);

alter table public.alphapitch_push_devices enable row level security;
alter table public.alphapitch_push_deliveries enable row level security;
alter table public.alphapitch_push_tests enable row level security;

revoke all on public.alphapitch_push_devices, public.alphapitch_push_deliveries,
  public.alphapitch_push_tests from public, anon, authenticated;
grant select, insert, update, delete on public.alphapitch_push_devices,
  public.alphapitch_push_deliveries, public.alphapitch_push_tests to service_role;

create function public.alphapitch_register_push(
  device_id uuid, device_secret_hash text, owner_id uuid, fcm_token text, enrollment_generation integer
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  affected int;
begin
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));

  if not exists (
    select from public.alphapitch_push_devices where id = device_id and user_id = owner_id and expires_at > now()
  ) and (
    select count(*) from public.alphapitch_push_devices
      where user_id = owner_id and expires_at > now()
  ) >= 10 then
    return false;
  end if;

  insert into public.alphapitch_push_devices (id, secret_hash, user_id, token, generation, expires_at)
  values (device_id, device_secret_hash, owner_id, fcm_token, enrollment_generation, now() + interval '30 days')
  on conflict (id) do update
    set user_id = excluded.user_id, token = excluded.token,
        generation = excluded.generation, expires_at = excluded.expires_at
    where alphapitch_push_devices.secret_hash = excluded.secret_hash
      and (alphapitch_push_devices.user_id is null or alphapitch_push_devices.user_id = excluded.user_id)
      and (alphapitch_push_devices.generation < excluded.generation or
           (alphapitch_push_devices.generation = excluded.generation and
            alphapitch_push_devices.user_id = excluded.user_id));
  get diagnostics affected = row_count;
  return affected = 1;
exception when unique_violation then
  return false;
end;
$$;

create function public.alphapitch_claim_push_test(owner_id uuid) returns boolean
language sql
set search_path = ''
as $$
  with claim as (
    insert into public.alphapitch_push_tests (user_id) values (owner_id)
    on conflict (user_id) do update set tested_at = now()
      where alphapitch_push_tests.tested_at <= now() - interval '1 minute'
    returning user_id
  ) select exists(select from claim);
$$;

create function public.alphapitch_claim_push_match(installation_id uuid, expected_owner uuid,
  project_match text) returns text
language plpgsql
set search_path = ''
as $$
declare
  destination text;
  claimed text;
begin
  select token into destination from public.alphapitch_push_devices
    where id = installation_id and user_id = expected_owner and expires_at > now()
    for update;
  if destination is null or exists (
    select from public.alphapitch_push_deliveries
    where device_id = installation_id and sent_at > now() - interval '30 minutes'
  ) then
    return null;
  end if;
  insert into public.alphapitch_push_deliveries (device_id, match_key)
    values (installation_id, project_match) on conflict do nothing
    returning match_key into claimed;
  if claimed is null then return null; end if;
  return destination;
end;
$$;

revoke all on function public.alphapitch_register_push(uuid, text, uuid, text, integer),
  public.alphapitch_claim_push_test(uuid), public.alphapitch_claim_push_match(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.alphapitch_register_push(uuid, text, uuid, text, integer),
  public.alphapitch_claim_push_test(uuid), public.alphapitch_claim_push_match(uuid, uuid, text)
  to service_role;
