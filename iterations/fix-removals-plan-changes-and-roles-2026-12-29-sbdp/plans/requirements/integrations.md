# Integrations requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `integrations.unpaid-plan` | CHANGED | A plan that is not paid can be replaced or dropped; one that is paid never is; never two live plans | `BRIEF.md:15` |
| `integrations.payment-received` | CHANGED | The page can tell a received payment from one still to make | `BRIEF.md:12` |
| `integrations.card-named` | CHANGED | A payment retry names the card it tried | `BRIEF.md:13` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `integrations.unpaid-plan` | refused as "Invalid input"; Cancel does not look whether it was paid | replaced or dropped, after its bill was closed | RP7 – RP9 |
| `integrations.payment-received` | an empty form for a paid bill | "received", nothing to pay | RP11 |
| `integrations.card-named` | the reason alone | the reason and the card | bug 38 |
