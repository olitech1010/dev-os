---
name: design
description: Research real designs of similar products, let the human pick a direction, and write DESIGN.md at project root
agent: ui-designer
triage_level: STANDARD
workflow: standard
argument-hint: "[product domain keywords or brand id]"
---

Execute the Mandatory Design Gate workflow:

1. Read `.agents/skills/design-research/SKILL.md` and follow it: brief, 15 to 20 real references (live products, Pinterest, Dribbble, Google Images and other galleries), a look at every picture, and a board with three directions in `design-refs/board.html`.
2. Show the board and wait for the human's pick. Then write `DESIGN.md` from it. When research yields nothing, or a brand was named below, use the catalog instead: `devos design match "<keywords>"` or `devos design apply <id>` (e.g. `linear`, `stripe`, `supabase`).
3. Enforce `.agents/skills/anti-ai-ui/SKILL.md` craft standards (zero emojis, zero sparkles, contextual navigation, tactile affordances, authentic domain data).
4. Verify `./DESIGN.md` at project root with `.agents/scripts/ui-taste-check.sh` and request QA audit.
5. Once approved, unblock frontend UI component development.

Product domain or brand: $ARGUMENTS

If no input is given, infer the domain from `docs/PROJECT_REQUIREMENTS.md` and ask the human to confirm before running `devos design apply`.
