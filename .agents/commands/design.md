---
name: design
description: Research real designs of similar products, let the human pick a direction, and write DESIGN.md at project root
agent: ui-designer
triage_level: STANDARD
workflow: standard
argument-hint: "[what the product is, or a brand whose style you want]"
---

Execute the Mandatory Design Gate workflow:

1. Read `.agents/skills/design-research/SKILL.md` and follow it: brief, real references (live products and their inner pages, Pinterest, Dribbble, One Page Love), a look at every picture, and a board with three directions in `design-refs/board.html`.
2. Show the board and wait for the human's pick. Then write `DESIGN.md` from it, with a `## References` section of at least 3 links (`board.js --references <letter>` prints it). The UI Designer subagent returns the board to the main session, which asks.
3. Skip research only when the human explicitly asks for the style of a named brand (`devos design apply <id>`, e.g. `linear`, `stripe`) or when no source can be reached and they have nothing to share (`devos design match "<keywords>"`). Product keywords are not a brand. Say so in `DESIGN.md`: `Research skipped: approved by <name>, <reason>`.
4. If the product needs photos and none were given, ask once: stock (default) or generated. Record the answer under `## Images` in `DESIGN.md` (section 6 of the skill).
5. Enforce `.agents/skills/anti-ai-ui/SKILL.md` craft standards (zero emojis, zero sparkles, contextual navigation, tactile affordances, authentic domain data).
6. Verify `./DESIGN.md` with `.agents/scripts/ui-taste-check.sh`, request QA audit, and unblock frontend work once approved.

Product or brand: $ARGUMENTS

If no input is given, infer the product from `docs/PROJECT_REQUIREMENTS.md` and confirm it with the human before researching.
