# release-radar plugin changelog

This changelog tracks the plugin version in `.claude-plugin/plugin.json` and the marketplace
entry. The bundled engine has a separate [changelog](CHANGELOG.md).

Entries follow [Keep a Changelog](https://keepachangelog.com/) and appear newest first.
A major release removes or renames a skill or breaks a workflow. A minor release adds a
capability. A patch release fixes existing behavior or documentation.

## [0.2.0] — 2026-12-11

Deployment steps in handoff packages, over the bundled engine 0.2.0.

### Added
- **`deployment-status`**: `workflows/configure-handoff-tasks.md` — declares or changes a handoff stage's
  `handoff.tasks` from example payloads the user pastes (one per step the receiving team runs): classifies each
  field as a component variable, a per-target value, a release placeholder or a pipeline constant, offers a
  sibling member's block as the starting point, picks the destination-tag rule from what the stage runs, and
  writes through draft → confirm → `format --include-members` → `validate-config`; the first rendered steps
  file is compared field by field with the examples. `init-component` offers it on handoff stages.
- **`promote`** (package path): step 2b in `workflows/assemble-handoff.md` — offers the configuration workflow
  when no tasks are declared, confirms a `next-version` suggestion (or passes the user's tag with
  `--destination-tag`), and reports the destination tag, the steps file and its numbered steps, and every
  warning. An upstream stage with tag convention `none` no longer stops the package path; the image is
  reported as unproven.
- References: `handoff-package.md` ("Deployment steps": layout, placeholders, destination-tag rules, blocking
  findings), `config-schema.md` ("Handoff deployment tasks" with an example), `file-formats.md` (steps file,
  new manifest fields, never-rewritten list), `exit-codes.md` and `workspace-model.md` (the current
  `component.json` is used on the package path).

### Changed
- `promote` hard rule 7: the steps file (pipeline parameters, never settings values) may be shown; settings
  files and their copies still never are.

## [0.1.0] — 2026-11-25

Initial marketplace release. Ships Release Radar engine `0.1.0` for Node.js 20 or later.

### Added

- `deployment-status` reports container images and Git revisions across stages, compares
  targets with Azure DevOps pipeline history and runs configured application checks on request.
- `change-risk` reviews promotion or commit ranges using the workspace and component
  checklists. Settings comparisons identify changed keys and keep values out of the report.
- `promote` previews a team-owned Azure DevOps pipeline action and asks for confirmation
  before queuing it. Handoff stages produce a package for the receiving team.
