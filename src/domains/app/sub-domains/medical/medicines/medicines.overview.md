`src/domains/app/sub-domains/medical/medicines/`

# Medicine

Parent: [medical](../medical.overview.md)

## Purpose

The medicines the store sells, with their batches and what each supplier charges (launch
ROUTE #153 — routes-final 11.D, MD12–MD14). Tables `app.medicines`, `app.medicine_batches` and
`app.medicine_supplier_prices`.

## Layout

| File | Role |
| --- | --- |
| `medicines.schema.ts` | the three tables: unique names, the quick rules, quantity ≥ 0, unique batch numbers, RLS |
| `medicines.stock.ts` | the guarded batch move, the earliest-expiry draw (every writer's way in, MD4, MD5) |
| `medicines.rules.ts` | the quick rules, the batch list diff, the prices, delete at zero, the derived fields, the near-expiry discount |
| `medicines.repository.ts` | the shared reads and writes, filters and sorts, batches, prices |
| `medicines.{dto,validator,serializer,types}.ts` | request shapes, the response |
| `medicines.service.ts` / `.controller.ts` / `.routes.ts` | routes 17–24 |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/medicines` | `medicine:read` |
| `GET /app/medicines/exports` | `medicine:export` |
| `POST /app/medicines` | `medicine:create` |
| `GET /app/medicines/{medicine_id}` | `medicine:read` |
| `PATCH /app/medicines/{medicine_id}` | `medicine:update` |
| `DELETE /app/medicines/{medicine_id}` | `medicine:delete` |
| `POST /app/medicines/{medicine_id}/restore` | `medicine:delete` |
| `POST /app/medicines/near-expiry-discount` | `medicine:update` |

## Key invariants

- **`quantity` is the batches' sum (MD4):** a save's `batches` is the whole list — kept ones move
  by the difference, new ones arrive, left-out ones go to zero and stay.
- **Expiry (MD5):** `expiry_month` is the month's first day; a batch of an earlier month is expired
  and never sold.
- **Stock levels count what sells (MD5, MD12):** `stock_level` and its filter read the unexpired
  batches; `quantity` counts the expired ones too, until they are written off or returned.
- **The near-expiry discount follows the pack (MD14):** a sale gives it to batches whose month ends
  within 90 days (`MEDICINE_NEAR_EXPIRY_DAYS`), never to fresher ones; a discount left on a medicine
  without such a pack has no effect until one is near expiry again, and goes with the next bulk remove.
- **Delete only at zero stock** (`409 medicine_has_stock`) — and packs that come back or arrive later
  bring the medicine back (`moveMedicineBatch`; `409 record_restore_conflict` when its name was taken).
- **A deleted manufacturer is none:** the medicine answers `manufacturer: null`.
- **A batch's supplier is checked when it changes:** a kept batch keeps one deleted since.
- **Units (change-pharmacy-record-fields D5):** `units_per_pack` (1–1000, default 1) is how many
  loose units a pack holds; `quantity`, `min_stock`, `max_stock` and every batch's `quantity` count
  units — packs while it is 1. It changes only while the medicine holds no stock
  (`409 medicine_has_stock`, D7).
- **Batch MRP (D8):** a batch keeps the MRP printed on it (`mrp`, null = the medicine's); a sale
  charges it, per unit and rounded down to the paisa (D2, D6).
- **A rate is a pack's cost, GST included (fix-medicine-stock-returns MS7):** a batch's
  `purchase_rate` and a supplier's `rate` alike — margin, best rate, a return and the next order
  read them as they are. `packCost` adds the GST of an order line that has it on top.
- **HSN and pack (D3):** `hsn_code` (4, 6 or 8 digits) and `pack_label` are snapshotted on every bill
  line as `hsn_code` and `pack_size`.
