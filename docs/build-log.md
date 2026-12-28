# Build log

All times are Pakistan time (UTC+5), taken from the `date` command when the line was written.
The five lines from 19:41 to 20:11 were written at 20:12, with the times from git, Stripe and the terminal.

| Time | What |
| --- | --- |
| 2026-12-27 18:29 | Start. Checking the machine (step 0). |
| 2026-12-27 18:33 | Step 0 checks done. Docker started, repo created. Stripe CLI is not installed yet. |
| 2026-12-27 18:38 | Stage 1 plan ready, waiting at gate 1. The first folder's path was too long for Windows to start the build tools, so the project needs a shorter one. |
| 2026-12-27 18:49 | Gate 1 ok. Project copied to a shorter folder. Stage 1 starts. |
| 2026-12-27 19:01 | Stage 1 tests written first. 17 of 17 fail because the tables and functions do not exist yet. |
| 2026-12-27 19:07 | Stage 1 done. 18 of 18 tests pass on a fresh database. Waiting at gate 2. |
| 2026-12-27 19:15 | Gate 2 ok. Stage 2 starts. Waiting for: Stripe CLI login (not saved on this computer), STRIPE_SECRET_KEY, Wrangler login. Building the other parts meanwhile. |
| 2026-12-27 19:18 | Stage 2 code done. 31 of 31 tests pass. Real Stripe is not tried yet, still waiting for the login and key. |
| 2026-12-27 19:19 | Stage 3 pages written, not tried with real Stripe yet. Stage 4 attack review starts meanwhile. |
| 2026-12-27 19:30 | 34 of 34 tests pass, CI is green, repo is public, cloud database created but empty. Pages checked in a browser with the fake Stripe. Blocked until Ali adds the Stripe test key and allows the Wrangler login: real Stripe session, deploy, webhook. The attack review is still running. |
| 2026-12-27 19:37 | Stage 4: a fresh reviewer found 6 real problems, each with a failing test. Worker deployed, not set up yet. Fixing starts. |
| 2026-12-27 19:41 | The Stripe test key is in. First real test session made: only the card is offered. |
| 2026-12-27 20:01 | All 6 findings fixed. 41 of 41 tests pass. |
| 2026-12-27 20:03 | Migrations applied to the cloud database, test webhook made, secrets set, Worker deployed. |
| 2026-12-27 20:10 | Whole flow with real Stripe in test mode, on the local app: 3 people paid, 1 hold ended without paying and the next person got the link. Stripe's records: 3 payments, 0 refunds. The last sale's message was cut off on purpose and the app still found the payment. |
| 2026-12-27 20:11 | Live: the minute check runs, a real Stripe message is accepted, a forged one is refused. The shop's view on the live site is not tried yet, because it needs Ali's login. |
| 2026-12-27 20:15 | A fresh clone works from the README alone: 41 of 41 tests, types, lint, and real Stripe links. The build is done. Next: Ali's own checks and reading. |
| 2026-12-27 21:17 | The hand checks, done by the AI in a browser on the local app with real Stripe test payments, 21:07 to 21:15. Details below. Not done on the live site: payments and the "20 more times" button. |
| 2026-12-27 21:26 | Ali paid once on the live site at 21:22 and pressed "20 more times" three times. The live records show 1 sale and the message received 61 times. Stripe shows 7 payments today and 0 refunds. |
| 2026-12-28 10:03 | The next morning: QA, security, performance and edge case tests, done by the AI on the local app. Two small mistakes found and fixed (13 and 14 in the mistakes log), 11 tests added, 52 of 52 pass. Details at the end. |

## Hand checks

Done by the AI, because Ali asked for it. Same code as the live site, real Stripe in test mode.

| Check | What happened |
| --- | --- |
| 1. Declined card, then a good card | Declined: nothing sold, nobody charged. Good card on the same page: one sale, one charge. Stripe's message got lost on a slow connection, so the page said "Confirming your payment" until the minute check found the payment. Nothing runs that check by itself locally, so it was started by hand. |
| 2. The same link in two tabs, pay in both | One charge. Both tabs then said "The jacket is yours". |
| 3. Card filled in, hold ended, then pay | Stripe refused. Person 3 was not charged, and person 4 got the link with a new 30 minutes. |
| 4. Person 4 pays | 3 of 3 sold, 3 people charged. |
| 5. Stripe's last message 20 more times | "Received 21 times, sold once." |
| 6. Resend from the Stripe CLI | 4 resends, messages went from 23 to 27, still 3 sold. The lost message from check 1 was one of them. |
| 7. Compare with Stripe | 6 successful payments today: 3 from the first run at 20:05 to 20:10 and 3 from these checks. No refunds, never two payments for one offer. |

## Tests on 28 December

Done by the AI on the local app, 09:49 to 10:03. The live site was only read, never loaded with traffic.

| What | Result |
| --- | --- |
| Security: a stranger with the live database's public keys | All 6 tables and all 4 functions tried were refused. |
| Security: secrets, libraries | No secret in the full git history. No known holes in the libraries. |
| Security: forged, changed and 10 minute old Stripe messages | All refused with 400. |
| Security: 100 wrong passwords | All refused, but nothing slows a guesser down. The live password is 24 random characters. |
| Speed: 200 people on the private link at once, local | 853 answers a second, 95% under 472 ms, no errors. |
| Speed: the same Stripe message 500 times at once, local | 500 accepted, 1 jacket sold. |
| Speed: the live site, 30 reads | No errors, middle answer 280 ms from Pakistan. Computing time 1 to 5 ms in the 11 requests we could watch (the free plan allows 10). |
| Real Stripe: the hold ends while the bank's confirmation window is open | The buyer approved too late. Stripe cancelled the payment, $0 taken, and the next person kept the jacket. |
| Real Stripe: a normal payment with the bank's confirmation | One charge, one sale, found by the minute check. |
