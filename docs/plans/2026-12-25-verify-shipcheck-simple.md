# Plan: prove it works, check before shipping, a simple mode (5.6.0)

Approved by: the owner handed the direction of the project to the agent on 2026-12-25 and
asked it to continue. Nothing is merged or published without them.

## 1. Verify in the running app
A skill and command: start the app, use it like a person (Playwright when present), check
console errors, failed requests, phone width, and the flows the task named. "Done" for UI or
API work needs this evidence.

## 2. `devos ship` (safety check before going live)
Zero-dependency, offline, read-only: secrets reachable by the browser, committed env files,
Supabase tables without row level security, permissive policies, obvious open endpoints.
Plain-language findings with a fix each; non-zero exit on high severity.

## 3. Simple mode
An opt-in for quick projects: one agent, no task board or delegation ceremony, short rules.
The safety gates (destructive commands, secrets, commit approval) and design research stay.

## Done when
`npm test` and evals pass, CI passes, and each feature was run for real on a sample app.
