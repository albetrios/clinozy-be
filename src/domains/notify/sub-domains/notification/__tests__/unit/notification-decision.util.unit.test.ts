import { describe, expect, it } from 'vitest';
import {
  decideNotificationChannel,
  type NotificationChannelRule,
} from '@/domains/notify/sub-domains/notification/notification-decision.util.js';
import type { NotificationChannel } from '@/shared/constants/notification.constants.js';

const rule = (overrides: Partial<NotificationChannelRule> = {}): NotificationChannelRule => ({
  default_enabled: true,
  is_mandatory: false,
  is_muted: false,
  ...overrides,
});

const TEAM = 'membership.invite_accepted' as const;
const on = { isEnabled: true, isLocked: false };
const off = { isEnabled: false, isLocked: false };
const lockedOn = { isEnabled: true, isLocked: true };
const lockedOff = { isEnabled: false, isLocked: true };

describe('decideNotificationChannel (lane ten, bug 41)', () => {
  it.each<[NotificationChannel, object]>([
    ['EMAIL', on],
    ['IN_APP', on],
    ['WEB_PUSH', off],
    ['SMS', lockedOff],
  ])('%s without a choice or a rule', (channel, expected) => {
    expect(
      decideNotificationChannel({ type: TEAM, channel, choice: undefined, rule: undefined }),
    ).toEqual(expected);
  });

  it('follows the person’s choice over the organization’s default', () => {
    const decide = (choice: boolean | undefined, default_enabled: boolean) =>
      decideNotificationChannel({
        type: TEAM,
        channel: 'EMAIL',
        choice,
        rule: rule({ default_enabled }),
      });
    expect(decide(undefined, false)).toEqual(off);
    expect(decide(true, false)).toEqual(on);
    expect(decide(false, true)).toEqual(off);
  });

  it('locks what a choice cannot change: always sent, mandatory, muted', () => {
    const decide = (options: Partial<Parameters<typeof decideNotificationChannel>[0]>) =>
      decideNotificationChannel({
        type: TEAM,
        channel: 'EMAIL',
        choice: false,
        rule: undefined,
        ...options,
      });
    expect(decide({ type: 'security.alert' })).toEqual(lockedOn);
    expect(decide({ type: 'system.maintenance' })).toEqual(lockedOn);
    expect(decide({ rule: rule({ is_mandatory: true }) })).toEqual(lockedOn);
    expect(decide({ choice: true, rule: rule({ is_muted: true }) })).toEqual(lockedOff);
    expect(decide({ type: 'security.alert', rule: rule({ is_muted: true }) })).toEqual(lockedOff);
  });

  it('never forces a desktop message on, and a mute still silences it', () => {
    const decide = (options: Partial<Parameters<typeof decideNotificationChannel>[0]>) =>
      decideNotificationChannel({
        type: 'security.alert',
        channel: 'WEB_PUSH',
        choice: undefined,
        rule: undefined,
        ...options,
      });
    expect(decide({})).toEqual(off);
    expect(decide({ choice: true })).toEqual(on);
    expect(decide({ rule: rule({ is_mandatory: true, default_enabled: false }) })).toEqual(off);
    expect(decide({ choice: true, rule: rule({ is_muted: true }) })).toEqual(lockedOff);
  });
});
