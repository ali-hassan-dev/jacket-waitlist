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

Mistakes 6 to 10 were found by a second AI with one job: read the code fresh and break it. It wrote a failing
test for each one (commit `e4033ed`). It could not sell a 4th jacket or charge twice inside one sale.

## 6. Two first clicks on "Start over" could put 6 jackets on sale

- **What I wrote:** a rule that ties each new sale to the one before it. The very first sale has none before it,
  so two slow first clicks could make two open sales, with 3 jackets each.
- **With real money:** up to 6 people charged $120 for 3 jackets, so 3 refunds. Unlikely, but it breaks the main rule.
- **How it was caught:** the reviewer's test charged 6 people.
- **Fix:** the database allows only one open sale per shop, whatever is clicked. Commit `0a02296`.

## 7. The pay button was dead after the browser's Back button

- **What I wrote:** a button that turns itself off after a click and never on again. Going back from Stripe's page
  shows the old page as it was, so it said "Opening Stripe" for ever.
- **With real money:** no wrong charge, but a buyer could lose the jacket while looking at a dead button.
- **How it was caught:** the reviewer tried it in a real browser.
- **Fix:** the page turns the button on again when somebody comes back. Commit `b6cfb4d`.

## 8. A final "no" from Stripe was treated like "Stripe is down"

- **What I wrote:** code that tries again every minute after any error, also when Stripe will never say yes, for
  example for a mistyped email.
- **With real money:** one jacket held for good and never offered to the next person, and nobody told.
- **How it was caught:** the reviewer simulated 12 hours and nothing had changed.
- **Fix:** the shop now sees Stripe's answer next to that person, and a list with a broken email is refused at the
  start. Commit `d9549c5`.

## 9. Somebody who had just paid could be sent to pay again

- **What I wrote:** a pay button that did not ask Stripe first. Paid on the phone, the laptop still said "Pay" until
  Stripe's message arrived.
- **With real money:** no second charge, because Stripe lets a page be paid only once. But it looks like one.
- **How it was caught:** a test by the reviewer.
- **Fix:** the button asks Stripe first and records the payment if there is one. Commit `b6cfb4d`.

## 10. The resend button said "no sale" after a sale

- **What I wrote:** a button that looked only for messages that made a sale. If our own check saw the payment first,
  there was no such message.
- **With real money:** nothing, but the proof on the screen looked broken.
- **How it was caught:** a test by the reviewer.
- **Fix:** it now looks for any message about a sale. Commit `b6cfb4d`.

## 11. On a busy computer the race test hardly raced again

- **What I wrote:** the fix for mistake 1 started every round with a fixed guess of 60 ms. With other work running, almost
  every payment came early: 586 of 600 jackets went to the first person.
- **With real money:** nothing by itself, but again false comfort.
- **How it was caught:** the buggy version broke only 19 of 40 rounds, so test 8 failed.
- **Fix:** all rounds share the measured time. Commit `27b0327`.

## 12. "Cards only" was not only cards

- **What I wrote:** a setting that allows only cards, and I took that as enough. The real payment page also had a box
  to save the card with Link.
- **With real money:** no wrong charge, but not what was asked.
- **How it was caught:** opening a real test payment page instead of trusting the setting.
- **Fix:** Link is turned off. Commit `b6cfb4d`. An Apple Pay button can still show. It pays with a card, and it can
  only be turned off in the Stripe dashboard.

## 13. A broken login request looked like our own crash

- **What I wrote:** a login that trusted the request to be well formed. An empty or broken one got a 500, which means
  "the server failed", instead of a plain refusal. The shop's "End this hold now" did the same with a made-up id.
- **With real money:** nothing. Nobody got in and nothing changed, but false alarms hide real ones.
- **How it was caught:** sending rubbish to the live login on 28 December, then a test that failed first.
- **Fix:** both now refuse with a 4xx answer. Commit `133c565`.

## 14. The countdown could start at 30:01

- **What I wrote:** a countdown that rounds up. When the database's clock was a few milliseconds ahead, the page showed one
  second more than the rule allows.
- **With real money:** nothing, Stripe decides and not the page. But a page should never promise time that is not there.
- **How it was caught:** looking at the shop's view in a browser.
- **Fix:** it rounds down. Commit `133c565`.
