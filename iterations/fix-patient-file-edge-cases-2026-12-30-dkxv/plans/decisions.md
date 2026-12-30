# fix-patient-file-edge-cases-2026-12-30-dkxv — decisions

| # | Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- | --- |
| **PF1** | Baseline and what is in | build on an earlier iteration · from scratch | From scratch; the eleven bugs of the bug list's iteration 10, nothing else | 2026-12-30 | Claude (user's go for every normal step, 2026-12-30) | RED |
| **PF2** | Push policy and branch | push during the build · once after the freeze | `fix/patient-file-edge-cases`; commits stay local, one push after the freeze, then PR and merge on green — the server first | 2026-12-30 | the user, 2026-12-30 | RED |
| **PF3** | 62: where a file is reset | each box on its own · the whole file at once | The whole file: another patient mounts a new body, so a box added later is safe too | 2026-12-30 | Claude | SCOPE |
| **PF4** | 63: an Age box filled from a real birth date and not typed in | save the age · change nothing | Nothing changes: 38 worked out from 12 March 1988 must not become an approximate date | 2026-12-30 | Claude | SCOPE |
| **PF5** | 63: the Birth date box of a patient with only an age | fill the estimated date · leave empty and keep the age | Empty, and the age stays until a date is picked: the estimated date is not a real birthday | 2026-12-30 | Claude | SCOPE |
| **PF6** | 64: Repeat and kits on typed lines | ask · Undo · add after them | Add after them, as '+ Add' does; a typed advice stays, an empty one is filled | 2026-12-30 | Claude | SCOPE |
| **PF7** | 65: which plan line holds its treatment | a second copy of the rule · one shared rule | One rule for the plan page and the check-in, so they cannot differ again | 2026-12-30 | Claude | SCOPE |
| **PF8** | 66: how far the spelling list goes | brand names too · generic names | Generic names and their spellings; brands stay out, as agreed for the composer | 2026-12-30 | Claude | SCOPE |
| **PF9** | 67: when Retry shows | always · only where it can help | Only for a failure that can pass (no connection, a busy server); a refused file says why and offers Remove | 2026-12-30 | Claude | SCOPE |
| **PF10** | 68: the page behind a form | Clinical notes always · the first the person may see | The asked page when they may see it, else the first they may; a form is never closed because of the page behind it | 2026-12-30 | Claude | SCOPE |
| **PF11** | 69: 'Not asked yet' against 'none' | words only · store that somebody asked | Store it: an empty list cannot say which of the two it means, and a doctor acts on the difference. One new yes/no field on the patient, old patients start at no | 2026-12-30 | Claude | SCOPE |
| **PF12** | 69: who may write an allergy | a new permission · who may edit a patient | Who may edit a patient, as decided in launch D83 (3); in Rx check too | 2026-12-30 | Claude | SCOPE |
| **PF13** | 70: a draft's paper | mark it only · no Print and mark it | No Print on a draft (D31: approving makes it printable); the preview stays and says DRAFT, so the browser's own print does too | 2026-12-30 | Claude | SCOPE |
| **PF14** | 71: who keeps the short side panel | Accountant and Marketing · the Accountant | A member who reads the bills alone (Q-F1, A-F14). Marketing reads the person, without visit or dues, as D83 (3) gives them the name and the contact | 2026-12-30 | Claude | SCOPE |
| **PF15** | 72: words, or say another branch has a due | say a due exists elsewhere · words only | Words only: telling staff of another branch's due would open what the branch rule closes | 2026-12-30 | Claude | SCOPE |
| **PF16** | 72: how the screen knows it sees every branch | guess from the role · the server says so | The server says whether the total covers every branch, closed ones too | 2026-12-30 | Claude | SCOPE |
| **PF17** | Route review | — | Every section of routes-final.md is confirmed under the user's go for all plan approvals | 2026-12-30 | Claude (user's go, 2026-12-30) | RED |
| **PF18** | Approval | — | Approved under the same go | 2026-12-30 | Claude (user's go, 2026-12-30) | RED |
| **PF19** | Questions for the user | — | None: roles (D83), printing (D31), the short panel (Q-F1) and the branch rule (B4) settle the choices that touch money, privacy or old records; nothing here deletes or rewrites a record | 2026-12-30 | Claude | SCOPE |
| **PF20** | 72: the same trap on payments and visits | the bills only · every list of the patient file limited by branch | Every such list: `GET /app/payments` and `GET /app/appointments` answer the flag too, from the same helper, so an empty list reads "at your branch" where it may not be the whole; nothing of another branch is told | 2026-12-30 | Claude | SCOPE |
