# realtime

Bug 104: a cancel and a Retry at the same moment never leave a message queued for a cancelled visit — the resend runs after the activity row lock and reads the visit in the same transaction; the stop touches only `queued` rows.
