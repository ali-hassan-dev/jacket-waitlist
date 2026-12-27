-- All rules about jackets. Two habits keep them safe when many calls arrive at once:
--   1. Lock the drop row first, then the offer. Always in that order, so two calls never wait on each other.
--   2. Use clock_timestamp(), not now(). now() is when the transaction started, before it waited for a lock.
-- "security definer" lets these functions write to tables that the server itself can only read.

-- An offer only moves forward: preparing, open, closing, then paid or expired for good.
create function public.check_offer_move() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status <> old.status and (old.status, new.status) not in (
    ('preparing', 'open'), ('open', 'closing'), ('open', 'paid'), ('closing', 'paid'), ('closing', 'expired'),
    ('preparing', 'expired') -- only when starting over: the link was never saved or shown
  ) then
    raise exception 'offer % cannot move from % to %', old.id, old.status, new.status;
  end if;
  return new;
end $$;

create trigger check_offer_move before update on public.offers
  for each row execute function public.check_offer_move();

-- Internal helper: gives every free jacket to the next person in line. The caller must hold the drop lock.
create function public.offer_free_units(p_drop_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_unit_id uuid;
  v_person_id uuid;
begin
  for v_unit_id in
    select u.id from public.units u
    where u.drop_id = p_drop_id
      and not exists (select 1 from public.offers o where o.unit_id = u.id and o.status <> 'expired')
    order by u.unit_no
  loop
    update public.waitlist set status = 'offered'
    where id = (
      select w.id from public.waitlist w
      where w.drop_id = p_drop_id and w.status = 'waiting'
      order by w.position limit 1
    )
    returning id into v_person_id;
    exit when not found; -- nobody is waiting any more
    insert into public.offers (drop_id, unit_id, waitlist_id) values (p_drop_id, v_unit_id, v_person_id);
  end loop;
end $$;

-- "Start over": makes a new drop with a new line of people. If the shop already has an open drop, for
-- example because the button was clicked twice, it returns that one and changes nothing.
create function public.start_drop(
  p_name text, p_price_cents integer, p_currency text, p_people jsonb, p_shop text default 'main'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_drop_id uuid;
begin
  -- An offer with an alert cannot be paid any more, so it does not block a new start.
  if exists (
    select 1 from public.offers o join public.drops d on d.id = o.drop_id
    where d.shop = p_shop and d.closed_at is not null
      and o.status in ('preparing', 'open', 'closing') and o.alert is null
  ) then
    raise exception 'the old drop still has a live link';
  end if;

  insert into public.drops (shop, name, price_cents, currency)
  values (p_shop, p_name, p_price_cents, p_currency)
  on conflict (shop) where closed_at is null do nothing
  returning id into v_drop_id;
  if not found then
    select id into v_drop_id from public.drops where shop = p_shop and closed_at is null;
    return v_drop_id;
  end if;

  insert into public.waitlist (drop_id, position, name, email)
  select v_drop_id, line.position, line.person ->> 'name', line.person ->> 'email'
  from jsonb_array_elements(p_people) with ordinality as line (person, position);
  return v_drop_id;
end $$;

-- "3 jackets came back": adds jackets 1 to 3 and offers them to the first people in line.
create function public.restock(p_drop_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.drops where id = p_drop_id and closed_at is null for update;
  if not found then raise exception 'this drop is closed or does not exist'; end if;
  insert into public.units (drop_id, unit_no) select p_drop_id, generate_series(1, 3) on conflict do nothing;
  perform public.offer_free_units(p_drop_id);
end $$;

-- Hands out the offers that need a payment link. link_requested_at and attempt are saved before we call
-- Stripe, so a retry sends the same request and gets the same session. After 5 minutes it is a new attempt.
create function public.take_link_requests(p_drop_id uuid default null)
returns table (
  offer_id uuid, token text, attempt integer, link_requested_at timestamptz,
  price_cents integer, currency text, drop_name text, email text
)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_drop_ids uuid[];
  v_now timestamptz;
begin
  v_drop_ids := array(
    select d.id from public.drops d
    where (p_drop_id is null or d.id = p_drop_id)
      and exists (select 1 from public.offers o where o.drop_id = d.id and o.status = 'preparing')
    order by d.id for update
  );
  v_now := clock_timestamp();
  update public.offers o
  set attempt = o.attempt + 1, link_requested_at = v_now
  where o.drop_id = any (v_drop_ids) and o.status = 'preparing'
    and (o.link_requested_at is null or o.link_requested_at < v_now - interval '5 minutes');

  return query
    select o.id, o.token, o.attempt, o.link_requested_at, d.price_cents, d.currency, d.name, w.email
    from public.offers o
    join public.drops d on d.id = o.drop_id
    join public.waitlist w on w.id = o.waitlist_id
    where o.drop_id = any (v_drop_ids) and o.status = 'preparing';
end $$;

-- The payment link exists: start the 30 minutes and write the message. Returns false if it is too late
-- for this link, and then the next check makes a new one.
create function public.save_link(
  p_offer_id uuid, p_attempt integer, p_session_id text, p_session_url text, p_site_url text
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz;
begin
  perform 1 from public.drops where id = (select drop_id from public.offers where id = p_offer_id) for update;
  v_now := clock_timestamp();
  update public.offers
  set status = 'open', stripe_session_id = p_session_id, stripe_session_url = p_session_url,
      hold_until = v_now + interval '30 minutes', alert = null
  where id = p_offer_id and status = 'preparing' and attempt = p_attempt
    -- Stripe shuts the page by itself 40 minutes after link_requested_at. The 30 minutes must fit in that.
    and v_now + interval '30 minutes' <= link_requested_at + interval '40 minutes';
  if not found then return false; end if;

  insert into public.messages (offer_id, body, link)
  select o.id,
    format('Hi %s, a jacket came back and it is yours for 30 minutes. Pay here before the time runs out.', w.name),
    p_site_url || '/claim/' || o.token
  from public.offers o join public.waitlist w on w.id = o.waitlist_id
  where o.id = p_offer_id;
  return true;
end $$;

-- Moves offers whose time is up to "closing" and returns them, plus any still stuck in "closing".
-- An offer with an alert is left alone until a person has looked at it.
create function public.take_due_offers(p_drop_id uuid default null)
returns table (offer_id uuid, stripe_session_id text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_drop_ids uuid[];
begin
  v_drop_ids := array(
    select d.id from public.drops d
    where (p_drop_id is null or d.id = p_drop_id)
      and exists (
        select 1 from public.offers o
        where o.drop_id = d.id and o.alert is null
          and (o.status = 'closing' or (o.status = 'open' and o.hold_until <= clock_timestamp()))
      )
    order by d.id for update
  );
  update public.offers o set status = 'closing'
  where o.drop_id = any (v_drop_ids) and o.status = 'open' and o.alert is null
    and o.hold_until <= clock_timestamp();

  return query
    select o.id, o.stripe_session_id from public.offers o
    where o.drop_id = any (v_drop_ids) and o.status = 'closing' and o.alert is null;
end $$;

-- Call this only after Stripe said the session is dead. Marks the offer expired and gives the jacket to
-- the next person, in one transaction. Calling it twice does nothing the second time.
create function public.release_offer(p_offer_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_drop public.drops;
  v_person_id uuid;
begin
  select * into v_drop from public.drops
  where id = (select drop_id from public.offers where id = p_offer_id) for update;

  update public.offers set status = 'expired'
  where id = p_offer_id and status = 'closing'
  returning waitlist_id into v_person_id;
  if not found then return false; end if;

  update public.waitlist set status = 'missed' where id = v_person_id;
  if v_drop.closed_at is null then perform public.offer_free_units(v_drop.id); end if;
  return true;
end $$;

-- "End this hold now": the time is up from this moment. The normal check does the rest.
create function public.end_hold(p_offer_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.drops where id = (select drop_id from public.offers where id = p_offer_id) for update;
  update public.offers set hold_until = clock_timestamp() where id = p_offer_id and status = 'open';
  return found;
end $$;

-- Stripe said no for good, so trying again every minute will not help. The jacket stays held, which is
-- safe, and the shop sees why. "Start over" still works.
create function public.raise_alert(p_offer_id uuid, p_alert text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.drops where id = (select drop_id from public.offers where id = p_offer_id) for update;
  update public.offers set alert = p_alert
  where id = p_offer_id and status in ('preparing', 'open', 'closing');
end $$;

-- The first half of "Start over": no new offers, and every live link goes to "closing" so the normal
-- check asks Stripe to shut it. An offer still "preparing" has no link anybody could have seen.
create function public.close_drop(p_drop_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.drops set closed_at = coalesce(closed_at, clock_timestamp()) where id = p_drop_id;
  update public.waitlist set status = 'missed'
  where id in (select waitlist_id from public.offers where drop_id = p_drop_id and status = 'preparing');
  update public.offers set status = 'expired' where drop_id = p_drop_id and status = 'preparing';
  update public.offers set status = 'closing' where drop_id = p_drop_id and status = 'open' and alert is null;
end $$;

-- Records one payment, in one transaction. If anything fails, nothing is saved, not even the event id,
-- so Stripe's next try starts clean. A repeated event only raises times_received.
create function public.record_payment(
  p_session_id text, p_offer_id text, p_payment_status text, p_payment_intent_id text,
  p_amount_total bigint, p_currency text,
  p_event_id text default null, p_event_type text default null, p_payload jsonb default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_drop public.drops;
  v_offer public.offers;
  v_outcome text;
begin
  if p_event_id is not null then
    insert into public.stripe_events (id, type, payload, outcome)
    values (p_event_id, p_event_type, p_payload, 'working') on conflict (id) do nothing;
    if not found then
      update public.stripe_events set times_received = times_received + 1
      where id = p_event_id returning outcome into v_outcome;
      return v_outcome;
    end if;
  end if;

  select * into v_drop from public.drops
  where id = (select drop_id from public.offers where stripe_session_id = p_session_id) for update;
  select * into v_offer from public.offers where stripe_session_id = p_session_id for update;

  if v_offer.id is null then
    v_outcome := 'ignored_unknown_session';
  elsif v_offer.id::text is distinct from p_offer_id then
    v_outcome := 'ignored_wrong_offer';
  elsif p_payment_status is distinct from 'paid' then
    v_outcome := 'ignored_not_paid';
  elsif v_offer.status = 'paid' then
    v_outcome := 'already_sold';
  elsif v_offer.status = 'expired' then
    -- Should be impossible, because the jacket only moves on after Stripe shut the page.
    v_outcome := 'refund';
    update public.offers
    set alert = 'Paid after the hold expired. The server must refund this payment.',
        charged_cents = p_amount_total, charged_currency = p_currency
    where id = v_offer.id;
  elsif p_amount_total is distinct from v_drop.price_cents or lower(p_currency) is distinct from v_drop.currency then
    v_outcome := 'wrong_amount';
    update public.offers
    set alert = format('Stripe charged %s %s, expected %s %s.', p_amount_total, p_currency, v_drop.price_cents, v_drop.currency),
        charged_cents = p_amount_total, charged_currency = p_currency
    where id = v_offer.id;
  else
    v_outcome := 'sold';
    update public.offers
    set status = 'paid', paid_at = clock_timestamp(), stripe_payment_intent_id = p_payment_intent_id,
        charged_cents = p_amount_total, charged_currency = p_currency, alert = null
    where id = v_offer.id;
    update public.waitlist set status = 'purchased' where id = v_offer.waitlist_id;
  end if;

  update public.stripe_events set outcome = v_outcome where id = p_event_id;
  return v_outcome;
end $$;

-- Writes down a Stripe message that is not a payment for us, so nothing is ignored in silence.
create function public.log_event(p_event_id text, p_type text, p_outcome text) returns void
language sql security definer set search_path = '' as $$
  insert into public.stripe_events (id, type, outcome) values (p_event_id, p_type, p_outcome)
  on conflict (id) do update set times_received = public.stripe_events.times_received + 1;
$$;

-- Postgres lets everybody call a new function, so take that away first. Then name what the server needs.
revoke execute on all functions in schema public from public, anon, authenticated, service_role;
grant execute on function
  public.start_drop(text, integer, text, jsonb, text),
  public.restock(uuid),
  public.take_link_requests(uuid),
  public.save_link(uuid, integer, text, text, text),
  public.take_due_offers(uuid),
  public.release_offer(uuid),
  public.end_hold(uuid),
  public.close_drop(uuid),
  public.raise_alert(uuid, text),
  public.record_payment(text, text, text, text, bigint, text, text, text, jsonb),
  public.log_event(text, text, text)
to service_role;
