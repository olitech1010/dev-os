---
name: verify-app
description: "Use when about to say user interface, web or API work is done, fixed or ready: start the app and use it like a person, with screenshots, console errors, broken links and images, phone width and the sign-up or other flows the task names."
---

# Verify In The Running App

Tests and a clean build do not show that a person can use the thing. Run it, use it, look at it. `<skill>` below is `.agents/skills/verify-app`.

## 1. Start the app

Start it yourself in the background with the project's own command (`package.json`, `composer.json`, the README), wait until the local address answers, and stop only what you started. Use a development or test database with seed data, never production.

## 2. Visit and use it

Give every route you added or changed, and one flow for each thing the task says a person can do:

```bash
node <skill>/scripts/verify.js http://localhost:3000 / /signup /dashboard --flows flows.json
```

```json
{ "flows": [
  { "name": "sign up", "route": "/signup", "steps": [
    { "fill": "Email", "value": "ama@example.com" },
    { "fill": "Password", "value": "devos123" },
    { "click": "Create account" },
    { "expect": "Welcome" }
  ] },
  { "name": "wrong password", "route": "/login", "allowStatus": [401], "steps": [
    { "fill": "Email", "value": "ama@example.com" },
    { "fill": "Password", "value": "wrong-password" },
    { "click": "Sign in" },
    { "expect": "does not match" }
  ] }
] }
```

Steps: `fill`, `select`, `check` (a label, placeholder, field name or CSS selector), `click` (button or link text), `expect` (text that must appear), `url` (part of the address that must be reached). `"width": "phone"` runs a flow on a phone. Each flow starts signed out. End each with `expect` or `url`. Cover the unhappy path too: empty form, wrong password.

Safety, enforced by the script: local addresses only (`--allow-remote` looks at another host and never submits), writes to other hosts are blocked (`--allow-write <host>` only for a test backend the human names), and flows take test addresses and test passwords only. Never enter a real credential.

## 3. Look at every screenshot

Open each file the script lists (in `verify-shots/`) with your image tool. A clean report does not see: overlapping or cut-off text, missing styles, unreadable contrast, an empty area where content should be, the wrong photo, a success message that never came. Compare with `DESIGN.md` and the chosen references when they exist. Fix, run again, look again.

## 4. API work

For each endpoint added or changed, send real requests to the running server: a valid one, an invalid one and one without sign-in. Check status, body and that the change was really stored.

## 5. Report

Say what was run, the routes and flows, what was found and fixed, and what was not checked.

- **No browser** (exit code 2): the work is NOT verified. Give the human the checklist the script printed and wait, or ask before installing Playwright.
- **No shell or no vision** in your tool: ask the human to start the app, open the named pages on a computer and a phone, try each flow and send screenshots or what they saw. Say plainly that you have not seen it.
