import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

const REPAIR = '20261229112207_restore_tasks_closed_without_a_visit.sql';

/** One visit of a person: days from today (− is past) and its status. */
type Visit = readonly [offset: number, status: string, booked?: 'before' | 'since'];

/** A closed task and what the records say around it. */
interface Case {
  rule: 'rebook' | 'next_visit';
  /** The first is the visit the task is about. */
  visits: readonly Visit[];
  text: string;
  /** Closed by the app, not by a person. */
  automatic?: boolean;
  /** The person's lead, by status. */
  lead?: string;
  /** A follow-up date on the patient file. */
  followUp?: boolean;
  /** The task's owner has left the clinic. */
  ownerLeft?: boolean;
  /** The patient file is deleted. */
  gone?: boolean;
  /** A later task of the same rule for the same visit or person. */
  then?: { status: 'open' | 'done'; text: string | null };
}

/**
 * The tasks bug 18 closed as booked with no visit saved, before its fix (iteration
 * fix-uploads-search-and-task-answers-2026-12-29-qmvp, A-12): each is written as the old website
 * left it, the repair runs, and only those the records prove come back — once.
 */
describe('App — repair of tasks closed without a visit (fix-uploads-search-and-task-answers)', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let phones = 0;
  let visits = 0;

  /** Runs the repair in one transaction, as the runner does. */
  async function repair(): Promise<void> {
    const contents = await readFile(resolve(process.cwd(), 'migrations', REPAIR), 'utf8');
    const statements = contents
      .split(/\n--> statement-breakpoint\s*\n?/g)
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    await withOperatorTransaction(async (transaction) => {
      // As a deploy runs it: a role row-level security applies to
      await transaction.unsafe('SET LOCAL ROLE clinozy_be_owner');
      for (const statement of statements) await transaction.unsafe(statement);
    });
  }

  /** A visit written as it stands today; its internal id. */
  async function visit(contact: string, [offset, status, booked]: Visit): Promise<string> {
    // Half an hour each, so no two share the doctor's time
    visits += 1;
    const rows = await operatorQuery<{ id: string }[]>`
      INSERT INTO app.appointments (public_id, organization_id, contact_id, branch_id, service_label,
        doctor_membership_id, appointment_date, start_time, status, checked_in_at,
        completed_at, cancel_reason, created_at)
      SELECT ${generatePublicId('appointment')}, contact.organization_id, contact.id,
        (SELECT id FROM app.branches WHERE organization_id = contact.organization_id ORDER BY id LIMIT 1), 'Peel',
        (SELECT id FROM tenancy.memberships WHERE organization_id = contact.organization_id ORDER BY id LIMIT 1),
        (now() AT TIME ZONE organization.timezone)::date + ${offset}::int,
        '00:00'::time + make_interval(mins => 30 * ${visits}::int), ${status},
        CASE WHEN ${status} = 'completed' THEN now() + make_interval(days => ${offset}::int) END,
        CASE WHEN ${status} = 'completed' THEN now() + make_interval(days => ${offset}::int) END,
        CASE WHEN ${status} = 'cancelled' THEN 'patient_asked' END,
        CASE WHEN ${booked === 'since'} THEN now() ELSE now() - interval '40 days' END
      FROM app.contacts AS contact
      JOIN tenancy.organizations AS organization ON organization.id = contact.organization_id
      WHERE contact.public_id = ${contact}
      RETURNING id`;
    return rows[0]!.id;
  }

  /** One rule task for the person, done with `text` or open. */
  async function task(options: {
    contact: string;
    appointment: string | null;
    rule: Case['rule'];
    status: 'open' | 'done';
    text: string | null;
    automatic: boolean;
  }): Promise<string> {
    const id = generatePublicId('task');
    const isDone = options.status === 'done';
    await operatorQuery`
      INSERT INTO app.tasks (public_id, organization_id, kind, rule_key, title, owner_role, contact_id,
        appointment_id, due_at, status, outcome, result_text, note, resolved_at, is_resolved_automatically,
        resolved_by_membership_id, created_at)
      SELECT ${id}, contact.organization_id, 'rule', ${options.rule}, 'Call them', 'front_desk', contact.id,
        ${options.appointment}::bigint, now(), ${options.status}, ${isDone ? 'done' : null}, ${options.text},
        'She asked for a morning', ${isDone ? new Date().toISOString() : null}::timestamptz, ${options.automatic},
        CASE WHEN ${isDone && !options.automatic} THEN
          (SELECT id FROM tenancy.memberships WHERE organization_id = contact.organization_id ORDER BY id LIMIT 1) END,
        now() - interval '1 day'
      FROM app.contacts AS contact WHERE contact.public_id = ${options.contact}`;
    return id;
  }

  /** The person, their visits and their closed task; the task's id. */
  async function closed(options: Case): Promise<string> {
    phones += 1;
    await flow.expect(200, 'a patient', 'POST', '/app/patients', {
      home_branch_id: fixture.branches.vesu,
      contact: {
        first_name: `Rohan ${phones}`,
        phones: [{ phone: `+9198220${String(phones).padStart(5, '0')}`, is_primary: true }],
      },
    });
    const patient = flow.last('.data.id');
    const contact = flow.last('.data.contact_id');
    const ids: string[] = [];
    for (const each of options.visits) ids.push(await visit(contact, each));
    if (options.lead) {
      await operatorQuery`
        INSERT INTO app.leads (public_id, organization_id, contact_id, branch_id, status, source)
        SELECT ${generatePublicId('lead')}, contact.organization_id, contact.id,
          (SELECT id FROM app.branches WHERE organization_id = contact.organization_id ORDER BY id LIMIT 1),
          ${options.lead}, 'instagram'
        FROM app.contacts AS contact WHERE contact.public_id = ${contact}`;
    }
    if (options.followUp) {
      await operatorQuery`UPDATE app.patients SET follow_up_at = now() WHERE public_id = ${patient}`;
    }
    if (options.gone) {
      await operatorQuery`UPDATE app.patients SET deleted_at = now(), delete_reason = 'mistake' WHERE public_id = ${patient}`;
    }
    const of = {
      contact,
      appointment: options.rule === 'rebook' ? (ids[0] ?? null) : null,
      rule: options.rule,
    };
    const id = await task({
      ...of,
      status: 'done',
      text: options.text,
      automatic: options.automatic ?? false,
    });
    if (options.ownerLeft) {
      await operatorQuery`
        UPDATE app.tasks SET owner_role = NULL, owner_membership_id = (
          SELECT id FROM tenancy.memberships WHERE public_id = ${fixture.members.therapist.membershipPublicId})
        WHERE public_id = ${id}`;
    }
    if (options.then) await task({ ...of, ...options.then, automatic: false });
    return id;
  }

  const stateOf = async (id: string): Promise<string> => {
    const rows = await operatorQuery<{ state: string }[]>`
      SELECT concat_ws(' · ', status, outcome, result_text, note) AS state FROM app.tasks WHERE public_id = ${id}`;
    return rows[0]!.state;
  };

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    flow.as('owner');
  });

  afterAll(async () => {
    await app.close();
  });

  const missed: Visit = [-3, 'no_show'];
  const seen: Visit = [-10, 'completed'];
  const rebooked = { rule: 'rebook', text: 'Rebooked' } as const;
  const nextVisit = { rule: 'next_visit', text: 'Book next visit' } as const;

  const comesBack: Record<string, Case> = {
    'Rebooked, nothing booked since': { ...rebooked, visits: [missed] },
    'Rebooked, in Hindi': { ...rebooked, text: 'दोबारा बुक हुआ', visits: [missed] },
    'Rebooked, a visit booked long ago cancelled': {
      ...rebooked,
      visits: [missed, [2, 'cancelled', 'before']],
    },
    'Rebooked, its owner gone since': { ...rebooked, visits: [missed], ownerLeft: true },
    'Rebooked, 30 days ago': { ...rebooked, visits: [[-30, 'no_show']] },
    'Rebooked, the lead lost': { ...rebooked, visits: [missed], lead: 'lost' },
    'Book next visit, nothing booked': { ...nextVisit, visits: [seen] },
    'Book next visit, in Japanese': { ...nextVisit, text: '次回来院を予約', visits: [seen] },
  };
  const staysDone: Record<string, Case> = {
    'Rebooked and booked': { ...rebooked, visits: [missed, [2, 'scheduled']] },
    'Rebooked and seen since': { ...rebooked, visits: [missed, [-1, 'completed']] },
    'Rebooked, booked and missed again': {
      ...rebooked,
      visits: [missed, [-1, 'no_show', 'since']],
    },
    'Rebooked, booked and cancelled': {
      ...rebooked,
      visits: [missed, [2, 'cancelled', 'since']],
    },
    'Book next visit, booked and missed': {
      ...nextVisit,
      visits: [seen, [-1, 'no_show', 'since']],
    },
    'Book next visit, booked and seen': {
      ...nextVisit,
      visits: [seen, [0, 'completed', 'since']],
    },
    'Rebooked, 31 days ago': { ...rebooked, visits: [[-31, 'no_show']] },
    'Rebooked, followed up by an open lead': { ...rebooked, visits: [missed], lead: 'follow_up' },
    'Rebooked, no longer a no-show': { ...rebooked, visits: [[-3, 'cancelled']] },
    'Not coming back': { ...rebooked, text: 'Not coming back', visits: [missed] },
    'closed by the app': { ...rebooked, visits: [missed], automatic: true },
    'Rebooked, then a newer task open': {
      ...rebooked,
      visits: [missed],
      then: { status: 'open', text: null },
    },
    'Rebooked, then answered again': {
      ...rebooked,
      visits: [missed],
      then: { status: 'done', text: 'Not coming back' },
    },
    'Book next visit and booked today': { ...nextVisit, visits: [seen, [0, 'confirmed']] },
    'Book next visit, 31 days ago': { ...nextVisit, visits: [[-31, 'completed']] },
    'Book next visit, a follow-up date set': { ...nextVisit, visits: [seen], followUp: true },
    'Book next visit, the file deleted': { ...nextVisit, visits: [seen], gone: true },
    'No follow-up needed': { ...nextVisit, text: 'No follow-up needed', visits: [seen] },
  };

  it('A-12: brings back what the records prove, nothing else, and a second run changes nothing', async () => {
    const ids: Record<string, string> = {};
    for (const [name, each] of Object.entries({ ...comesBack, ...staysDone })) {
      ids[name] = await closed(each);
    }
    const all = async () =>
      Object.fromEntries(
        await Promise.all(Object.entries(ids).map(async ([name, id]) => [name, await stateOf(id)])),
      ) as Record<string, string>;
    await operatorQuery`
      UPDATE tenancy.memberships SET deleted_at = now()
      WHERE public_id = ${fixture.members.therapist.membershipPublicId}`;
    const before = await all();
    await repair();
    const after = await all();
    expect(after).toEqual({
      ...before,
      ...Object.fromEntries(
        Object.keys(comesBack).map((name) => [name, 'open · She asked for a morning']),
      ),
    });

    const stamp = () => operatorQuery`SELECT max(updated_at) AS at FROM app.tasks`;
    const stamped = await stamp();
    await repair();
    expect(await stamp()).toEqual(stamped);
    expect(await all()).toEqual(after);

    const owner = await operatorQuery<{ owner: string }[]>`
      SELECT concat_ws(' ', owner_role, owner_membership_id) AS owner FROM app.tasks
      WHERE public_id = ${ids['Rebooked, its owner gone since']!}`;
    expect(owner[0]?.owner).toBe('front_desk');

    // The desk finds it in To do and closes it as any other
    const id = ids['Rebooked, nothing booked since']!;
    await flow.expect(
      200,
      'the open tasks',
      'GET',
      '/app/tasks?tab=open&scope=everyone&rule_key=rebook&limit=50',
    );
    expect(flow.last(`.data[] | select(.id == "${id}") | .status`)).toBe('open');
    await flow.expect(200, 'the answer', 'POST', `/app/tasks/${id}/resolve`, {
      outcome: 'done',
      result_text: 'Not coming back',
    });
  });

  it('row-level security is in force again after it', async () => {
    const rows = await operatorQuery<{ relname: string }[]>`
      SELECT relname FROM pg_class
      WHERE oid IN ('app.tasks'::regclass, 'app.leads'::regclass, 'app.patients'::regclass,
        'app.appointments'::regclass, 'tenancy.organizations'::regclass,
        'tenancy.memberships'::regclass)
        AND NOT (relrowsecurity AND relforcerowsecurity)`;
    expect(rows).toEqual([]);
  });
});
