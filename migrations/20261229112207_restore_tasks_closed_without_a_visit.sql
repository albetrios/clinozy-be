-- Migration: restore_tasks_closed_without_a_visit
-- Created: 2026-12-29T11:22:07.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-uploads-search-and-task-answers (bug 18, UA9, UA10). "Rebooked" and "Book next visit" closed their
-- task before the booking form was saved. A form closed without saving left no visit, and a rule stays
-- quiet after a person's close, so nobody was reminded again.
--
-- Such a task is open again when the records prove the visit was never booked:
-- - a person closed it with that answer, in any of the website's languages, and it is the rule's last
--   task for that visit or person (none is open);
-- - the person got no other visit since the task was made, whatever became of it: one that was booked,
--   then missed or cancelled, was booked;
-- - the visit it is about was at most 30 days ago;
-- - what the rule itself asks still holds (task-rule-conditions.repository.ts). `rebook`: the visit is a
--   no-show, nothing newer is booked and the person has no open lead. `next_visit`: the patient file is
--   live with no follow-up date, and nothing is booked from today on.
-- Its note stays; an owner who left the clinic leaves it to the front desk's queue, as their open tasks
-- were when they left. The rules close it by themselves once a visit is booked, as any open task of theirs.
--
-- A second run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the statement runs
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.

ALTER TABLE tenancy.organizations NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.memberships NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.appointments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.leads NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.tasks NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

WITH last_task AS (
  SELECT DISTINCT ON (organization_id, rule_key, source_key)
    id AS task_id, organization_id, rule_key, status, is_resolved_automatically, is_handled_by_clinozy,
    result_text, contact_id, appointment_id, created_at
  FROM app.tasks
  WHERE rule_key IN ('rebook', 'next_visit') AND deleted_at IS NULL
  ORDER BY organization_id, rule_key, source_key, (status <> 'done') DESC, id DESC
),
closed AS (
  SELECT last_task.*, (now() AT TIME ZONE organization.timezone)::date AS today, organization.timezone
  FROM last_task
  JOIN tenancy.organizations AS organization ON organization.id = last_task.organization_id
  WHERE last_task.status = 'done'
    AND NOT last_task.is_resolved_automatically
    AND NOT last_task.is_handled_by_clinozy
    AND (
      (last_task.rule_key = 'rebook' AND last_task.result_text IN (
        'تمت إعادة الحجز', 'Neu gebucht', 'Rebooked', 'Reprogramada', 'Reprogrammé',
        'दोबारा बुक हुआ', 'Riprenotato', '再予約した', '재예약함', 'Reagendado', '已重新预约'
      ))
      OR (last_task.rule_key = 'next_visit' AND last_task.result_text IN (
        'حجز الزيارة التالية', 'Nächsten Besuch buchen', 'Book next visit',
        'Reservar la próxima visita', 'Réserver la prochaine visite', 'अगली विज़िट बुक करें',
        'Prenota la prossima visita', '次回来院を予約', '다음 방문 예약', 'Agendar próxima visita', '预约下次到访'
      ))
    )
    AND NOT EXISTS (
      SELECT 1 FROM app.appointments AS since
      WHERE since.contact_id = last_task.contact_id
        AND since.id IS DISTINCT FROM last_task.appointment_id
        AND since.created_at >= last_task.created_at
    )
),
missed AS (
  SELECT closed.task_id
  FROM closed
  JOIN app.appointments AS visit ON visit.id = closed.appointment_id
  WHERE closed.rule_key = 'rebook'
    AND visit.deleted_at IS NULL
    AND visit.status = 'no_show'
    AND visit.appointment_date >= closed.today - 30
    AND NOT EXISTS (
      SELECT 1 FROM app.appointments AS booked
      WHERE booked.contact_id = visit.contact_id
        AND booked.deleted_at IS NULL
        AND booked.status NOT IN ('cancelled', 'no_show')
        AND booked.appointment_date + booked.start_time > visit.appointment_date + visit.start_time
    )
    AND NOT EXISTS (
      SELECT 1 FROM app.leads AS lead
      WHERE lead.contact_id = visit.contact_id
        AND lead.deleted_at IS NULL
        AND lead.status IN ('new', 'contacted', 'follow_up', 'appointment_scheduled', 'no_response')
    )
),
unbooked AS (
  SELECT closed.task_id
  FROM closed
  JOIN app.patients AS patient ON patient.contact_id = closed.contact_id
  WHERE closed.rule_key = 'next_visit'
    AND patient.deleted_at IS NULL
    AND patient.follow_up_at IS NULL
    AND (
      SELECT (max(visit.completed_at) AT TIME ZONE closed.timezone)::date
      FROM app.appointments AS visit
      WHERE visit.contact_id = closed.contact_id
        AND visit.deleted_at IS NULL
        AND visit.status = 'completed'
    ) >= closed.today - 30
    AND NOT EXISTS (
      SELECT 1 FROM app.appointments AS booked
      WHERE booked.contact_id = closed.contact_id
        AND booked.deleted_at IS NULL
        AND booked.status IN ('scheduled', 'confirmed', 'checked_in')
        AND booked.appointment_date >= closed.today
    )
),
working AS (
  SELECT id AS membership_id FROM tenancy.memberships WHERE status = 'active' AND deleted_at IS NULL
)
UPDATE app.tasks
SET status = 'open', outcome = NULL, result_text = NULL, resolved_at = NULL,
    resolved_by_membership_id = NULL, updated_at = GREATEST(now(), created_at),
    owner_role = CASE WHEN owner_membership_id IN (SELECT membership_id FROM working) THEN owner_role
      ELSE COALESCE(owner_role, 'front_desk') END,
    owner_membership_id = CASE WHEN owner_membership_id IN (SELECT membership_id FROM working) THEN owner_membership_id END
WHERE id IN (SELECT task_id FROM missed UNION ALL SELECT task_id FROM unbooked);
--> statement-breakpoint

ALTER TABLE app.tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.leads FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.appointments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.organizations FORCE ROW LEVEL SECURITY;
