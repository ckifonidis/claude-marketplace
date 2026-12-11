# Workflow: configure handoff deployment tasks

Adds (or changes) the `handoff.tasks` block of a handoff stage in **one member's** `component.json`, so every handoff package for that stage carries the steps file: the receiving team's pipeline payloads, rendered for the release, as one JSON array in execution order. Every key is documented in [../references/config-schema.md](../references/config-schema.md) ("Handoff deployment tasks"); the rendering, the placeholders and the destination-tag rules in `promote/references/handoff-package.md`.

Run it when `init-component` reaches a handoff stage and the user wants deployment steps, when `promote` finds a handoff stage without tasks and the user accepts the offer, or when the user asks to set up or change a component's deployment steps.

Engine commands are named here by command only; run each one exactly as shown in the `SKILL.md` "Engine invocation" section. This file never shows an invocation.

## Ground rules

- **The receiving team's real payloads are the source.** Field names, their spelling and casing, which fields exist and their literal values come from example payloads the user pastes (from a past request, the receiving team's pipeline definition, or their documentation) — never from a guess or another organisation's convention. Every value is confirmed by the user before it is written.
- **Copy values exactly.** Registry, subscription, resource-group, app and repository names keep the case the example shows. Two fields that look alike (a registry *name* and its lower-case *login server*) are two variables, not one.
- **The engine stays generic.** Organisation-specific names live only in this block, as templates and variables.
- **Write only after explicit confirmation, only in the member's working tree, and never commit.** Skills never hand-write a final structured file: write the draft, then `format --include-members` makes it canonical and `validate-config` proves it.
- **No secrets.** A payload carries pipeline parameters only. If an example holds a credential, leave the field out or ask the receiving team how their pipeline gets it; never write or repeat the value.

## Step 1: Locate the member and the stage

1. Run `validate-config`. The member must be `available` and the stage must be a `handoff` stage in the member's `component.json` (otherwise run `init-component` first).
2. List the stage's targets in declared order. Every target gets exactly one `targets[]` entry; their order is the order the per-target steps run in (e.g. the primary region first). Ask whether that order is right.
3. If another member of the workspace already declares `handoff.tasks` for the same stage and the same receiving team, offer it as the starting point: same `destinationTag` rule, same task names and templates, new variable values. Most components of one team differ only in names.

## Step 2: Collect one example payload per step

Ask the user for one real example of each step the receiving team runs, for one past release — e.g. "copy repository", then per region "copy image", "set image", "set configuration". For each example:

1. Name the task (`copy-repo`, `copy-image`, …) and decide **shared** (run once per release, e.g. copying the repository) or **perTarget** (run once per target, e.g. per region).
2. Classify every field:

| Kind | Where it goes | Examples |
|---|---|---|
| fixed for the component | `variables` → `{var.<name>}` | project, repository, the source registry and its subscription, the destination subscription |
| differs per target | the target's `values` → `{var.<name>}` | app name, resource group, destination registry and login server, config path, config file name |
| differs per release | a placeholder | `{source.repository}`, `{source.tag}`, `{destination.tag}`, `{commit.shortSha}` |
| a constant of the receiving pipeline | kept literal in the payload | `"override": false`, `"slot": false`, `"tag": ""` |

3. Composite strings stay templates: `"{var.destinationLoginServer}/{source.repository}:{destination.tag}"`.
4. Read the per-target values from sources, not patterns: `discover` (or read-only cloud CLI listings the user runs) for app names and resource groups; the member repository for config paths and file names (check each one exists with Glob, and that each target's path holds the file its `configFile` names — regions often differ, e.g. `settings.Production.json` in one folder and `settings.PROD.json` in another). Ask the user for anything neither shows (e.g. a registry the user's login cannot list).

## Step 3: Choose the destination-tag rule

Run `status` for the component and read the tags the handoff stage runs now, then ask the user how a release is tagged there:

| What the stage runs | Rule |
|---|---|
| the same commit-sha tag the upstream stage runs (`3f9a2c1` in both) | `source-tag` |
| hand-rolled versions (`v1.0.19`) the team bumps per release | `next-version` — the engine suggests the next one; the user confirms it at handoff time |
| the git tag on the released commit (`v2.0.0` → `2.0.0`) | `git-tag` (the stage's tag convention must be `git-tag`) |

When the upstream stage publishes a mutable tag (e.g. `latest`), the stage or the component must declare tag convention `none` for that stage (a confirmed `tagConventionOverrides` entry): the package then records the image as unproven, and the user confirms the commit.

## Step 4: Draft, confirm, write, format, validate

1. Show the complete draft `handoff.tasks` block in the key order of `config-schema.md`, the absolute path of the `component.json`, and the steps it will render in order (`1. copy-repo`, `2. copy-image [we]`, …). Ask for explicit confirmation. No confirmation → write nothing.
2. Write the block into the stage's `handoff` object exactly as confirmed.
3. Run `format --include-members` (the user's confirmation covers re-formatting; it re-renders canonically without changing a value), then `validate-config`. Exit **24** names the offending key — an unknown placeholder, a `{var.<name>}` some target lacks, a stage target without an entry, a value shadowing a shared variable, `{target}` in a shared task, or a rule the stage's tag convention does not allow. Fix the draft with the user and repeat.

## Step 5: Prove it against the examples

The steps file is rendered by `handoff-package` (the `promote` skill's package path). After the next package, or a package for a past release the user names, compare its steps file field by field with the examples from Step 2: only the release-dependent fields (tags, image repository) may differ. A difference anywhere else is a wrong variable or template — fix it here, then build the package again.

## Step 6: Hand over

Tell the user to commit `.release-radar/component.json` **in the member repository** (or, if the workspace keeps release-radar files out of git, that the file stays local). Do not commit, stage or push anything.
