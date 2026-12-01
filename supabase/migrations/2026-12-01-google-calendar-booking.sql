-- Google Calendar booking (booking.provider = 'google_calendar'). Idempotent.
-- Run in the Supabase SQL editor (also appended to schema.sql).

-- Per-tenant settings that aren't contact info: timezone + booking config
-- (hours, services/durations, lead time, ...). Shape: src/lib/booking/config.ts
alter table clinics add column if not exists config jsonb not null default '{}'::jsonb;

-- One Google account connection per clinic. The refresh token is encrypted
-- (AES-256-GCM, key in BOOKING_TOKEN_KEY) before it is stored - never store it
-- in plain text. RLS on with no policies: only the service-role key (server
-- side) can read it.
create table if not exists calendar_connections (
  clinic_id uuid primary key references clinics(id) on delete cascade,
  provider text not null default 'google',
  account_email text,
  refresh_token_enc text not null,
  calendar_id text not null default 'primary',
  connected_at timestamptz not null default now()
);
alter table calendar_connections enable row level security;

-- Fixed-window rate limiter for the booking endpoints. `key` is a hash
-- (never a raw IP). Counts only - no PII.
create table if not exists booking_rate_limits (
  key text not null,
  window_start timestamptz not null,
  count int not null default 0,
  primary key (key, window_start)
);
alter table booking_rate_limits enable row level security;

create or replace function check_booking_rate_limit (
  p_key text,
  p_limit int,
  p_window_seconds int
) returns boolean
language plpgsql
as $$
declare
  bucket timestamptz;
  c int;
begin
  bucket := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into booking_rate_limits (key, window_start, count)
  values (p_key, bucket, 1)
  on conflict (key, window_start)
  do update set count = booking_rate_limits.count + 1
  returning count into c;
  delete from booking_rate_limits where window_start < now() - interval '1 day';
  return c <= p_limit;
end;
$$;
