# fix-medicine-stock-returns-2026-12-29-kqul — limit check

What could still go wrong after each fix, written before any code. Every line is fixed and tested, or was answered by the
user ([MS4–MS6, MS18–MS20](decisions.md)).

| Bug | Situation | What happens after the fix | Acceptance |
| --- | --- | --- | --- |
| 6 | Two people return the same batch in the same instant | The stock is taken in one guarded step: together never more than the batch holds; the second is refused | A-3 |
| 6 | The supplier's price changes while the form is open | Refused as changed, Reload (MS9) | A-3 |
| 6 | Double click, retry after no answer | One save at a time; the retry carries the same key and saves nothing twice | A-3 |
| 6 | No price anywhere | The form asks (MS8) | A-4 |
| 6 | An old page still open after the update | The server prices it by the same rule | A-1 |
| 6 | Past ₹0 credits | Stay (MS4) | — |
| 7 | The next order is switched to "GST on top" after its rate was filled in | A filled-in rate follows the switch; a typed one stays | A-6 |
| 7 | A price that is not a whole paisa | Whole paise (MS5) | — |
| 7 | Free packs | As today (MS6) | — |
| 7 | Old batches, old supplier prices, a new medicine typed on an order | Corrected by the migration (MS13) | A-9 |
| 7 | The old release still writing during the update | Completed by a trigger (MS14) | A-9 |
| 7 | A medicine form left open over the update | Its save is refused as changed, so it cannot put the old rate back | A-9 |
| 7 | Two orders of one medicine received at the same time | Each writes its own full cost; the later one is the supplier's price | A-5 |
| 8 | The extra item is a medicine of the order whose percent was changed on the line | The line's percent (MS10) | A-10 |
| 8 | The extra item is new to the store | Its percent can be picked in the form | A-11 |
| 8 | An old page still open | The server applies the order's choice (MS10) | A-10 |
| 9 | A line removed, a rate or a count changed, the supplier or the note changed | Refused as changed; Reload keeps batch and expiry of medicines still there | A-12, A-13 |
| 9 | The same medicine twice on the order | Kept only where the line is surely the same one, never on the wrong line | A-13 |
| 9 | Changed again after Reload | Refused again, Reload again | A-12 |
| 9 | Received or cancelled meanwhile; two people receive at once; double click | One receipt only; the other is told, and sees the order as it is | A-14 |
| 9 | Reload without internet | Says so, and keeps what was typed | A-12 |
| 10 | Units per pack changed after the credit | The credit keeps its own (MS12) | A-15 |
| 10 | Exactly whole packs, or less than one pack | "3 packs", "4 loose" | A-15, A-16 |
| all | Other roles and branches | No permission changes; the store is one per clinic; proven with a pharmacist and with a member who may not edit | A-14 |

## Found by the reviews

| Bug | Situation | What happens | Test |
| --- | --- | --- | --- |
| 6 | Half a paisa rounded differently by the form and the server: refused for ever | One rule on both sides | "tablets add up …", the form's own table |
| 6, 7 | A whole order sent back in tablets | Exact (MS18) | the same |
| 7 | A typed medicine whose line never came, or whose order was saved again | Its price is corrected too | A-9 |
| 7 | The old release receives an extra, or returns stock, during the update | Completed (MS22) | "the previous release's writes …" |
| 7 | An open old page | Told to update (MS20) | `minimum-version.policy.test.ts` |
| 7 | Old extras of another medicine | Stay (MS19) | — |
| 7, 8 | The GST percent changed before or after the switch | The same cost either way | the order drawer's tests |
| 8 | An order with both kinds of GST | The line's own (MS21) | A-11 |
| 9 | Two people receive the same medicines from two orders | Both go in (MS23) | "two orders … in opposite order", "one medicine into the same batches …" |
