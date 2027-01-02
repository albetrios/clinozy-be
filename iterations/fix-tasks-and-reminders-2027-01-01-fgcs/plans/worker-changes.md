# fix-tasks-and-reminders-2027-01-01-fgcs — background work

Iteration `fix-tasks-and-reminders-2027-01-01-fgcs` · MODE initial (Baseline `none`, [TR1](decisions.md)) · Intake mode `brief` ·
Intake hash `28c97e97314f` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 4 | 0 |

| # | Change | Background work | When it runs | What it touches | On failure | Who is told | Requirement | Source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WC-1 | CHANGED | the task rules keep an open payment / credit task's words true | each rules run, after closing the gone tasks | Task (title, why) | retried with the run; rewriting the same words twice changes nothing | nobody (the task reads true) | `background.payment-words-follow-bill` | `BRIEF.md:7` |
| WC-2 | CHANGED | the `payment_due` rule counts one debt per bill | each rules run | Task; the WhatsApp reminder of "Let Clinozy handle" | retried with the run; the run lock keeps one step per task | the patient: one reminder per bill | `background.one-reminder-per-bill` | `BRIEF.md:8` |
| WC-3 | CHANGED | the `next_visit` rule skips only a follow-up date still to come | each rules run | Task | retried with the run; one open task per patient | the desk's queue | `background.next-visit-passed-follow-up` | `BRIEF.md:9` |
| WC-4 | CHANGED | re-targeting counts only bookings from today on | each rules run | Lead (`retarget`) | retried with the run; one open lead per patient | nobody (staff send the first message) | `background.retarget-future-bookings` | `BRIEF.md:10` |

## Before → after

| # | Background work | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| WC-1 | open payment / credit task | words | written once at opening | rewritten while open | TR4 |
| WC-2 | `payment_due` occasion | when the debt began | the bill's last change | the bill's creation, or when the bill was last paid in full (kept by the database) | TR15 |
| WC-3 | `next_visit` opens | follow-up date | any date blocks for ever | only a date today or later blocks | TR7 |
| WC-4 | re-target | bookings that block | any scheduled / confirmed, past too | from today on | TR8 |
