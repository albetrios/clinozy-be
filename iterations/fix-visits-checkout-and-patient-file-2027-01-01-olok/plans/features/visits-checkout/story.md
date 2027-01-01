# Visits and checkout

Status: ready
Kind: flow
Depends on: none

## Stories

- As a therapist I want the card I press to open its own visit so that the treatment is recorded on the right visit.
- As an owner I want one invoice count per GST number so that no two bills share a number.
- As front desk I want the visit page to know what was billed and paid, and to send the patient on to the pharmacy.
- As Marketing I want to log a review without reading medical notes.

## Rules

- Old invoice numbers never change (`data.invoice-series-per-gstin`).
- Only "Patients · Delete" deletes in the patient file (`access.delete-only-with-right`).
- A visit moves forward only (`operations.paid-visit-moves-on`).

## Acceptance criteria

- A-1 – A-11 — intake-files/BRIEF.md › Acceptance criteria and Limits

## Work items

- every identifier in `requirements/`
