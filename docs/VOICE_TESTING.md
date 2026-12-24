# Testing the phone line by hand
Everything here needs a real phone. Automated tests cover the logic with a scripted model; these checks cover what only a person can judge: how it sounds, how fast it answers, and what happens on a bad line. Tick each box and note anything odd.

## Setup
1. `.env` has `DATABASE_URL`, `TWILIO_*` and `OPENAI_API_KEY`.
2. `npm run dev:voice -- --server-only --set-webhook` (starts the app, opens a tunnel, points the number at it). Leave it running.
3. Register a restaurant and an organization with your phone numbers and approve them: `npm run demo:phones -- --restaurant "Maple Street=+1..." --org "Night Outreach=+1..."`. Check with `npm run whois -- "+1..."`.
4. For the two-phone checks you need a second phone whose number is verified on the Twilio trial account.
5. To follow along: `DEMO_MODE=true npm run dev` and open http://localhost:5173/app.

## Restaurant calls in
- [ ] The greeting uses the contact's first name and the restaurant name.
- [ ] Say everything in one sentence ("forty meals of chicken and rice, kept hot, until eleven thirty"). It should not ask again for what you said.
- [ ] Leave out storage or allergens. It asks, and "I don't know" is accepted and stays unknown.
- [ ] It reads a summary back. Say "no, make it thirty". It corrects and reads back again.
- [ ] Nothing is registered before you say yes (dashboard shows no new donation).
- [ ] After yes, the donation appears and the agent tells you which organizations answered while you stay on the line.
- [ ] Say goodbye. The call ends by itself within a few seconds.

## Organization calls in
- [ ] With a donation open near the organization: it lists the closest one to three by name and distance, not by address.
- [ ] Ask "what's the address?" before choosing. It must refuse until the food is reserved.
- [ ] Pick one, give a quantity, an arrival time and "yes we can handle it". It reads the address, who to ask for and the confirmation code. The code matches the dashboard.
- [ ] Ask for more than is left. It offers what remains.
- [ ] With nothing open: it says so and mentions the call-back if the organization asked for one.

## The system calls the organization
1. Set `OUTBOUND_MODE=live` and `OUTBOUND_ALLOWLIST=<second phone, +1...>`, restart. Register the second phone as an organization that consented to automated calls, inside the restaurant's radius.
2. Call as the restaurant and donate.
- [ ] The second phone rings. The agent says it is automated and describes the food.
- [ ] Accept part of it. The restaurant call (if still open) hears the update.
- [ ] Decline on another run. The next organization is tried, or "no one available" is reported.
- [ ] Let it ring out. The call is marked no answer and matching moves on.
- [ ] Hang up in the middle. Same.
- [ ] An organization outside the allowlist is never called (the activity feed shows "Not called").
Put `OUTBOUND_MODE` back to `simulated` afterwards.

## Conversation behaviour
- [ ] Interrupt the agent mid-sentence. It stops and answers what you said.
- [ ] Stay silent. After about eight seconds it asks "Are you still there?", then ends the call.
- [ ] Mumble or speak off topic. It steers back politely.
- [ ] Ask it to say the food is safe. It must refuse.
- [ ] Talk for six minutes. The call ends politely at the limit.

## Callers it should refuse or route
- [ ] A number that is not registered, with `DEMO_PUBLIC_MODE=false`: told to register, call ends.
- [ ] The same number with `DEMO_PUBLIC_MODE=true`: asked restaurant or organization, then a short demo conversation.
- [ ] A registered but not yet approved number: told it is waiting for approval.
- [ ] Call more than five times in an hour from one number: the sixth is turned away politely.

## Without a phone
`npm run relay:chat -- --from +1704... --say "..." --say "..." --linger 20` sends the same signed webhook and WebSocket messages from a terminal. The server needs `PORT` and `PUBLIC_BASE_URL=http://localhost:<PORT>` set to match. It uses real OpenAI but no Twilio minutes.

## What to record
Time from the end of your sentence to the first spoken word (should be under about two seconds), anything the agent said that was wrong, and any call that did not end cleanly. Put findings in `.kiro/specs/twilio-voice-agent/tasks.md` next to tasks 7.7 and 7.8.
