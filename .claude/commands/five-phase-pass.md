---
description: Propagate a foundational Snapmatch change through the current app, generator template, validation, documentation, and final audit.
---

Follow `.claude/skills/five-phase-pass/SKILL.md`.

1. Update the selected `apps/<name>` workspace if one exists.
2. Update the reusable source under `turbo/generators/templates/app/`.
3. Run `bash scripts/check-template.sh` and any focused app checks.
4. Update README, AGENTS.md, and the owning skill.
5. Audit for stale names and deleted workspace references, then run the relevant repository gate.

Keep domain mechanics and game content out of the generator template. Never commit
`apps/test-project`.
