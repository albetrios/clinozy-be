# fix-prints-prescriptions-and-bills-2027-01-01-yuhl — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2027-01-01 for this run: never ask, take every decision (the best long-term option) and list it with its
reason; high-impact choices take the safest option that can be undone; it is also the go for every plan approval, review,
commit, push, pull request and merge. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **SB1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — iteration 18 of the bug list is the source, rewritten as `BRIEF.md` | 2027-01-01 | the user | RED |
| **SB2** — Branch | `claude/*` · `fix/prints-prescriptions-and-bills` | **`fix/prints-prescriptions-and-bills`** in both repositories: `claude/*` is refused | 2027-01-01 | standing answer | AMBER |
| **SB3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in first; then the pull request and a squash merge once the required checks are green, this repository first | 2027-01-01 | the user | RED |
| **SB4** — Bug 97: a line whose store medicine was removed since | refuse, as today · drop the line · keep it as an outside medicine | **Keep it as an outside medicine** with its written name, on create and change of prescriptions and kits. An id that is no medicine of the organization at all is still refused. A screen opened before the removal, a draft and a kit then save; nothing the doctor wrote is lost | 2027-01-01 | standing answer | AMBER |
| **SB5** — Bug 97: where the turn happens | only the website · only the server · both | **Both**: the website shows "Outside" before the save (the doctor sees what is saved); the server turns it too, so an older open tab or any other client saves | 2027-01-01 | standing answer | AMBER |
| **SB6** — Bug 210: a used credit's message | the same receipt · none · its own words | **Its own words**: "your credit of ₹500.00 was used on invoice …" — the patient is told the truth and the clinic keeps the record. A receipt with no credit is as today | 2027-01-01 | standing answer | AMBER |
| **SB7** — Messages already written for used credits | rewrite · leave | **Left as they are**: past records are never changed (they only wait in the queue today, none was sent) | 2027-01-01 | standing answer | AMBER |
| **SB8** — Route review | — | **Final** as in [routes-final.md](routes-final.md) | 2027-01-01 | standing answer | AMBER |
| **SB9** — Plan approval | — | **Approved** by the user's go for every plan approval | 2027-01-01 | the user | RED |
| **SB10** — Build order | plan text first, then rows · rows started at once, the plan already decided | **Rows started at once** with the plan above already decided, the plan text written while they run: the same plan, less waiting | 2027-01-01 | standing answer | AMBER |
| **SB11** — Bug 97: approving a draft as it is | approve as saved · turn the line outside first | **Turn the line outside first**: an approved prescription is final and can never be fixed later (the review's finding) | 2027-01-01 | standing answer | AMBER |
| **SB12** — Bug 210: a reversed credit use's Activity line | "Payment reversed" · "Credit use reversed" | **"Credit use reversed"**, apart from any money reversed — no money went back (the review's finding) | 2027-01-01 | standing answer | AMBER |
| **SB13** — Three advisories published that day (glob, js-yaml, tar) | leave for another change · fix here | **Fixed here** in their own commit: the audit gate blocks every change until they are; the glob jump confined to its two parents, as the override rules say | 2027-01-01 | standing answer | AMBER |
| **SB14** — Bug 190: where the follow-up rule lives | the website only · the server too | **The server too**, in the prescriptions' one value check (`checkValues`): a create, a change of either date and the approval of an old draft are a 400 on `follow_up_date`; the same day is allowed. A draft saved before the rule is fixed before it can be approved — nothing stored is changed | 2027-01-01 | standing answer | AMBER |
| **SB15** — Bug 197: the "below what is paid" refusal | keep its words · say money taken in, refunds included | **Money taken in, refunds included**: the check already counts refunds; only the words and the route's description were wrong | 2027-01-01 | standing answer | AMBER |
