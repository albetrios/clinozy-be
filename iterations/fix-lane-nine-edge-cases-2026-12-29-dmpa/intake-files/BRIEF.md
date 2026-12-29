# Brief — Lane nine (Login and account): ten edge-case bugs in signing in, two-step login, first setup and the profile

## What changes

Ten bugs from "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", by their number there.

- **39 — Quick reloads never sign anyone out.** Several renewals sent with the same cookie within a minute are one browser on a slow connection, not a thief. Every one is accepted and leads to the same session; other devices are untouched.
- **40 — A wrong two-step code says what to do next.** The screen says “Wrong code. Please sign in again” and goes back to the start of the sign-in, instead of asking for another code that can never work. The server does not change.
- **43 — The recovery codes cannot be closed by mistake.** Until the person says the codes are saved, Esc, ×, the backdrop and the browser's Back keep the screen open, and it says why.
- **44 — A safety check that cannot load says so.** When an ad blocker or a firewall stops it, the button stops at once with a message, and pressing again tries again.
- **45 — A name of only spaces is no name.** The form says the name is required; the server refuses it too.
- **46 — A clinic name that is too long is said where it is typed.** The welcome screen names the limit of 100 characters and never shows computer text.
- **47 — No internet is said in plain words.** The browser's own words ("Failed to fetch", "signal is aborted without reason") are never shown.
- **48 — Two tabs make one clinic.** The second tab finds the clinic the first one made, and opens it.
- **49 — A refused sign-in speaks the chosen language.** The sign-in page tells the server its language, and says the refusals it knows in its own words.
- **99 — A job title that is too long says so.** The message shows under the box.

## Why

People are signed out or locked out by mistake, lose their only recovery codes, or press a button that says nothing.

## Affected screens, entities and routes

- Screens: Sign in, Two-step code, the welcome screens, Settings › Profile, Settings › Security, the "verify your email" bar
- Entities: session, two-step sign-in ticket, user
- Routes: `POST /auth/refresh`, `POST /auth/email/login`, every captcha-gated sign-in route, `PATCH /users/me`, `PATCH /users/{user_id}`

## Rules

- A retired cookie is accepted for 60 seconds from the moment it was retired; a repeat never extends it. After that it is a replay, and every session of the person ends, as today.
- A made-up cookie never ends anyone's session, as today.
- A two-step ticket takes one code, right or wrong, as today.
- A first name may be cleared with `null`, never with blanks.
- Permissions, routes and response fields do not change; three refusals gain a machine `reason`.

## Acceptance criteria

- [ ] A-1 Five renewals with one cookie, together or one after another within a minute, all answer 200, and a second device stays signed in.
- [ ] A-2 Whichever of those answers the browser keeps, its cookie still renews later.
- [ ] A-3 A cookie retired more than a minute ago ends every session of the person; a made-up one ends none.
- [ ] A-4 A wrong app code or a wrong recovery code goes back to the sign-in page, which says “Wrong code. Please sign in again”; signing in again from there works and still opens the page first asked for.
- [ ] A-5 Too many wrong codes also go back to the sign-in page, which says how long to wait; a code that got no answer keeps the two-step screen, because the ticket may be unspent.
- [ ] A-6 With the recovery codes on screen and not ticked as saved, Esc, ×, the backdrop and Back keep them there and say to save them first; ticked, every exit works.
- [ ] A-7 With the safety check blocked, silent, replaced by an empty file or failing, "Continue with email", "Verify" and "Resend" stop within seconds with a message; once it can load, pressing again works.
- [ ] A-8 A safety check nobody finishes ends with a message too.
- [ ] A-9 A name of only spaces shows "Name is required" and sends nothing; the server answers 400 for a blank `first_name`, and still takes `null`.
- [ ] A-10 A clinic name over 100 characters shows its message at the box and holds Continue; no screen shows raw validation text.
- [ ] A-11 With no connection, or no answer in time, sign-in, the code, two-step, the welcome screens and the profile say "Can’t reach Clinozy. Check the internet connection and try again."
- [ ] A-12 An answer that is not ours (a gateway's error page) reads in plain words, not as a parsing error.
- [ ] A-13 Finishing the welcome screens in two tabs, one after the other or at once, makes one clinic and both tabs open it.
- [ ] A-14 In Hindi and in Spanish a wrong email code, a wrong two-step code, a missing safety check and too many tries read in that language.
- [ ] A-15 A job title over 80 characters shows its message under the box, in the chosen language.

## Out of scope

- Every bug of the other lanes.
- A renewal whose answer was lost and that is tried again after more than a minute: it stays a replay, because accepting it would hide a stolen cookie.
- New permissions, routes or screens.
