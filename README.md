# Jacket waitlist

3 jackets come back and 50 people are waiting. The first 3 in line each get a private link to pay, held for
30 minutes, and if one does not pay, the jacket goes to the next person.

**Live:** https://jacket-waitlist.jacket-waitlist.workers.dev (Stripe test mode, the shop's view needs a password)

![The shop's view](docs/shop.jpg)

Real Stripe test payments. For the third sale we cut Stripe's message off on purpose, and the app found the payment
by asking Stripe.

## Why it cannot sell a 4th jacket or charge twice

Our clock and Stripe's clock are different. If we gave the jacket away the moment our 30 minutes end, the first
person could still have Stripe's page open and pay one second later. So Stripe decides, not our clock:

```mermaid
flowchart LR
  A[30 minutes are over] --> B[Ask Stripe to shut the payment page]
  B -->|shut| C[Jacket goes to the next person]
  B -->|already paid| D[Jacket is sold to this person]
  B -->|no answer| E[Jacket stays held, ask again in a minute]
```

- **One payment page per person, ever.** Stripe can complete a page or shut it, never both.
- **The database refuses the rest.** A jacket number can only be 1, 2 or 3, one jacket cannot have two live
  offers, there is only one open sale, and an offer that is paid or expired can never move again.
- **A payment is one transaction.** The message id and the sale are saved together or not at all. The same message
  20 times is one sale. If the database fails, Stripe gets a 500 and tries again.
- **A lost message is not a lost sale.** Every minute we ask Stripe about the open pages.

**The one choice to know about:** if Stripe accepts the payment before the page is shut, that person gets the
jacket, even if the clock just hit 30:00. The next person may wait up to about a minute longer.

## How it was tested

52 automatic tests against a real Postgres. The race numbers are from [this CI run](https://github.com/ali-hassan-dev/jacket-waitlist/actions/runs/52126964776):

- **The race:** 200 rounds, each with 9 people and 3 jackets, everybody paying around the moment their time ends.
  144 payments came within 5 ms of the shutdown. No 4th sale, no double charge, nobody charged without a jacket.
- **The same race with the simple version,** where our own clock decides: 31 of 40 rounds went wrong, with up to 8 people
  charged for 3 jackets. This shows the test can catch the bug.
- **Also:** the same message 20 times at once, lost messages, Stripe down, a crash halfway, a wrong amount.

Then with real Stripe in test mode: 3 people paid, 1 ran out of time and the next person got the link. Stripe's own
records show 3 payments and 0 refunds. On the live site, one paid jacket's message arrived 61 times and made one sale.
We also ended a hold while the bank's confirmation window was open: Stripe cancelled the payment and took nothing.

## What the AI got wrong

14 real mistakes, all in [the log](docs/ai-mistakes.md). The worst ones:

- **Up to 6 jackets on sale, twice.** An old browser tab could reopen a finished sale ([e82e5b2](https://github.com/ali-hassan-dev/jacket-waitlist/commit/e82e5b2)), and two slow
  first clicks on "Start over" could open two sales ([0a02296](https://github.com/ali-hassan-dev/jacket-waitlist/commit/0a02296)). Now the database allows one open sale.
- **A dead pay button** after the browser's Back button, so a buyer could lose the jacket ([b6cfb4d](https://github.com/ali-hassan-dev/jacket-waitlist/commit/b6cfb4d)).
- **A race test that hardly raced,** so it proved less than it seemed ([5f83afc](https://github.com/ali-hassan-dev/jacket-waitlist/commit/5f83afc), [27b0327](https://github.com/ali-hassan-dev/jacket-waitlist/commit/27b0327)).

A second AI, told only to break the app, found five of them.

## How long it took

1 hour 46 minutes: from 18:29 to 20:15 Pakistan time on 27 December 2026. This includes waiting for logins and keys.
Every step is in the [build log](docs/build-log.md).

## Run it

You need Node 26, pnpm, Docker and the Stripe CLI logged in to a test account.

```sh
pnpm install
pnpm db          # starts a small local Supabase in Docker
pnpm settings    # writes .dev.vars. Add your STRIPE_SECRET_KEY (sk_test_...) to it, then run this again
pnpm dev         # http://localhost:5173, the password is ADMIN_PASSWORD in .dev.vars
stripe listen --forward-to localhost:5173/api/stripe/webhook   # in a second terminal
```

`pnpm test` runs everything against the local database with a fake Stripe, so it needs no key. Locally nothing
calls the every-minute check by itself. The buttons run it, or open `http://localhost:5173/cdn-cgi/handler/scheduled`.

## Left out on purpose

- **Real email.** The shop's view shows the messages we would send.
- **Stripe Connect.** All money goes to one test account.
- **More than one item per person.**
- **A limit on password guesses.** The password is long and random instead.
- **Very long lines.** The rules hold for any length, but the shop's view shows the first 1,000 people.

Where to look: the rules are in [`supabase/migrations`](supabase/migrations), the talk with Stripe in
[`src/server/settle.ts`](src/server/settle.ts), the routes in [`src/server/app.ts`](src/server/app.ts), and the
race in [`tests/race.test.ts`](tests/race.test.ts).
