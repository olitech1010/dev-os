---
name: ship
description: Safety check before the app goes live
agent: security
triage_level: STANDARD
workflow: direct
argument-hint: "[folder]"
---

Check the app for the mistakes that most often hurt a project on its first day online.

1. Run `devos ship` in the project root, or in the folder given: $ARGUMENTS
   (`npx @olives/devos ship` when `devos` is not installed). It is offline and changes nothing.
2. Explain each finding in plain language, serious ones first: what could happen, which file and line, and what you would change. Say which "Please check" items you looked at and found to be fine, and why.
3. Never print or repeat a secret value. Refer to it by variable name and file.
4. Propose the fixes and wait for the person to approve them before editing anything. Database changes go in a new migration; never edit an applied one, and never run it against a live database yourself.
5. A leaked key stays leaked after the code is fixed. Tell the person which keys to change in the provider's dashboard; only they can do that.
6. After the approved fixes, run `devos ship` again and report what is left.

A clean result means these checks found nothing, not that the app is secure. For a full review, propose `devos secure --full --dry-run`.
