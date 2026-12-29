`src/domains/user/sub-domains/user-notification-preferences/`

# User notification preferences

Parent: [user](../../user.overview.md)

## Purpose

A person's own choices per notification type and channel, and the switches they see: what is really sent to them in the organization they have open.

## Key invariants

- **Only choices are stored**: one row per type and channel the person chose. A missing row means they never chose, not "off".
- **The answer is what happens, not what was saved**: `GET` and `PUT` answer every type and channel through notify's rule ([notification](../../../notify/sub-domains/notification/notification.overview.md)), the one the dispatch sends by — `is_enabled` (sent, or for `WEB_PUSH` allowed on the desktop), `is_saved` (the person chose), `is_locked` (a choice changes nothing). The rule reaches this sub-domain through the late-wired `NotificationSwitchesPort`; without it the service throws rather than show saved choices as the truth.
- **Defaults**: Email and In-app on; Desktop (`WEB_PUSH`) off until the person turns it on; `SMS` is never sent.
- **Locked**: `security.alert` and `system.*` always go out by email and in-app, and an organization's rule may force or mute a channel. A save never touches the stored choice of a switch locked in the open organization: the person sees the organization's decision there, not their own, and the choice counts again when the lock goes.
- **Choices are the person's, rules the organization's**: a choice holds in every organization; the same switch may be locked in one and free in another.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> default: no row → the default applies
  default --> chosen: PUT with the type and channel
  chosen --> chosen: PUT with another value
  chosen --> default: PUT without it (the PUT replaces every choice)
```

## Failure modes

- **Unknown channel, type or key in the body** → 400.
