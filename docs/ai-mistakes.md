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

## 3. The shop's view went blank

- **What I wrote:** a page that expected one offer per person. The database sends a list with one offer in it,
  so the page crashed as soon as people were in line. My test only checked that the route answered 200.
- **With real money:** no wrong charge, but the shop could not see who paid or which jackets were sold.
- **How it was caught:** opening the page in a browser. Then a test that checks the content, failing first.
- **Fix:** the server now returns one offer per person, and the test checks names, jackets and links.
  Commit `6f0a0d4`.

## 4. A test compared two clocks

- **What I wrote:** a test that set a hold's end time with the database's clock and at once compared it with
  the server's clock. They differ by a few milliseconds, so the test failed now and then.
- **With real money:** nothing. The page's clock only decides what is shown. Stripe decides who gets the jacket.
- **How it was caught:** the test failed once while I was checking mistake 3.
- **Fix:** the test now ends the hold one second in the past. Commit `6f0a0d4`.

## 5. The resend button could pick a message from another sale

- **What I wrote:** "Send Stripe's last message 20 more times" took the newest sale message in the whole
  database, not one from the sale on screen.
- **With real money:** no wrong charge, because a repeated message never sells anything. But the proof on the
  screen could have been about another sale.
- **How it was caught:** a new test for the button failed when other tests ran beside it.
- **Fix:** the button looks only at sessions paid in this sale. Commit `e1cecf7`.
