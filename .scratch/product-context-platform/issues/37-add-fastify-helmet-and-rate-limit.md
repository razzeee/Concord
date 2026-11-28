# 37. Add `@fastify/helmet` and `@fastify/rate-limit` to `@concord/api`

Status: ready-for-agent

## Problem

`apps/api` implements Postgres-backed throttling for `/api/auth/login` (`loginAttempts`), but has no baseline HTTP security headers middleware and no general rate limiting on AI-triggering endpoints (`/workbench/...`, `/analysis-sessions`, `/rev-engine/run`, `/stories/implement`) or webhook endpoints.

## Goal

Register `@fastify/helmet` and `@fastify/rate-limit` in `apps/api/src/app.ts` to enforce baseline security headers and protect AI/webhook endpoints against accidental runaway loops or abusive spend.

## Scope

1. Install `@fastify/helmet` and `@fastify/rate-limit` in `@concord/api`.
2. Register `@fastify/helmet` with CSP/frame settings compatible with Penpot and AgentsView embeds.
3. Register `@fastify/rate-limit` with sensible defaults and stricter per-user/per-IP limits on AI execution endpoints (and configurable opt-out for test suites so integration tests aren't throttled).

## Acceptance criteria

- API responses include standard security headers from `@fastify/helmet` without breaking Penpot or AgentsView iframes.
- Excess requests to AI endpoints return HTTP `429` with standard rate-limit headers.
- Existing API integration tests pass without flakiness.

## Comments
