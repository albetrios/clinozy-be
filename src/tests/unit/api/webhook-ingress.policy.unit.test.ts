/**
 * Policy: a provider webhook receiver registers its signature-checking ingress plugin before its
 * delivery route, and keeps the raw-body config (`captureRawBody` + its `rawBodySignatureHeader`)
 * beside its rate-limit preset. Nothing of a body is parsed before its signature passed: the app's
 * JSON parser leaves a raw-body route's body alone, and the plugin refuses a request without its
 * signature header before the body is read.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const STRIPE_WEBHOOK_ROOT = 'src/domains/billing/sub-domains/stripe-webhook';

function readSource(path: string): string {
  return readFileSync(join(process.cwd(), path), 'utf8');
}

describe('Webhook ingress policy', () => {
  const routes = readSource(`${STRIPE_WEBHOOK_ROOT}/stripe-webhook.routes.ts`);
  const application = readSource('src/app.ts');

  it('registers stripeWebhookIngressPlugin before the webhook route', () => {
    // Patterns tolerate Biome line-wrapping of `.post(` arguments.
    const ingressIndex = routes.search(/await\s+stripeWebhookIngressPlugin\s*\(\s*app/);
    const postIndex = routes.search(/zodApplication\.post\(\s*['"]\/webhook['"]/);

    expect(ingressIndex).toBeGreaterThanOrEqual(0);
    expect(postIndex).toBeGreaterThan(ingressIndex);
  });

  it('keeps the raw-body config beside the rate-limit preset', () => {
    expect(routes).toContain('...WEBHOOK_RATE_LIMIT.config');
    expect(routes).toContain('captureRawBody: true');
    expect(routes).toContain('rawBodySignatureHeader: STRIPE_SIGNATURE_HEADER');
    expect(routes).toContain('bodyLimit: STRIPE_WEBHOOK_BODY_LIMIT_BYTES');
  });

  it('refuses a request without its signature before its body is read', () => {
    expect(readSource(`${STRIPE_WEBHOOK_ROOT}/stripe-webhook-ingress.plugin.ts`)).toContain(
      "addHook('preParsing'",
    );
  });

  it('the JSON parser leaves a raw-body route unparsed, looked up by the matched route', () => {
    const parser = application.slice(
      application.indexOf("addContentTypeParser('application/json'"),
    );
    const rawBodyBranchIndex = parser.indexOf('if (rawBodySignatureHeader !== undefined)');

    expect(rawBodyBranchIndex).toBeGreaterThanOrEqual(0);
    expect(parser.indexOf('JSON.parse(')).toBeGreaterThan(rawBodyBranchIndex);
    // The matched route, never the raw URL: a percent-encoded path reaches the same route.
    expect(application).toContain('request.routeOptions.url');
    expect(application).not.toContain('request.url');
  });

  it('only the app-level onRoute hook fills the raw-body registry', () => {
    expect(routes).not.toContain('registerRawBodyRoute');
    expect(routes).not.toContain("addHook('onRoute'");
    expect(application).toContain("app.addHook('onRoute', registerRawBodyRouteFromConfig)");
  });
});
