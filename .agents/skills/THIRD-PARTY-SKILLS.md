# Third-party skills

This directory contains vendored third-party skills, installed with the official
`skills` CLI. Provenance and integrity are pinned in `skills-lock.json` (commit
SHA + content hash per skill). Do not edit these skills in place; upstream
changes come through `npx skills update`. To restore from the lockfile:
`npx skills install`.

Masar-specific skills (`masar-*`) are authored in this repo and are not covered
by the lockfile.

## Addy Osmani — agent-skills

- Source: <https://github.com/addyosmani/agent-skills>
- Licence: MIT
- Pinned commit: `702dac3bb2282d8c88c003acb15070e21331cd08`
- Installed skills: api-and-interface-design, browser-testing-with-devtools,
  ci-cd-and-automation, code-review-and-quality, code-simplification,
  constraint-driven-development, context-engineering, debugging-and-error-recovery,
  deprecation-and-migration, documentation-and-adrs, doubt-driven-development,
  frontend-ui-engineering, git-workflow-and-versioning, incremental-implementation,
  planning-and-task-breakdown, security-and-hardening, shipping-and-launch,
  source-driven-development, spec-driven-development, test-driven-development,
  using-agent-skills

## Matt Pocock — skills

- Source: <https://github.com/mattpocock/skills>
- Licence: MIT
- Pinned commit: `688f28b1fffc493a91d0d92f4a41ec1a8a853194`
- Installed skills: codebase-design, domain-modeling, grilling, grill-me,
  grill-with-docs, handoff, improve-codebase-architecture, writing-for-agents
