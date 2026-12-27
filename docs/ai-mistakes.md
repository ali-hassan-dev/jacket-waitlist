# What the AI got wrong

Only real mistakes, written down when they were caught. Each entry says what the code did, what it
would have done with real money, how it was caught, and the commit that fixed it.

## 1. The race test hardly raced

- **What I wrote:** a test where people pay at a random moment close to the deadline. In fact most of them
  paid well before it, so payment and expiry rarely met.
- **With real money:** nothing by itself, but it gave false comfort. A version that charges too many people
  could have passed.
- **How it was caught:** test 8 runs the buggy version on purpose and expects it to break. It broke only 13
  of 40 rounds, fewer than the test asked for, so the test failed.
- **Fix:** payments now aim at the measured moment of the shutdown, and the test counts the close calls.
  Commit `5f83afc`.

## 2. Starting over left the old sale open

- **What I wrote:** `start_drop` made a new sale without checking that the old one was closed.
- **With real money:** an old browser tab could press "3 jackets came back" for the old sale. Two sales
  would run at once, with up to 6 jackets sold.
- **How it was caught:** the AI read its own SQL again before gate 2. A test written first showed the bug.
- **Fix:** `start_drop` refuses until the old sale is closed, and a closed sale cannot be restocked.
  Commit `e82e5b2`.
