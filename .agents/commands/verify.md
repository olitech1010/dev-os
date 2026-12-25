---
name: verify
description: Start the app and use it like a person before calling work done
agent: qa
triage_level: STANDARD
workflow: direct
argument-hint: "<routes or flows to check>"
---

Follow `.agents/skills/verify-app/SKILL.md`: start the app locally, run its script on the routes and flows below (with none given, those the current changes touch), open every screenshot and look at it, and report what works, what is broken and what was not checked. Never call it verified if no browser ran and no human looked.

Routes or flows: $ARGUMENTS
