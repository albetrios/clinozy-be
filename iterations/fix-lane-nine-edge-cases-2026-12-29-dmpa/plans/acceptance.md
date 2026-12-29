# fix-lane-nine-edge-cases-2026-12-29-dmpa — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Five renewals with one cookie, together or one after another within a minute, all answer 200, and a second device stays signed in. | `BRIEF.md:38` | — | — |
| A-2 Whichever of those answers the browser keeps, its cookie still renews later. | `BRIEF.md:39` | — | — |
| A-3 A cookie retired more than a minute ago ends every session of the person; a made-up one ends none. | `BRIEF.md:40` | — | — |
| A-4 A wrong app code or a wrong recovery code goes back to the sign-in page, which says “Wrong code. Please sign in again”; signing in again from there works and still opens the page first asked for. | `BRIEF.md:41` | — | — |
| A-5 Too many wrong codes also go back to the sign-in page, which says how long to wait; a code that got no answer keeps the two-step screen, because the ticket may be unspent. | `BRIEF.md:42` | — | — |
| A-6 With the recovery codes on screen and not ticked as saved, Esc, ×, the backdrop and Back keep them there and say to save them first; ticked, every exit works. | `BRIEF.md:43` | — | — |
| A-7 With the safety check blocked, silent, replaced by an empty file or failing, "Continue with email", "Verify" and "Resend" stop within seconds with a message; once it can load, pressing again works. | `BRIEF.md:44` | — | — |
| A-8 A safety check nobody finishes ends with a message too. | `BRIEF.md:45` | — | — |
| A-9 A name of only spaces shows "Name is required" and sends nothing; the server answers 400 for a blank `first_name`, and still takes `null`. | `BRIEF.md:46` | — | — |
| A-10 A clinic name over 100 characters shows its message at the box and holds Continue; no screen shows raw validation text. | `BRIEF.md:47` | — | — |
| A-11 With no connection, or no answer in time, sign-in, the code, two-step, the welcome screens and the profile say "Can’t reach Clinozy. Check the internet connection and try again." | `BRIEF.md:48` | — | — |
| A-12 An answer that is not ours (a gateway's error page) reads in plain words, not as a parsing error. | `BRIEF.md:49` | — | — |
| A-13 Finishing the welcome screens in two tabs, one after the other or at once, makes one clinic and both tabs open it. | `BRIEF.md:50` | — | — |
| A-14 In Hindi and in Spanish a wrong email code, a wrong two-step code, a missing safety check and too many tries read in that language. | `BRIEF.md:51` | — | — |
| A-15 A job title over 80 characters shows its message under the box, in the chosen language. | `BRIEF.md:52` | — | — |
