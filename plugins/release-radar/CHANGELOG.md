# Release Radar engine changelog

This changelog tracks the engine version in `engine/VERSION`. The
[plugin changelog](PLUGIN_CHANGELOG.md) records marketplace releases.

## [0.2.0] — 2026-12-11

Handoff packages can now carry the receiving team's deployment steps. Additive: every 0.1.0 file stays valid
and canonical, every exit code keeps its meaning.

### Added
- **`component.json` `stages.<stage>.handoff.tasks`** (optional, handoff stages only): the receiving team's
  pipeline payloads as templates — `destinationTag` (`next-version` | `git-tag` | `source-tag`), shared
  `variables`, ordered `shared[]` and `perTarget[]` tasks (`{ name, payload }`), and `targets[]` (every stage
  target exactly once, in rendering order, with its own `values`). Payload strings use the closed placeholder
  set `{component}`, `{commit.sha}`, `{commit.shortSha}`, `{source.reference}`, `{source.registry}`,
  `{source.registryName}`, `{source.repository}`, `{source.tag}`, `{source.digest}`, `{destination.tag}`,
  `{target}` (perTarget only) and `{var.<name>}`. Validated at load (exit 24 at the offending key): unknown or
  malformed tokens, undefined variables per target, missing or unknown targets, shadowed variables, duplicate
  task names, empty payloads, and rule/convention mismatches (`git-tag` needs a git-tag convention;
  `next-version` refuses a `sha` convention). The engine knows no organisation-specific field name.
- **Steps file** `<component>-steps.json` in the handoff package: ONE plain JSON array of the rendered payloads
  in execution order (shared tasks, then every perTarget task per target in declared order). Rendering is all
  or nothing — a token without a value is a blocking finding (exit 23) naming the token and the steps using it,
  and no steps file is written. The file is canonical, hashed in the manifest and never rewritten; `format
  --check` reports it as kind `handoff-steps` ("steps file differs from the manifest", "steps file missing").
- **Destination tag**: `source-tag` keeps the upstream image's tag; `git-tag` takes the single `<prefix>*` git
  tag on the promoted commit (`git tag --points-at`), prefix stripped; `next-version` suggests the highest
  version-like tag the handoff stage's targets run plus one on the last number, width kept. Undeterminable →
  blocking. `handoff-package --destination-tag <tag>` overrides any rule (`source: "operator"`); it is exit 64
  without declared tasks or for an illegal image tag.
- **Manifest fields** (optional, additive): `image.commitProof` (`tag-resolved` | `unproven`), `warnings[]`
  (sorted, non-blocking findings), `tasks` (`destinationTag { rule, value, source, derivedFrom }`,
  `stepsFile { file, sha256, bytes }` or `null`, `steps[] { name, target }` labelling the array elements).
  The `--json` report gains `warnings` and `tasks` (with each step's payload).

### Changed
- **`handoff-package` reads the stage declaration** (targets, `settingsFiles`, `beforePromote`, `tasks`) from
  the member's **current** `component.json`, no longer from the file at the promoted commit: the release is
  the image the upstream stage runs, and release configuration added after that commit must apply. Settings
  file bytes are still read at the promoted commit.
- **An upstream stage with tag convention `none`** whose targets are all found no longer blocks the package:
  the image is recorded with `commitProof: "unproven"` and a warning (the promoted commit is the operator's
  confirmed statement); a mutable source tag used by the steps gets a second warning. Every other unresolved
  upstream stage still blocks.

## [0.1.0] — 2026-11-25

### Added

- Workspace and component configuration, an index for locating workspaces, deployment
  snapshots and comparisons between release stages.
- Container image and revision reporting for Azure App Service, Azure Container Apps,
  Kubernetes, Docker Compose and configured commands. Application checks can verify HTTP
  responses, running versions and smoke-test results.
- Azure DevOps run history, drift detection and a confirmed pipeline action tied to a
  previewed Git revision and parameter set.
- Settings comparisons by key and handoff packages with source revisions and file hashes.
