begin;

create table if not exists public.raffle_settings (
  id boolean primary key default true check (id),
  title text not null,
  subtitle text not null,
  price_cents integer not null check (price_cents between 1 and 100000),
  total_numbers integer not null check (total_numbers between 1 and 1000),
  max_per_reservation integer not null check (max_per_reservation between 1 and 1000),
  hold_minutes integer not null check (hold_minutes between 5 and 1440),
  organizer text not null,
  draw_label text not null,
  contact_phone text check (contact_phone ~ '^55[0-9]{10,11}$'),
  is_open boolean not null default false
);

alter table public.raffle_settings
  add column if not exists pix_key text,
  add column if not exists pix_recipient text,
  add column if not exists image_webp text,
  add column if not exists revision integer not null default 0,
  add column if not exists prize_one text not null default 'Bolo Ninho com geleia de morango',
  add column if not exists prize_two text not null default 'Bolo Matilda',
  add column if not exists prize_two_note text not null default 'Aproximadamente 1,8 kg',
  add column if not exists prize_weight text not null default 'Aproximadamente 1,8 kg';

insert into public.raffle_settings
  (title, subtitle, price_cents, total_numbers, max_per_reservation, hold_minutes, organizer, draw_label)
values
  ('Sorteio em prol do Acamps UMA.58 SEDE', 'Ajude mais jovens a viver o Acamp''s. Sua contribuição apoia as inscrições e, como agradecimento, você concorre a um dos dois bolos.', 1000, 200, 20, 30, 'UMADEB SP • Santana de Parnaíba, Solar 1', '24/01/2027')
on conflict (id) do nothing;

create table if not exists public.raffle_reservations (
  id uuid primary key,
  buyer_name text not null,
  phone text not null,
  numbers integer[] not null,
  amount_cents integer not null check (amount_cents > 0),
  status text not null default 'pending' check (status in ('pending', 'paid', 'cancelled')),
  created_at timestamptz not null,
  expires_at timestamptz not null,
  paid_at timestamptz,
  cancelled_at timestamptz
);

alter table public.raffle_reservations
  add column if not exists pix_key text,
  add column if not exists pix_recipient text;

alter table public.raffle_reservations
  add column if not exists payment_method text not null default 'manual_pix'
    check (payment_method in ('manual_pix', 'infinitepay')),
  add column if not exists checkout_url text,
  add column if not exists checkout_claimed_at timestamptz,
  add column if not exists checkout_transaction text,
  add column if not exists payment_review text;

create unique index if not exists raffle_checkout_transaction_idx
on public.raffle_reservations (checkout_transaction)
where checkout_transaction is not null;

create table if not exists public.raffle_numbers (
  number integer primary key check (number between 1 and 1000),
  reservation_id uuid not null references public.raffle_reservations (id)
);

create index if not exists raffle_numbers_reservation_idx
on public.raffle_numbers (reservation_id);

alter table public.raffle_settings enable row level security;
alter table public.raffle_reservations enable row level security;
alter table public.raffle_numbers enable row level security;

revoke all on public.raffle_settings, public.raffle_reservations, public.raffle_numbers
from public, anon, authenticated;
grant select, update on public.raffle_settings to service_role;
grant select, insert, update, delete on public.raffle_reservations, public.raffle_numbers to service_role;

create or replace function public.raffle_public_state() returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'title', s.title, 'subtitle', s.subtitle, 'price_cents', s.price_cents,
    'prize_one', s.prize_one, 'prize_two', s.prize_two, 'prize_two_note', s.prize_two_note,
    'prize_weight', s.prize_weight,
    'total_numbers', s.total_numbers, 'max_per_reservation', s.max_per_reservation,
    'hold_minutes', s.hold_minutes, 'organizer', s.organizer, 'draw_label', s.draw_label,
    'contact_phone', s.contact_phone, 'is_open', s.is_open,
    'has_image', s.image_webp is not null, 'revision', s.revision,
    'occupied', coalesce((
      select jsonb_object_agg(n.number, r.status)
      from public.raffle_numbers n
      join public.raffle_reservations r on r.id = n.reservation_id
      where n.number <= s.total_numbers
        and (r.status = 'paid' or (r.status = 'pending' and r.expires_at > now()))
    ), '{}'::jsonb)
  )
  from public.raffle_settings s where s.id
$$;

create or replace function public.raffle_reserve(
  p_id uuid, p_name text, p_phone text, p_numbers integer[], p_checkout boolean
) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  settings public.raffle_settings%rowtype;
  booking public.raffle_reservations%rowtype;
  chosen integer[];
  unavailable integer[];
  current_timepoint timestamptz;
begin
  select * into strict settings from public.raffle_settings where id for update;
  current_timepoint := clock_timestamp();

  if p_id is null or p_name is null or char_length(btrim(p_name)) not between 2 and 100
    or p_phone is null or p_phone !~ '^[0-9]{10,11}$'
    or p_numbers is null or cardinality(p_numbers) not between 1 and 1000 then
    return jsonb_build_object('error', 'invalid');
  end if;
  select array_agg(distinct n order by n) into chosen from unnest(p_numbers) n;
  if cardinality(chosen) <> cardinality(p_numbers) or array_position(chosen, null) is not null then
    return jsonb_build_object('error', 'invalid');
  end if;

  select * into booking from public.raffle_reservations where id = p_id;
  if found then
    if booking.buyer_name <> btrim(p_name) or booking.phone <> p_phone or booking.numbers <> chosen then
      return jsonb_build_object('error', 'invalid');
    end if;
    if booking.status = 'cancelled' or (booking.status = 'pending' and booking.expires_at <= current_timepoint) then
      return jsonb_build_object('error', 'expired');
    end if;
  else
    if not settings.is_open then return jsonb_build_object('error', 'closed'); end if;
    if not p_checkout and nullif(settings.pix_key, '') is null then return jsonb_build_object('error', 'no_pix'); end if;
    if p_checkout and settings.price_cents * cardinality(chosen) < 100 then
      return jsonb_build_object('error', 'checkout_minimum');
    end if;
    if cardinality(chosen) > settings.max_per_reservation
      or chosen[1] < 1 or chosen[cardinality(chosen)] > settings.total_numbers then
      return jsonb_build_object('error', 'invalid');
    end if;

    select array_agg(n.number order by n.number) into unavailable
    from public.raffle_numbers n
    join public.raffle_reservations r on r.id = n.reservation_id
    where n.number = any(chosen)
      and (r.status = 'paid' or (r.status = 'pending' and r.expires_at > current_timepoint));
    if unavailable is not null then
      return jsonb_build_object('error', 'unavailable', 'numbers', unavailable);
    end if;

    insert into public.raffle_reservations
      (id, buyer_name, phone, numbers, amount_cents, created_at, expires_at, pix_key, pix_recipient, payment_method)
    values
      (p_id, btrim(p_name), p_phone, chosen, settings.price_cents * cardinality(chosen),
       current_timepoint, current_timepoint + make_interval(mins => settings.hold_minutes),
       case when not p_checkout then settings.pix_key end,
       case when not p_checkout then settings.pix_recipient end,
       case when p_checkout then 'infinitepay' else 'manual_pix' end)
    returning * into booking;

    insert into public.raffle_numbers (number, reservation_id)
    select n, p_id from unnest(chosen) n
    on conflict (number) do update set reservation_id = excluded.reservation_id;
  end if;

  return jsonb_build_object(
    'id', booking.id, 'numbers', booking.numbers, 'amount_cents', booking.amount_cents,
    'expires_at', booking.expires_at, 'status', booking.status,
    'payment_method', booking.payment_method, 'checkout_url', booking.checkout_url,
    'pix_key', case when booking.payment_method = 'manual_pix' then coalesce(booking.pix_key, settings.pix_key) end,
    'pix_recipient', case when booking.payment_method = 'manual_pix' then
      coalesce(booking.pix_recipient, case when booking.pix_key is null then settings.pix_recipient end) end
  );
end;
$$;

create or replace function public.raffle_reserve(
  p_id uuid, p_name text, p_phone text, p_numbers integer[]
) returns jsonb
language sql set search_path = ''
as $$
  select public.raffle_reserve(p_id, p_name, p_phone, p_numbers, false)
$$;

create or replace function public.raffle_admin_list(p_status text, p_page integer) returns jsonb
language sql stable set search_path = ''
as $$
  with matching as (
    select r.*,
      case when r.payment_review is not null then 'review'
        when r.status = 'pending' and r.expires_at <= now() then 'expired' else r.status end as effective_status
    from public.raffle_reservations r
  ), filtered as (
    select * from matching r where p_status = 'all' or r.effective_status = p_status
  ), page as (
    select * from filtered order by created_at desc, id desc limit 30 offset (p_page * 30)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'reservations', coalesce((select jsonb_agg((to_jsonb(page) - 'pix_key' - 'pix_recipient' - 'checkout_url' - 'checkout_claimed_at') order by created_at desc, id desc) from page), '[]'::jsonb)
  )
$$;

create or replace function public.raffle_admin_update(p_id uuid, p_action text) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  booking public.raffle_reservations%rowtype;
  current_timepoint timestamptz;
begin
  perform 1 from public.raffle_settings where id for update;
  current_timepoint := clock_timestamp();
  select * into booking from public.raffle_reservations where id = p_id;
  if not found then return jsonb_build_object('error', 'missing'); end if;

  if p_action = 'confirm' then
    if booking.status = 'paid' then return jsonb_build_object('status', 'paid'); end if;
    if booking.status <> 'pending' then return jsonb_build_object('error', 'expired'); end if;
    if booking.expires_at <= current_timepoint then
      if exists (
        select 1
        from public.raffle_numbers n
        join public.raffle_reservations r on r.id = n.reservation_id
        where n.number = any(booking.numbers) and r.id <> booking.id
          and (r.status = 'paid' or (r.status = 'pending' and r.expires_at > current_timepoint))
      ) then
        return jsonb_build_object('error', 'reassigned');
      end if;
      insert into public.raffle_numbers (number, reservation_id)
      select n, p_id from unnest(booking.numbers) n
      on conflict (number) do update set reservation_id = excluded.reservation_id;
    end if;
    update public.raffle_reservations set status = 'paid', paid_at = current_timepoint where id = p_id;
    return jsonb_build_object('status', 'paid');
  elsif p_action = 'cancel' then
    if booking.status = 'cancelled' then return jsonb_build_object('status', 'cancelled'); end if;
    if booking.status <> 'pending' or booking.expires_at <= current_timepoint then
      return jsonb_build_object('error', 'expired');
    end if;
    update public.raffle_reservations set status = 'cancelled', cancelled_at = current_timepoint where id = p_id;
    delete from public.raffle_numbers where reservation_id = p_id;
    return jsonb_build_object('status', 'cancelled');
  end if;
  return jsonb_build_object('error', 'invalid');
end;
$$;

create or replace function public.raffle_image() returns text
language sql stable set search_path = ''
as $$
  select image_webp from public.raffle_settings where id
$$;

create or replace function public.raffle_admin_config() returns jsonb
language sql stable set search_path = ''
as $$
  select to_jsonb(s) - 'image_webp' - 'id' ||
    jsonb_build_object(
      'has_image', s.image_webp is not null,
      'total_locked', exists (select 1 from public.raffle_reservations)
    )
  from public.raffle_settings s where s.id
$$;

create or replace function public.raffle_admin_save(p_settings jsonb) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  settings public.raffle_settings%rowtype;
  changes public.raffle_settings%rowtype;
begin
  select * into strict settings from public.raffle_settings where id for update;
  select * into changes from jsonb_populate_record(settings, p_settings);
  if settings.revision <> changes.revision then return jsonb_build_object('error', 'stale'); end if;

  if changes.total_numbers <> settings.total_numbers
    and exists (select 1 from public.raffle_reservations) then
    return jsonb_build_object('error', 'total_locked');
  end if;
  if changes.is_open and nullif(changes.pix_key, '') is null then
    return jsonb_build_object('error', 'no_pix');
  end if;

  update public.raffle_settings set
    title = changes.title, subtitle = changes.subtitle, organizer = changes.organizer,
    prize_one = changes.prize_one, prize_two = changes.prize_two, prize_two_note = changes.prize_two_note,
    prize_weight = changes.prize_weight,
    draw_label = changes.draw_label, contact_phone = changes.contact_phone,
    price_cents = changes.price_cents, total_numbers = changes.total_numbers,
    max_per_reservation = changes.max_per_reservation, hold_minutes = changes.hold_minutes,
    is_open = changes.is_open, pix_key = changes.pix_key, pix_recipient = changes.pix_recipient,
    image_webp = changes.image_webp, revision = settings.revision + 1
  where id;

  return public.raffle_admin_config();
end;
$$;

revoke all on function public.raffle_public_state(),
  public.raffle_reserve(uuid, text, text, integer[]), public.raffle_admin_list(text, integer),
  public.raffle_admin_update(uuid, text), public.raffle_image(),
  public.raffle_admin_config(), public.raffle_admin_save(jsonb)
from public, anon, authenticated;
grant execute on function public.raffle_public_state(),
  public.raffle_reserve(uuid, text, text, integer[]), public.raffle_admin_list(text, integer),
  public.raffle_admin_update(uuid, text), public.raffle_image(),
  public.raffle_admin_config(), public.raffle_admin_save(jsonb)
to service_role;

create table if not exists public.raffle_draw (
  id boolean primary key default true check (id),
  drawn_at timestamptz not null,
  paid_numbers integer not null check (paid_numbers >= 2),
  participants integer not null check (participants >= 2 and participants <= paid_numbers),
  winners jsonb not null check (jsonb_typeof(winners) = 'array' and jsonb_array_length(winners) = 2)
);

alter table public.raffle_draw enable row level security;
revoke all on public.raffle_draw from public, anon, authenticated;
grant select, insert on public.raffle_draw to service_role;

create or replace function public.raffle_admin_draw_state() returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(
    (select to_jsonb(d) - 'id' from public.raffle_draw d where d.id),
    (
      select jsonb_build_object(
        'drawn_at', null, 'paid_numbers', count(*),
        'participants', count(distinct r.phone), 'winners', '[]'::jsonb
      )
      from public.raffle_numbers n
      join public.raffle_reservations r on r.id = n.reservation_id
      join public.raffle_settings s on s.id and n.number <= s.total_numbers
      where r.status = 'paid'
    )
  )
$$;

create or replace function public.raffle_admin_run_draw() returns jsonb
language plpgsql set search_path = ''
as $$
declare
  settings public.raffle_settings%rowtype;
begin
  -- Use the same lock as reservations and payment confirmation.
  select * into strict settings from public.raffle_settings where id for update;

  if exists (select 1 from public.raffle_draw where id) then
    return public.raffle_admin_draw_state();
  end if;

  with eligible as materialized (
    select n.number, r.buyer_name, r.phone
    from public.raffle_numbers n
    join public.raffle_reservations r on r.id = n.reservation_id
    where r.status = 'paid' and n.number <= settings.total_numbers
  ), stats as (
    select count(*) as paid_numbers, count(distinct phone) as participants from eligible
  ), first_winner as (
    select * from eligible order by gen_random_uuid() limit 1
  ), second_winner as (
    select e.* from eligible e
    cross join first_winner f
    where e.phone <> f.phone
    order by gen_random_uuid() limit 1
  )
  insert into public.raffle_draw (drawn_at, paid_numbers, participants, winners)
  select clock_timestamp(), stats.paid_numbers, stats.participants, jsonb_build_array(
    jsonb_build_object('prize', settings.prize_one, 'number', f.number, 'name', f.buyer_name),
    jsonb_build_object('prize', settings.prize_two, 'number', s.number, 'name', s.buyer_name)
  )
  from stats cross join first_winner f cross join second_winner s;

  if not found then return jsonb_build_object('error', 'draw_insufficient'); end if;
  return public.raffle_admin_draw_state();
end;
$$;

revoke all on function public.raffle_admin_draw_state(), public.raffle_admin_run_draw()
from public, anon, authenticated;
grant execute on function public.raffle_admin_draw_state(), public.raffle_admin_run_draw()
to service_role;

create or replace function public.raffle_checkout_claim(p_id uuid) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  booking public.raffle_reservations%rowtype;
begin
  select * into booking from public.raffle_reservations where id = p_id for update;
  if not found or booking.payment_method <> 'infinitepay' then
    return jsonb_build_object('error', 'missing');
  end if;
  if booking.status <> 'pending' or booking.expires_at <= clock_timestamp() then
    return jsonb_build_object('error', 'expired');
  end if;
  if booking.checkout_url is not null then
    return jsonb_build_object('url', booking.checkout_url);
  end if;
  if booking.checkout_claimed_at > clock_timestamp() - interval '15 seconds' then
    return jsonb_build_object('error', 'checkout_retry');
  end if;
  update public.raffle_reservations set checkout_claimed_at = clock_timestamp() where id = p_id;
  return jsonb_build_object('claimed', true);
end;
$$;

create or replace function public.raffle_checkout_save(p_id uuid, p_url text) returns jsonb
language sql set search_path = ''
as $$
  update public.raffle_reservations
  set checkout_url = coalesce(checkout_url, p_url)
  where id = p_id and payment_method = 'infinitepay'
  returning jsonb_build_object('url', checkout_url)
$$;

create or replace function public.raffle_checkout_order(p_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('amount', amount_cents, 'status', status,
    'transaction', checkout_transaction, 'review', payment_review)
  from public.raffle_reservations
  where id = p_id and payment_method = 'infinitepay'
$$;

create or replace function public.raffle_checkout_confirm(
  p_id uuid, p_transaction text, p_amount integer, p_paid_amount integer
) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  booking public.raffle_reservations%rowtype;
  confirmation jsonb;
  review text;
begin
  perform 1 from public.raffle_settings where id for update;
  select * into booking from public.raffle_reservations where id = p_id;
  if not found or booking.payment_method <> 'infinitepay' then
    return jsonb_build_object('error', 'missing');
  end if;
  if booking.checkout_transaction = p_transaction then
    return jsonb_build_object('status', case when booking.payment_review is null then 'paid' else 'review' end);
  end if;
  if exists (select 1 from public.raffle_reservations where checkout_transaction = p_transaction and id <> p_id) then
    return jsonb_build_object('error', 'checkout_conflict');
  end if;
  if booking.checkout_transaction is not null then
    return jsonb_build_object('error', 'checkout_conflict');
  end if;

  if p_amount is distinct from booking.amount_cents or p_paid_amount is null or p_paid_amount < booking.amount_cents then
    review := 'amount_mismatch';
  elsif booking.status = 'cancelled' then
    review := 'reservation_cancelled';
  elsif booking.status <> 'paid' and exists (select 1 from public.raffle_draw where id) then
    review := 'draw_finished';
  else
    confirmation := public.raffle_admin_update(p_id, 'confirm');
    review := confirmation->>'error';
  end if;

  update public.raffle_reservations
  set checkout_transaction = p_transaction, payment_review = review
  where id = p_id;
  return jsonb_build_object('status', case when review is null then 'paid' else 'review' end);
end;
$$;

revoke all on function public.raffle_reserve(uuid, text, text, integer[], boolean),
  public.raffle_checkout_claim(uuid), public.raffle_checkout_save(uuid, text),
  public.raffle_checkout_order(uuid), public.raffle_checkout_confirm(uuid, text, integer, integer)
from public, anon, authenticated;
grant execute on function public.raffle_reserve(uuid, text, text, integer[], boolean),
  public.raffle_checkout_claim(uuid), public.raffle_checkout_save(uuid, text),
  public.raffle_checkout_order(uuid), public.raffle_checkout_confirm(uuid, text, integer, integer)
to service_role;

commit;
