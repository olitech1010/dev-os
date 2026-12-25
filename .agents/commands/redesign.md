---
name: redesign
description: Research real designs, let the human pick a new direction, then restyle the existing UI to match it
agent: orchestrator
triage_level: STANDARD
workflow: standard
argument-hint: "[component paths or scope]"
---

Execute the Multi-Agent UI Redesign Workflow:

A redesign is design work: it starts from research, not from the old screens or from memory.

0. **Research first (UI Designer Agent):**
   - Read `.agents/skills/design-research/SKILL.md` and follow it. Capture the **current** product too (`references.js capture` on its running address or live site) and say what fails and what must stay.
   - Build a board of three directions and wait for the human's pick.
   - Update `DESIGN.md` from the pick, including `## References` (at least 3 links) and `## Images`.
   - Skip only when the human has already supplied the new `DESIGN.md` or explicitly asked for a named brand's style; record `Research skipped: approved by <name>, <reason>` in it.

1. **Gate Audit (QA Agent):**
   - Verify `./DESIGN.md` contains valid color tokens, typography scales, component definitions, and anti-patterns.
   - Run `.agents/scripts/ui-taste-check.sh` pre-check.

2. **Component Token Refactoring (Developer Agent):**
   - Inspect existing frontend files (`*.tsx`, `*.jsx`, `*.vue`, `*.svelte`, `*.html`, `*.css`).
   - Refactor visual layers: colors, typography, border-radius, shadows, buttons, cards, and navigation to match `./DESIGN.md`.
   - **Strict Preservation Boundary**: Never alter business logic, state management, API routes, database queries, or server actions.

3. **Interactive & Regression Testing (Tester Agent):**
   - Test responsive layout across breakpoints (mobile 375px, tablet 768px, desktop 1024px+).
   - Test interactive states (hover, active, focus-visible rings).
   - Run the existing test suite (`npm test`) to guarantee zero regression.

4. **Standards & Contrast Verification (QA Agent):**
   - Validate WCAG AA contrast (minimum 4.5:1 for body text).
   - Confirm zero raw emojis as icons, zero sparkle embellishments, and zero AI clichés.
   - Issue **APPROVED** or **CHANGES REQUESTED**.

5. **Human Checkpoint & Staged Review:**
   - Present a concise diff summary of refactored components to the human.
   - User verifies in browser and triggers commit via `.agents/scripts/commit.sh`.

Scope: $ARGUMENTS

If no scope is given, list the frontend files that will be refactored and confirm the scope with the human first.
