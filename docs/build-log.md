# Build log

All times are Pakistan time (UTC+5), taken from the `date` command when the line was written.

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
