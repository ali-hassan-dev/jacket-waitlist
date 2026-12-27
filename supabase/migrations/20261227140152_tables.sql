-- Tables for one jacket sale. The rules that must never break are written as constraints,
-- so a bug in the code gets an error instead of selling a 4th jacket.

-- One sale of jackets. "Start over" closes the old drop and makes a new one. Old rows are never deleted.
create table public.drops (
  id uuid primary key default gen_random_uuid(),
  shop text not null default 'main',
  name text not null,
  price_cents integer not null check (price_cents > 0),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  closed_at timestamptz,
  created_at timestamptz not null default clock_timestamp()
);

-- A shop can never have two open sales, whatever is clicked twice or arrives late. Two sales would be 6 jackets.
create unique index one_open_drop_per_shop on public.drops (shop) where closed_at is null;

-- One row per real jacket. unit_no can only be 1, 2 or 3, so a 4th jacket cannot exist.
create table public.units (
  id uuid primary key default gen_random_uuid(),
  drop_id uuid not null references public.drops (id),
  unit_no smallint not null check (unit_no between 1 and 3),
  unique (drop_id, unit_no),
  unique (drop_id, id)
);

create table public.waitlist (
  id uuid primary key default gen_random_uuid(),
  drop_id uuid not null references public.drops (id),
  position integer not null check (position > 0),
  name text not null,
  email text not null check (email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'),
  status text not null default 'waiting' check (status in ('waiting', 'offered', 'purchased', 'missed')),
  unique (drop_id, position),
  unique (drop_id, id)
);
create unique index one_place_per_email on public.waitlist (drop_id, lower(email));

-- One jacket held for one person.
create table public.offers (
  id uuid primary key default gen_random_uuid(),
  drop_id uuid not null references public.drops (id),
  unit_id uuid not null,
  waitlist_id uuid not null unique, -- one offer per person, ever
  token text not null unique default encode(extensions.gen_random_bytes(32), 'hex'),
  status text not null default 'preparing' check (status in ('preparing', 'open', 'closing', 'paid', 'expired')),
  attempt integer not null default 0,
  link_requested_at timestamptz,
  hold_until timestamptz,
  stripe_session_id text unique,
  stripe_session_url text,
  stripe_payment_intent_id text unique,
  paid_at timestamptz,
  charged_cents bigint, -- what Stripe really charged, also when it did not become a sale
  charged_currency text,
  alert text, -- set when a person has to look at this payment
  created_at timestamptz not null default clock_timestamp(),
  -- The jacket and the person must belong to the same drop as the offer.
  foreign key (drop_id, unit_id) references public.units (drop_id, id),
  foreign key (drop_id, waitlist_id) references public.waitlist (drop_id, id),
  constraint link_exists_once_open check (
    status in ('preparing', 'expired')
    or (stripe_session_id is not null and stripe_session_url is not null and hold_until is not null)
  ),
  constraint paid_means_paid check (
    (status = 'paid') = (paid_at is not null) and (status = 'paid') = (stripe_payment_intent_id is not null)
  )
);
-- One jacket can never have two live or paid offers.
create unique index one_live_offer_per_unit on public.offers (unit_id) where status <> 'expired';
create index offers_by_drop on public.offers (drop_id, status);

-- Every Stripe message we received, once, with how many times it came and what we did with it.
create table public.stripe_events (
  id text primary key,
  type text not null,
  times_received integer not null default 1,
  outcome text not null,
  payload jsonb,
  received_at timestamptz not null default clock_timestamp()
);

-- What we would have emailed. One message per offer.
create table public.messages (
  offer_id uuid primary key references public.offers (id),
  body text not null,
  link text not null,
  created_at timestamptz not null default clock_timestamp()
);

-- Lock everything. Row-level security is on with no policies, so the public roles see nothing.
-- The server may read. It can only write through the functions in the next migration.
alter table public.drops enable row level security;
alter table public.units enable row level security;
alter table public.waitlist enable row level security;
alter table public.offers enable row level security;
alter table public.stripe_events enable row level security;
alter table public.messages enable row level security;

revoke all on public.drops, public.units, public.waitlist, public.offers, public.stripe_events, public.messages
  from public, anon, authenticated, service_role;
grant usage on schema public to service_role;
grant select on public.drops, public.units, public.waitlist, public.offers, public.stripe_events, public.messages
  to service_role;
