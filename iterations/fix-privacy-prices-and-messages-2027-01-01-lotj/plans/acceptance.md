# fix-privacy-prices-and-messages-2027-01-01-lotj — acceptance (server)

| Criterion | Proof |
| --- | --- |
| A-4 (104) stopped → resend 409; real failure → 200 | integration tests; live replay |
| A-7 (178) desk and owner get the same billed price; `min_price` still null for the desk | integration tests; live replay |
| A-8 (182) Extra sessions on a product → 400; the peel still gets 2 sessions | integration tests; live replay |
