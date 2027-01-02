import { describe, expect, it } from 'vitest';
import { routeResponseMap } from '@tooling/openapi/response-map/index.js';
import { routeSchemaMap } from '@tooling/openapi/schema-map.js';
import { LeadInvolvedMemberDto } from '@/domains/app/sub-domains/leads/leads.dto.js';

const ADD = 'POST /api/v1/app/leads/{lead_id}/involved-members';
const REMOVE = 'DELETE /api/v1/app/leads/{lead_id}/involved-members/{membership_id}';

/**
 * Iteration 21, S3b review (bug 123's team routes): the OpenAPI document takes a body from
 * `routeSchemaMap` and an answer from `routeResponseMap`, not from the route — so the add-one route
 * documents its `membership_id` body and the lead it answers, and the remove route its empty 204.
 */
describe('Leads — the team routes in the OpenAPI maps', () => {
  it('the add route documents its body and answers the lead', () => {
    expect(routeSchemaMap[ADD]).toBe(LeadInvolvedMemberDto);
    expect(routeResponseMap[ADD]?.statusCode).toBe(200);
    expect(routeResponseMap[ADD]?.schema).toEqual(
      routeResponseMap['POST /api/v1/app/leads/{lead_id}/claim']?.schema,
    );
  });

  it('the remove route answers 204 with no body', () => {
    expect(routeResponseMap[REMOVE]).toEqual({ statusCode: 204, schema: null, example: null });
  });
});
