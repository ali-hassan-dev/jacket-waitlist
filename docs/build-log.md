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
