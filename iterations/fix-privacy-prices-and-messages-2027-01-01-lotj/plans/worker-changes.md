# fix-privacy-prices-and-messages-2027-01-01-lotj — worker changes

Planned: none. The messaging worker sends what is `queued`, as today; the fix stops a stopped message from going back in the queue.

As built ([SP12](decisions.md)) — no new queue, job or schedule:

| Job | Before | After |
| --- | --- | --- |
| task rules (`task-rules.processor.ts`, `task-rules-messages.processor.ts`) | wrote a booking message from the visit it had read | claims the visit first (row lock, the same slot, the expected `reminder_status`) and writes nothing when the visit moved meanwhile; the next run writes the new time; a write that fails rolls the claim back with the run |
