# Music Style Skills

A standalone Agent Skill library for style-aware composition and arrangement in Agent Music Workstation.

Each style is packaged as an independent standard skill directory. The top-level `SKILL.md` contains only invocation metadata, workflow, and reference routing. Detailed genre knowledge lives under `references/` and is loaded only when needed.

## Included skills

- `shoegaze/`
- `midwest-emo/`
- `metal/`
- `post-rock/`
- `pop/`
- `rap/`

## Package contract

Each style follows this shape:

```text
<style>/
  SKILL.md
  references/
    style-guide.md
```

`SKILL.md` must contain YAML frontmatter with at least:

```yaml
---
name: <directory-name>
description: <model-facing trigger description>
---
```

The skill body should:

1. define a short execution workflow;
2. offer the `style-guide` reference when the agent needs more detail;
3. preserve existing musical material when it already serves the requested direction;
4. keep style knowledge separate from DAW, MCP, filesystem, rendering, or export implementation details.

## Design principle

A style is not a fixed recipe. Each skill describes a **style centroid**: a cluster of musical decisions that commonly makes a piece read as that genre. Treat rules as weighted tendencies rather than hard constraints.

The skills distinguish **identity-bearing structure** from surface descriptors. Shoegaze is not simply “guitar + reverb,” post-rock is not simply “slow + crescendo,” metal is not simply “distortion + minor key,” and rap is not simply “808 + hi-hat.”

For hybrids, keep one style as the form/identity anchor and borrow only the signature variables needed from supporting styles. Avoid averaging every trait from both genres.

When the user cites an artist or track, translate the reference into craft variables such as groove, harmonic density, guitar language, vocal role, arrangement density, form pacing, energy curve, and production-era cues. Do not reproduce recognizable melodies, riffs, lyrics, samples, or a specific vocal identity.

## Read a skill through MCP

The agent decides whether to use these read-only tools. A genre name in chat does not trigger a lookup. None of these calls require an open project or grant permission to edit one.

1. `searchSkills({"query":"后摇"})` returns `skills` with `skillId`, `name`, `description`, and `tags`. English and Chinese keywords are supported. Omit `query` to browse all six skills. Unmatched searches return an empty list.
2. `getSkill({"skillId":"style.post-rock"})` returns the workflow in `instructions` and the available `references`. It does not include the full guide.
3. `getSkillReference({"skillId":"style.post-rock","referenceId":"style-guide"})` returns the Markdown guide in `content`.

Unknown IDs and unavailable documents return a tool error. Use another result or continue without the guide. File paths are not accepted.

To add a style, register its slug, display name and search tags in `apps/workstation/src/core/mcp/skill-library.ts`. Keep `name` and `description` on separate single lines in that order. Rebuild the desktop to embed updated Markdown in Music Core. The source CLI reads these same files directly.

## Verification and quality gate

Any changes or additions to Agent Skills must pass the full workspace gate:

```bash
pnpm check
```

Do not rely only on package-local test/typecheck (e.g. `pnpm --filter @agent-music/agent test`), as workspace-level ESLint rules (such as `restrict-template-expressions`, `no-unnecessary-condition`, and `no-misused-promises`) and Prettier formatting are enforced across all test and runtime code at the root level.

## Scope

These files describe durable genre conventions, not live scene trends. Current microgenre terminology and current artist/production trends should be verified separately when freshness matters.

See `SOURCES.md` for open-source research inputs and attribution.
