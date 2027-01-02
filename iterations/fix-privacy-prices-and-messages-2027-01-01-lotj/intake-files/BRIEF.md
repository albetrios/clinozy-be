# Brief — Hidden stays hidden, prices the bill really takes, messages that say what is true

Iteration 23 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 98, 104, 110, 112, 113, 126, 161, 164, 178 and 182, by their number there.

## What changes

1. **Bug 126 — Money hidden in the Activity column too.** The patient file opens with amounts hidden; the bill and payment lines of the Activity column show `₹ ••••` until the eye is tapped. One common eye beside the person's name at the top of the Activity column; it and the file's eye are one switch. Hidden again for the next patient. The Leads chat has no eye and shows amounts as today.
2. **Bug 161 — The phone number hidden in the Activity header too,** with the same eye, in the patient file only.
3. **Bug 164 — The file names the person's open lead.** "no lead" only when the person has none.
4. **Bug 104 — A stopped message says so.** A booking message the app stopped at a cancel, a no-show or a move reads "Stopped · visit cancelled" (or missed / moved), with no Retry. The server refuses to send again a message it stopped, or a booking message whose visit is cancelled, missed, deleted or moved since.
5. **Bug 112 — The ready Price message offers only switched-on treatments.** "Explain …" uses the same offering; with nothing that fits, the text has a gap to fill in.
6. **Bug 113 — Times, dates and prices inside an English message are written in English** (11 am, ₹3,500 with the digits 0–9), whatever language the staff screen is in.
7. **Bug 178 — Everybody sees the price the bill takes.** The server sends with each offering the price billed today (per branch and for all branches); the screens show it. The lowest price itself stays hidden.
8. **Bug 182 — Free sessions only where sessions exist.** An Extra sessions offer can name only treatments, packages and laser hair removal; the server refuses the others with a clear text; no "+ 1 free" is shown for a product or a consultation; a bill names no extra-sessions offer on a line that gives no sessions.
9. **Bug 98 — Typed photo details stay** when the photo is read again; the form starts from new only on Reload; Save then says someone else changed it.
10. **Bug 110 — Resume says what is true:** running again, starts on a date, or ended on a date (change the last day to run it again).

## Why

Money and phone numbers show on a desk screen that promises to hide them; a patient is promised a visit, a price or a free session that does not exist; typed words vanish.

## Affected screens, entities and routes

- Screens: Patient file (Overview, Activity column, Photos › Edit details), Leads › chat (Suggest › Price, Offer 2 slots), Offerings (Offerings, Offers, New offer, Edit offering), New invoice (item list)
- Entities: contact activity, offering, offer, invoice (preview), contact (open lead)
- Routes: `POST /app/contacts/{contact_id}/activities/{contact_activity_id}/resend`, `GET /app/offerings`, `GET /app/offerings/{offering_id}`, `POST/PATCH /app/offers`, invoice preview and create

## Rules

- Roles that may not see the lowest price never get it in an answer; offers of one branch count only there; the owner sees the same prices as today.
- A message that truly failed can still be tried again; restoring a cancelled visit and moving a visit still send their new message.
- Free sessions on treatments, packages and LHR work as today; % off, ₹ off and fixed price still work for products; old offers that name a product stay readable and editable (the product can be taken off).
- Bill numbers and times stay readable while amounts are hidden; Call and WhatsApp buttons still work; a role that may not see leads sees no lead details; a lead of another branch stays hidden.
- Chips, buttons and the chat history stay in the staff language; English screens keep "11 AM".
- Pause works as today; "Someone else saved this meanwhile · Reload" still comes on Save; the picture link is still renewed.
- A website that was open before the change keeps working against the new server.

## Acceptance criteria

- [ ] A-1 (126) Open a file with a paid bill: no amount can be read anywhere on the Overview; tap either eye: the Activity column shows the amounts; another patient: hidden again; visit page and Payments behave the same
- [ ] A-2 (161) Open a file: no full number anywhere; the eye shows it; Leads chat unchanged
- [ ] A-3 (164) Patient with an open lead: the line names it; without a lead: "no lead"; lead closed: no wrong text
- [ ] A-4 (104) After a cancel, a no-show and a move the message reads "Stopped", no Retry; resend straight to the server is refused (409); a real failure still shows Not sent · Retry and can be sent again
- [ ] A-5 (112) A switched-off offering is never in the message; "Explain …" uses the same offering; nothing fits → a gap, not another treatment
- [ ] A-6 (113) Arabic screen: Offer 2 slots says 11 am and 4 pm; the price text says ₹3,500 with 0–9; Japanese screen: no 時
- [ ] A-7 (178) Front desk and owner see the same price for an offering whose offer goes under the lowest price; the New invoice item list shows the line's price; "50% off" is not shown when less is given; the lowest price is still not in the front desk's answer
- [ ] A-8 (182) A product cannot be picked for Extra sessions; the server refuses it with a clear text; no "+ 1 free" for a product; the peel still gets 2 sessions
- [ ] A-9 (98) Type a name, a colleague saves the photo, an upload finishes: the text stays; Save shows the "someone else saved" message; Reload shows the colleague's change
- [ ] A-10 (110) An ended offer never says "running"; a later offer says when it starts; status and message agree

## Out of scope

- Showing a running offer's price in the ready Price message (bug 112's wish; the message names what the treatment costs before offers, on purpose). Changing or deleting saved offers, bills or messages. The other bugs of the list.
