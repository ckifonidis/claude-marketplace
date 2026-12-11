/**
 * `handoff-package` (spec requirements 12, 15, 35, 39, 64, 73; plan Phase 8). Writes ONLY the
 * engine's own package directory in the workspace repository; nothing remote is touched, nothing
 * is triggered, and no settings-file content is ever printed.
 *
 * `handoff-package --workspace <path> <component> --stage <handoff stage> --commit <sha>
 *   [--destination-tag <tag>] [--json]`
 *
 * - `--commit` (the promoted commit) is REQUIRED — it is never defaulted to the upstream stage's
 *   deployed commit. It must be 7–40 hex characters naming a commit in the member's clone (64).
 *   The skill passes the commit the user confirmed (normally what the upstream stage runs, from
 *   `status`); the engine then proves it with a live read and records any mismatch as blocking.
 * - `--stage` must be a `handoff` stage (exit 26 otherwise), decided from configuration before any
 *   adapter call (like the run gate's refusals, plan D27).
 * - `--destination-tag` (a legal image tag, 64 otherwise) is accepted only when the component
 *   declares deployment tasks for the stage (64 otherwise); see "Deployment task payloads".
 *
 * Order: arguments (64) → names (64) → canonical load (24, 29) → handoff-mode refusal (26) →
 * commit in the clone (64) → the component declaring the stage `null` (26) →
 * `--destination-tag` without declared tasks (64) → ONE live read of the upstream stage and the
 * handoff stage (adapter preflight 20/21, fail-whole-run) → package written → retention for this
 * (component, stage) pair.
 *
 * Package contents (handoff.ts has the manifest key order):
 * - the image reference, repository, tag and digest (or "digest unknown") of what the UPSTREAM
 *   stage (the one before the handoff stage) runs, read live — recorded only when that stage
 *   resolves to exactly the promoted commit (`commitProof: "tag-resolved"`) or declares tag
 *   convention `none` (`commitProof: "unproven"`, see below), and its targets agree on the image;
 * - each declared settings file of the stage copied VERBATIM from `git cat-file blob <commit>:<path>`, with its sha256, byte length and source
 *   commit in the manifest;
 * - the settings diff between the commit the handoff stage runs now and the promoted commit
 *   ("not-compared", with the reason, when the handoff stage's commit cannot be resolved);
 * - both `beforePromote` pointers (workspace and component) and the receiving owner;
 * - literal-secret warnings by KEY POINTER only (settings-diff.ts heuristic);
 * - the deployment task payloads, when declared.
 *
 * ## Which component.json
 * The release is defined by the image the upstream stage runs; `component.json` is release
 * configuration, not part of the promoted code. So the whole stage declaration — targets, the
 * settings-file list, `beforePromote` and the deployment tasks — comes from the member's CURRENT
 * (working-tree, canonical) `component.json`, and never from the file at the promoted commit (which
 * may predate it). Only the settings files' BYTES are read at the promoted commit; a declared path
 * that does not exist there is a blocking finding.
 *
 * ## Upstream stages without a tag convention
 * When every target of the upstream stage is found but its effective tag convention is `none`
 * (its tags say nothing about the commit — e.g. a mutable `latest`), nothing can prove which commit
 * the image was built from. The image is still recorded, with `commitProof: "unproven"` and a
 * warning: the promoted commit is the operator's statement, which the skill must have confirmed.
 * Every other unresolved upstream stage stays a blocking finding.
 *
 * ## Deployment task payloads
 * When the member's `component.json` (so a block the skill has just written is used at once) declares
 * `stages.<stage>.handoff.tasks`, the package gets ONE steps file, `<component>-steps.json`: a plain
 * JSON array of the rendered task payloads in execution order — the shared tasks first, then, for
 * each `targets[]` entry in its declared order, every perTarget task (the manifest's `tasks.steps[]`
 * labels each element). Payload string values are rendered from the templates:
 * - `{component}`, `{commit.sha}`, `{commit.shortSha}` (7 characters);
 * - `{source.reference}` (without an App Service `DOCKER|` prefix), `{source.registry}` (the host as
 *   written), `{source.registryName}` (the host's first label), `{source.repository}` (the path
 *   without registry, tag and digest), `{source.tag}`, `{source.digest}` — the upstream image;
 * - `{destination.tag}` — `--destination-tag` when given (source "operator"); otherwise derived by
 *   the declared rule (source "derived"): `git-tag` → the single local git tag
 *   `<gitTagPrefix><value>` pointing at the promoted commit, as `<value>` (the stage's git-tag
 *   convention resolves it back after deployment; with `--destination-tag` the tag must be one of
 *   them); `next-version` → the highest version-like tag (`<non-digits><n>[.<n>…]`) the handoff
 *   stage's targets run now, its last number plus one — a SUGGESTION the skill confirms;
 *   `source-tag` → the upstream image's own tag (e.g. a commit-sha tag kept across stages);
 * - `{target}` (perTarget tasks) and `{var.<name>}` (shared `variables`, then the target's `values`).
 * Rendering is all or nothing: a used placeholder that cannot be determined is a blocking finding
 * naming it and the tasks using it, and no steps file is written.
 *
 * ## Blocking findings
 * A settings path missing at the promoted commit is a BLOCKING FINDING, not a config error (35):
 * the package is still written — with `complete: false` and the finding in `blocking[]` — so the
 * evidence is on disk, and the run exits **23** (a declared artefact does not exist; the full report
 * is printed). The same applies when no image can be determined for the promoted commit (no
 * upstream stage, upstream not deployed / missing / inconsistent / unresolved, upstream running a
 * different commit, or upstream targets disagreeing on the image), when the destination tag cannot
 * be determined, and when the deployment tasks cannot be rendered. The skill must not hand over an
 * incomplete package. No blocking finding → exit 0. Warnings never block.
 */

import { join } from "node:path";
import { argumentError } from "../args.js";
import { TARGET_PLACEHOLDER, effectiveTagConvention, taskVariableOf, type HandoffTasks, type Stage, type TagConvention, type TaskPlaceholder } from "../config.js";
import { EXIT, EngineError } from "../errors.js";
import { engineVersion } from "../engine-info.js";
import { canonicalize, render, t } from "../format.js";
import { tagsPointingAt } from "../git.js";
import {
  DIGEST_UNKNOWN,
  MANIFEST_FILE,
  STEPS_FILE_SUFFIX,
  nextPackageDir,
  pruneHandoffPackages,
  sha256,
  writeHandoffPackage,
  type HandoffManifest,
  type PackageCopy,
  type PackageTaskFile,
} from "../handoff.js";
import { parseImage } from "../image.js";
import { effectiveDigest, type ObservedTarget } from "../lifecycle.js";
import type { PreflightReport } from "../observe.js";
import { analyzeSettings, diffSettingsFile } from "../settings-diff.js";
import { observeStages, resolveLocalEndpoint, settingsBytesAt, stageCommit, type StageObservation } from "../stage-commit.js";
import { loadWorkspace, loadWorkspaceSkeleton, requireAvailableMember, type AvailableMember } from "../workspace.js";
import type { CommandContext, CommandOutput } from "./types.js";

/** Parsed `handoff-package` options. */
export interface HandoffOptions {
  readonly workspace: string;
  readonly component: string;
  readonly stage: string;
  readonly commit: string;
  /** `--destination-tag`, or `null`. */
  readonly destinationTag: string | null;
  readonly json: boolean;
}

/** The manifest's deployment-task block. */
type ManifestTasks = NonNullable<HandoffManifest["tasks"]>;

/** One rendered step in the `--json` report (the payload is printed: it holds configuration, never settings values). */
export interface ReportedStep {
  readonly name: string;
  readonly target: string | null;
  readonly payload: unknown;
}

/** The `handoff-package --json` document (schemaVersion 1, additive). Settings-file contents and hashes are not part of it. */
export interface HandoffReport {
  readonly schemaVersion: 1;
  readonly engineVersion: string;
  readonly command: "handoff-package";
  readonly generatedAt: string;
  readonly workspace: { readonly root: string; readonly file: string };
  readonly component: string;
  readonly stage: string;
  readonly receivingOwner: string;
  readonly promotedCommit: string;
  readonly package: { readonly dir: string; readonly manifest: string };
  readonly complete: boolean;
  readonly blocking: readonly string[];
  readonly image: HandoffManifest["image"];
  readonly files: readonly { readonly path: string; readonly bytes: number; readonly sourceCommit: string }[];
  readonly settingsDiff: HandoffManifest["settingsDiff"];
  readonly beforePromote: HandoffManifest["beforePromote"];
  readonly literalSecretWarnings: HandoffManifest["literalSecretWarnings"];
  /** Non-blocking findings (since engine 0.2.0). */
  readonly warnings: readonly string[];
  /** The deployment tasks, or `null` when the component declares none for the stage (since engine 0.2.0). */
  readonly tasks: {
    readonly destinationTag: ManifestTasks["destinationTag"];
    /** The steps file (`<package>/<component>-steps.json`), or `null` when the steps could not be rendered. */
    readonly stepsFile: string | null;
    /** The steps in execution order — the array elements of the steps file, labelled. */
    readonly steps: readonly ReportedStep[];
  } | null;
  readonly preflight: readonly PreflightReport[];
  readonly retention: { readonly keep: number; readonly kept: readonly string[]; readonly deleted: readonly string[] };
  readonly outcome: { readonly exitCode: number; readonly result: "OK" | "FAIL"; readonly phase: string };
}

/** A legal image tag (distribution/reference). */
const IMAGE_TAG = /^[\w][\w.-]{0,127}$/;
/** A version-like tag: a non-digit prefix, then dot-separated numbers, nothing after. */
const VERSION_TAG = /^(\D*)(\d+(?:\.\d+)*)$/;

/** The reference without its `@digest` and `:tag` suffixes, exactly as written. */
export function repositoryOf(reference: string): string {
  const withoutDigest = reference.split("@")[0] as string;
  const slash = withoutDigest.lastIndexOf("/");
  const colon = withoutDigest.lastIndexOf(":");
  return colon > slash ? withoutDigest.slice(0, colon) : withoutDigest;
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

type RunningTarget = ObservedTarget & { reading: { image: { kind: "image"; raw: string; tag: string | null } } };

function isRunningImage(target: ObservedTarget): target is RunningTarget {
  return target.reading.status === "found" && target.reading.image?.kind === "image";
}

/** True when every target of the stage was found and its tag convention is `none`. */
function declaresNoConvention(observation: StageObservation): boolean {
  const targets = observation.targets ?? [];
  return targets.length > 0 && targets.every((target) => target.reading.status === "found" && target.commit?.status === "no-convention");
}

/** The image the upstream stage runs for the promoted commit, or the blocking reason. */
function upstreamImage(
  upstream: Stage | null,
  observation: StageObservation | undefined,
  promotedSha: string,
): { image: HandoffManifest["image"]; blocking: string | null; warning: string | null } {
  if (upstream === null || observation === undefined) return { image: null, blocking: "no upstream stage before the handoff stage: there is no built image to hand off", warning: null };
  const commit = stageCommit(upstream.name, observation);
  let commitProof: "tag-resolved" | "unproven";
  if (commit.status === "resolved") {
    if (commit.sha !== promotedSha) {
      return { image: null, blocking: `image unknown: upstream stage "${upstream.name}" runs ${short(commit.sha)}, not the promoted commit ${short(promotedSha)}`, warning: null };
    }
    commitProof = "tag-resolved";
  } else if (commit.status === "unresolved" && declaresNoConvention(observation)) {
    commitProof = "unproven";
  } else {
    return { image: null, blocking: `image unknown: upstream stage "${upstream.name}" — ${commit.detail}`, warning: null };
  }
  const running = (observation.targets ?? []).filter(isRunningImage);
  const references = new Set(running.map((target) => `${repositoryOf(target.reading.image.raw)}\u0000${target.reading.image.tag ?? ""}`));
  if (running.length === 0 || references.size !== 1) {
    return { image: null, blocking: `image unknown: the targets of upstream stage "${upstream.name}" do not agree on one image reference`, warning: null };
  }
  const digests = new Set(running.map((target) => effectiveDigest(target.reading)).filter((digest): digest is string => digest !== null));
  if (digests.size > 1) return { image: null, blocking: `image unknown: the targets of upstream stage "${upstream.name}" run different digests`, warning: null };
  const first = [...running].sort((a, b) => (a.name < b.name ? -1 : 1))[0] as RunningTarget;
  const reference = first.reading.image.raw.trim();
  const image = {
    sourceStage: upstream.name,
    reference,
    repository: repositoryOf(reference),
    tag: first.reading.image.tag,
    digest: [...digests][0] ?? DIGEST_UNKNOWN,
    targets: running.map((target) => target.name).sort(),
    commitProof,
  };
  const warning =
    commitProof === "unproven"
      ? `upstream stage "${upstream.name}" declares tag convention "none": nothing proves its image ${reference} was built from the promoted commit ${short(promotedSha)} — that is the operator's statement`
      : null;
  return { image, blocking: null, warning };
}

// ---------------------------------------------------------------------------
// Destination tag

interface DestinationResult {
  readonly tag: ManifestTasks["destinationTag"];
  readonly blocking: string | null;
  readonly warnings: string[];
}

function deployedTags(observation: StageObservation | undefined): { target: string; tag: string | null }[] {
  return (observation?.targets ?? []).filter(isRunningImage).map((target) => ({ target: target.name, tag: target.reading.image.tag }));
}

function compareParts(a: readonly bigint[], b: readonly bigint[]): number {
  for (let index = 0; index < a.length; index++) {
    const left = a[index] as bigint;
    const right = b[index] as bigint;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

/** The next-version suggestion from what the handoff stage's targets run now. */
function nextVersion(stageName: string, deployed: readonly { target: string; tag: string | null }[]): { value: string | null; derivedFrom: string | null; blocking: string | null; warnings: string[] } {
  const warnings: string[] = [];
  const versions: { target: string; tag: string; prefix: string; numbers: string[]; parts: bigint[] }[] = [];
  for (const { target, tag } of deployed) {
    const match = tag === null ? null : VERSION_TAG.exec(tag);
    if (tag === null || match === null) {
      warnings.push(`target ${target} of stage "${stageName}" runs ${tag === null ? "a digest-pinned image" : `tag "${tag}"`}, which is not version-like: not used for the next-version suggestion`);
      continue;
    }
    const numbers = (match[2] as string).split(".");
    versions.push({ target, tag, prefix: match[1] as string, numbers, parts: numbers.map((number) => BigInt(number)) });
  }
  if (versions.length === 0) {
    const seen = deployed.length === 0 ? "none of its targets runs an image" : `its targets run ${deployed.map((entry) => entry.tag ?? "a digest-pinned image").join(", ")}`;
    return { value: null, derivedFrom: null, blocking: `destination tag unknown: stage "${stageName}" runs no version-like tag to continue from (${seen}); pass --destination-tag <tag>`, warnings };
  }
  const listing = versions.map((entry) => `${entry.target}: ${entry.tag}`).join(", ");
  if (new Set(versions.map((entry) => `${entry.prefix}\u0000${entry.parts.length}`)).size > 1) {
    return { value: null, derivedFrom: null, blocking: `destination tag unknown: the targets of stage "${stageName}" run differently shaped version tags (${listing}); pass --destination-tag <tag>`, warnings };
  }
  const highest = [...versions].sort((a, b) => compareParts(b.parts, a.parts))[0] as (typeof versions)[number];
  if (new Set(versions.map((entry) => entry.tag)).size > 1) {
    warnings.push(`the targets of stage "${stageName}" run different versions (${listing}); the suggestion continues from the highest, ${highest.tag}`);
  }
  const last = highest.numbers[highest.numbers.length - 1] as string;
  const bumped = ((highest.parts[highest.parts.length - 1] as bigint) + 1n).toString().padStart(last.length, "0");
  return { value: `${highest.prefix}${[...highest.numbers.slice(0, -1), bumped].join(".")}`, derivedFrom: highest.tag, blocking: null, warnings };
}

/** The destination tag by the declared rule, or `--destination-tag`. @throws EngineError 21 when git fails. */
function destinationTag(
  rule: HandoffTasks["destinationTag"],
  operatorTag: string | null,
  stageName: string,
  observation: StageObservation | undefined,
  member: AvailableMember,
  promotedSha: string,
  convention: TagConvention,
  timeoutMs: number,
  image: HandoffManifest["image"],
): DestinationResult {
  const deployed = deployedTags(observation);
  if (rule === "git-tag") {
    if (convention.type !== "git-tag") throw new EngineError(EXIT.INTERNAL, "tasks", `destinationTag "git-tag" on stage "${stageName}" without a git-tag convention (validation should have refused it)`);
    const prefix = convention.gitTagPrefix;
    const tags = tagsPointingAt(member.clone, promotedSha, prefix, timeoutMs);
    if (!Array.isArray(tags)) throw new EngineError(EXIT.SOURCE, "git", tags.error);
    const candidates = tags.map((tag) => ({ tag, value: tag.slice(prefix.length) })).filter((candidate) => IMAGE_TAG.test(candidate.value));
    const unknown = (blocking: string): DestinationResult => ({ tag: { rule, value: null, source: null, derivedFrom: null }, blocking, warnings: [] });
    if (operatorTag !== null) {
      const chosen = candidates.find((candidate) => candidate.value === operatorTag);
      if (chosen === undefined) {
        const there = candidates.length === 0 ? "" : ` (tags there: ${candidates.map((candidate) => candidate.tag).join(", ")})`;
        return unknown(`destination tag unknown: --destination-tag ${operatorTag} needs the git tag "${prefix}${operatorTag}" on the promoted commit ${short(promotedSha)}, or stage "${stageName}"'s git-tag convention cannot resolve it after deployment${there}`);
      }
      return { tag: { rule, value: operatorTag, source: "operator", derivedFrom: chosen.tag }, blocking: null, warnings: [] };
    }
    if (candidates.length === 0) {
      return unknown(`destination tag unknown: no git tag "${prefix}*" points at the promoted commit ${short(promotedSha)} in the local clone — tag the release (or fetch its tags), or pass --destination-tag <tag>`);
    }
    if (candidates.length > 1) {
      return unknown(`destination tag unknown: several git tags point at the promoted commit ${short(promotedSha)} (${candidates.map((candidate) => candidate.tag).join(", ")}); pass --destination-tag <tag> naming one`);
    }
    const only = candidates[0] as { tag: string; value: string };
    return { tag: { rule, value: only.value, source: "derived", derivedFrom: only.tag }, blocking: null, warnings: [] };
  }
  if (operatorTag !== null) {
    const warnings = deployed.filter((entry) => entry.tag === operatorTag).map((entry) => `destination tag ${operatorTag} is what target ${entry.target} of stage "${stageName}" already runs`);
    if (rule === "source-tag" && image !== null && image.tag !== null && image.tag !== operatorTag) {
      warnings.push(`--destination-tag ${operatorTag} differs from the upstream image's tag ${image.tag} that rule "source-tag" keeps`);
    }
    return { tag: { rule, value: operatorTag, source: "operator", derivedFrom: null }, blocking: null, warnings };
  }
  if (rule === "source-tag") {
    if (image === null) return { tag: { rule, value: null, source: null, derivedFrom: null }, blocking: "destination tag unknown: rule \"source-tag\" keeps the upstream image's tag, and there is no image (see the image finding)", warnings: [] };
    if (image.tag === null) return { tag: { rule, value: null, source: null, derivedFrom: null }, blocking: `destination tag unknown: rule "source-tag" keeps the upstream image's tag, but ${image.reference} is pinned by digest only; pass --destination-tag <tag>`, warnings: [] };
    const warnings = image.commitProof === "unproven" ? [`rule "source-tag" gives stage "${stageName}" the tag "${image.tag}", which says nothing about the commit (upstream tag convention "none")`] : [];
    return { tag: { rule, value: image.tag, source: "derived", derivedFrom: image.reference }, blocking: null, warnings };
  }
  const next = nextVersion(stageName, deployed);
  return { tag: { rule, value: next.value, source: next.value === null ? null : "derived", derivedFrom: next.derivedFrom }, blocking: next.blocking, warnings: next.warnings };
}

// ---------------------------------------------------------------------------
// Task rendering

interface SourceParts {
  readonly reference: string;
  readonly registry: string | null;
  readonly registryName: string | null;
  readonly repository: string;
  readonly tag: string | null;
  readonly digest: string | null;
}

/** The upstream image split for the `{source.*}` placeholders, or `null` without an image. */
function sourceParts(image: HandoffManifest["image"]): SourceParts | null {
  if (image === null) return null;
  const bare = image.reference.replace(/^DOCKER\|/i, "");
  const parsed = parseImage(bare);
  if (parsed.kind !== "image") return null;
  const path = repositoryOf(bare);
  const registry = parsed.implicitRegistry ? null : path.slice(0, path.indexOf("/"));
  return {
    reference: bare,
    registry,
    registryName: registry === null ? null : (registry.split(/[.:]/)[0] as string),
    repository: registry === null ? path : path.slice(registry.length + 1),
    tag: image.tag,
    digest: image.digest === DIGEST_UNKNOWN ? null : image.digest,
  };
}

function ownValue(record: Readonly<Record<string, string>> | undefined, key: string): string | null {
  return record !== undefined && Object.hasOwn(record, key) ? (record[key] as string) : null;
}

function renderValue(value: unknown, lookup: (token: string) => string | null, missing: (token: string) => void): unknown {
  if (typeof value === "string") {
    return value.replace(/\{[^{}]*\}/g, (token) => {
      const found = lookup(token);
      if (found === null) {
        missing(token);
        return token;
      }
      return found;
    });
  }
  if (Array.isArray(value)) return value.map((item) => renderValue(item, lookup, missing));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renderValue(item, lookup, missing)]));
  }
  return value;
}

interface RenderedStep {
  readonly name: string;
  readonly target: string | null;
  readonly payload: unknown;
}

/** Renders every task in execution order — all, or none with the blocking reason. */
function renderTasks(
  tasks: HandoffTasks,
  component: string,
  promotedSha: string,
  image: HandoffManifest["image"],
  destination: string | null,
): { rendered: RenderedStep[]; blocking: string | null; used: ReadonlySet<string> } {
  const source = sourceParts(image);
  const noImage = "no image (see the image finding)";
  const base = new Map<TaskPlaceholder, { value: string | null; reason: string }>([
    ["{component}", { value: component, reason: "" }],
    ["{commit.sha}", { value: promotedSha, reason: "" }],
    ["{commit.shortSha}", { value: short(promotedSha), reason: "" }],
    ["{source.reference}", { value: source?.reference ?? null, reason: noImage }],
    ["{source.registry}", { value: source?.registry ?? null, reason: source === null ? noImage : "the source reference names no registry" }],
    ["{source.registryName}", { value: source?.registryName ?? null, reason: source === null ? noImage : "the source reference names no registry" }],
    ["{source.repository}", { value: source?.repository ?? null, reason: noImage }],
    ["{source.tag}", { value: source?.tag ?? null, reason: source === null ? noImage : "the source image is pinned by digest only" }],
    ["{source.digest}", { value: source?.digest ?? null, reason: source === null ? noImage : "the source digest is unknown" }],
    ["{destination.tag}", { value: destination, reason: "see the destination-tag finding" }],
  ]);
  const order = [
    ...(tasks.shared ?? []).map((task) => ({ name: task.name, target: null as string | null, payload: task.payload as unknown, values: {} as Readonly<Record<string, string>> })),
    ...tasks.targets.flatMap((entry) => tasks.perTarget.map((task) => ({ name: task.name, target: entry.target as string | null, payload: task.payload as unknown, values: entry.values }))),
  ];
  const missing = new Map<string, string[]>();
  const used = new Set<string>();
  const rendered = order.map((item) => {
    const label = item.target === null ? item.name : `${item.name} (${item.target})`;
    const lookup = (token: string): string | null => {
      used.add(token);
      if (token === TARGET_PLACEHOLDER) return item.target;
      const variable = taskVariableOf(token);
      if (variable !== null) return ownValue(tasks.variables, variable) ?? ownValue(item.values, variable);
      return base.get(token as TaskPlaceholder)?.value ?? null;
    };
    const payload = renderValue(item.payload, lookup, (token) => {
      const users = missing.get(token) ?? [];
      if (!users.includes(label)) users.push(label);
      missing.set(token, users);
    });
    return { name: item.name, target: item.target, payload };
  });
  if (missing.size === 0) return { rendered, blocking: null, used };
  const reasons = [...missing.keys()].sort().map((token) => `${token} — ${base.get(token as TaskPlaceholder)?.reason ?? "no value"} (used by ${(missing.get(token) ?? []).join(", ")})`);
  return { rendered: [], blocking: `deployment tasks not rendered: ${reasons.join("; ")}`, used };
}

// ---------------------------------------------------------------------------
// Command

/** Runs `handoff-package`. @throws EngineError for exits without a report (64, 24, 29, 26, 20, 21, 1). */
export async function runHandoffPackage(options: HandoffOptions, context: CommandContext): Promise<CommandOutput> {
  const skeleton = loadWorkspaceSkeleton(options.workspace);
  const ws = skeleton.workspace;
  if (!ws.members.some((member) => member.name === options.component)) {
    throw argumentError(`unknown component "${options.component}" (members: ${ws.members.map((m) => m.name).join(", ")})`);
  }
  const stageIndex = ws.stages.findIndex((candidate) => candidate.name === options.stage);
  if (stageIndex < 0) throw argumentError(`unknown stage "${options.stage}" (stages: ${ws.stages.map((s) => s.name).join(", ")})`);
  if (!/^[0-9a-f]{7,40}$/i.test(options.commit)) throw argumentError(`--commit ${options.commit}: not a commit sha (7-40 hex characters); the promoted commit is never defaulted`);
  if (options.destinationTag !== null && !IMAGE_TAG.test(options.destinationTag)) {
    throw argumentError(`--destination-tag ${options.destinationTag}: not a legal image tag (letters, digits, "_", "." and "-"; at most 128 characters; not starting with "." or "-")`);
  }
  const commitSpec = { kind: "commit" as const, token: options.commit };
  const stage = ws.stages[stageIndex] as Stage;
  const upstream = stageIndex > 0 ? (ws.stages[stageIndex - 1] as Stage) : null;

  const loaded = loadWorkspace(options.workspace, { members: [options.component], canonical: "require" });
  if (stage.promotion.mode !== "handoff") {
    throw new EngineError(EXIT.REFUSED, "refused", `stage "${stage.name}" is a "${stage.promotion.mode}" stage: handoff packages are assembled only for "handoff" stages (another team deploys them)`);
  }
  const receivingOwner = stage.promotion.owner;
  if (receivingOwner === undefined) throw new EngineError(EXIT.INTERNAL, "load", `handoff stage "${stage.name}" has no owner (validation should have refused it)`);
  const member = requireAvailableMember(loaded, options.component);
  const timeoutMs = ws.gitTimeoutSeconds * 1000;
  const promoted = resolveLocalEndpoint(member, commitSpec, "commit", timeoutMs);
  if (promoted.status !== "resolved") throw new EngineError(EXIT.INTERNAL, "resolve", "a local endpoint did not resolve");
  const promotedSha = promoted.sha;

  // The release is defined by what the upstream stage runs, not by the promoted commit's code: the
  // stage declaration (targets, settings-file list, beforePromote, tasks) is the CURRENT component.json.
  const entry = member.component.stages[stage.name];
  if (entry === null || entry === undefined) {
    throw new EngineError(EXIT.REFUSED, "refused", `${options.component}'s component.json declares stage "${stage.name}" as not deployed (null): there is nothing to hand off`);
  }
  const tasks = entry.handoff?.tasks;
  if (options.destinationTag !== null && tasks === undefined) {
    throw argumentError(`--destination-tag: ${options.component}'s component.json declares no handoff.tasks for stage "${stage.name}" (the tag is used only by deployment task payloads)`);
  }

  // One live read: the upstream stage (image) and the handoff stage (its deployed commit and tags).
  const { preflight, observations } = await observeStages(ws, member, upstream === null ? [stage] : [upstream, stage], context.env);
  const blocking: string[] = [];
  const warnings: string[] = [];
  const imageResult = upstreamImage(upstream, observations.find((o) => o.stage.name === upstream?.name), promotedSha);
  if (imageResult.blocking !== null) blocking.push(imageResult.blocking);
  if (imageResult.warning !== null) warnings.push(imageResult.warning);

  // Verbatim copies at the promoted commit.
  const declared = entry.handoff?.settingsFiles ?? [];
  const copies: PackageCopy[] = [];
  const literalSecretWarnings: { file: string; key: string }[] = [];
  const promotedSides = new Map<string, ReturnType<typeof analyzeSettings>>();
  for (const path of declared) {
    const bytes = settingsBytesAt(member, promotedSha, path, timeoutMs);
    const side = analyzeSettings(bytes);
    promotedSides.set(path, side);
    if (bytes === null) {
      blocking.push(`settings file ${path} does not exist at ${promotedSha}`);
      continue;
    }
    copies.push({ path, bytes });
    for (const key of side.literalSecrets) literalSecretWarnings.push({ file: path, key });
  }

  // Settings diff against what the handoff stage runs now.
  const stageObservation = observations.find((o) => o.stage.name === stage.name);
  const deployed = stageObservation === undefined ? null : stageCommit(stage.name, stageObservation);
  let settingsDiff: HandoffManifest["settingsDiff"];
  if (deployed === null || deployed.status !== "resolved") {
    settingsDiff = { status: "not-compared", deployedCommit: null, reason: deployed === null ? `stage "${stage.name}" was not read` : deployed.detail, files: [] };
  } else {
    settingsDiff = {
      status: "compared",
      deployedCommit: deployed.sha,
      reason: null,
      files: declared.map((path) => diffSettingsFile(path, analyzeSettings(settingsBytesAt(member, deployed.sha, path, timeoutMs)), promotedSides.get(path) ?? analyzeSettings(null))),
    };
  }

  // Deployment task payloads.
  let manifestTasks: ManifestTasks | undefined;
  let rendered: RenderedStep[] = [];
  let stepsFile: PackageTaskFile | null = null;
  if (tasks !== undefined) {
    const { convention } = effectiveTagConvention(ws, member.component, stage.name);
    const destination = destinationTag(tasks.destinationTag, options.destinationTag, stage.name, stageObservation, member, promotedSha, convention, timeoutMs, imageResult.image);
    if (destination.blocking !== null) blocking.push(destination.blocking);
    warnings.push(...destination.warnings);
    const result = renderTasks(tasks, options.component, promotedSha, imageResult.image, destination.tag.value);
    if (result.blocking !== null) blocking.push(result.blocking);
    rendered = result.rendered;
    const image = imageResult.image;
    if (rendered.length > 0 && image !== null && image.commitProof === "unproven" && result.used.has("{source.tag}")) {
      warnings.push(
        image.digest === DIGEST_UNKNOWN
          ? `the tasks copy source tag "${image.tag ?? ""}", which can move before they run, and its digest is unknown here: after each copy, check the copied image against what stage "${image.sourceStage}" runs`
          : `the tasks copy source tag "${image.tag ?? ""}", which can move before they run: after each copy, check that the copied image's digest is ${image.digest}`,
      );
    }
    if (rendered.length > 0) {
      stepsFile = { file: `${options.component}${STEPS_FILE_SUFFIX}`, bytes: Buffer.from(render(canonicalize(rendered.map((step) => step.payload), t.json())), "utf8") };
    }
    manifestTasks = {
      destinationTag: destination.tag,
      stepsFile: stepsFile === null ? null : { file: stepsFile.file, sha256: sha256(stepsFile.bytes), bytes: stepsFile.bytes.length },
      steps: rendered.map((step) => ({ name: step.name, target: step.target })),
    };
  }

  const createdAt = context.now().toISOString();
  const manifest: HandoffManifest = {
    schemaVersion: 1,
    engineVersion: engineVersion(),
    createdAt,
    component: options.component,
    stage: stage.name,
    receivingOwner,
    promotedCommit: promotedSha,
    complete: blocking.length === 0,
    blocking,
    image: imageResult.image,
    files: copies.map((copy) => ({ path: copy.path, sourceCommit: promotedSha, sha256: sha256(copy.bytes), bytes: copy.bytes.length })),
    settingsDiff,
    beforePromote: { workspace: ws.beforePromote?.[stage.name] ?? null, component: entry.handoff?.beforePromote ?? null },
    literalSecretWarnings,
    warnings,
    ...(manifestTasks === undefined ? {} : { tasks: manifestTasks }),
  };
  const dir = nextPackageDir(loaded.root, options.component, stage.name, createdAt);
  const manifestFile = writeHandoffPackage(dir, manifest, copies, stepsFile === null ? [] : [stepsFile]);
  const retention = pruneHandoffPackages(loaded.root, ws.handoffRetention, { dryRun: false, only: { component: options.component, stage: stage.name } });

  const exitCode = blocking.length > 0 ? EXIT.MISSING : EXIT.OK;
  const phase = exitCode === EXIT.OK ? "complete" : "blocking";
  const report: HandoffReport = {
    schemaVersion: 1,
    engineVersion: manifest.engineVersion,
    command: "handoff-package",
    generatedAt: createdAt,
    workspace: { root: loaded.root, file: loaded.file },
    component: options.component,
    stage: stage.name,
    receivingOwner,
    promotedCommit: promotedSha,
    package: { dir, manifest: manifestFile },
    complete: manifest.complete,
    blocking: [...blocking].sort(),
    image: manifest.image,
    files: manifest.files.map((file) => ({ path: file.path, bytes: file.bytes, sourceCommit: file.sourceCommit })),
    settingsDiff,
    beforePromote: manifest.beforePromote,
    literalSecretWarnings: [...literalSecretWarnings].sort((a, b) => (a.file + a.key < b.file + b.key ? -1 : 1)),
    warnings: [...warnings].sort(),
    tasks:
      manifestTasks === undefined
        ? null
        : {
            destinationTag: manifestTasks.destinationTag,
            stepsFile: stepsFile === null ? null : join(dir, stepsFile.file),
            steps: rendered.map((step) => ({ name: step.name, target: step.target, payload: step.payload })),
          },
    preflight,
    retention: { keep: ws.handoffRetention, kept: retention.kept, deleted: retention.deleted },
    outcome: { exitCode, result: exitCode === EXIT.OK ? "OK" : "FAIL", phase },
  };
  const stderr = blocking.length > 0 ? [`release-radar: the package is INCOMPLETE — ${blocking.length} blocking finding(s); do not hand it over (exit 23; the report above is complete)`] : [];
  for (const warning of report.literalSecretWarnings) stderr.push(`release-radar: warning — ${warning.file} ${warning.key === "" ? "(root)" : warning.key} looks like a literal secret, not a secret reference (value not shown)`);
  for (const warning of report.warnings) stderr.push(`release-radar: warning — ${warning}`);
  return { exitCode, phase, stdout: renderHuman(report, options.json), stderr, json: options.json };
}

function describeDestination(tag: ManifestTasks["destinationTag"]): string {
  if (tag.value === null) return `unknown (rule ${tag.rule}; see blocking findings)`;
  if (tag.source === "operator") return `${tag.value} (rule ${tag.rule}; from --destination-tag${tag.derivedFrom === null ? "" : `, git tag ${tag.derivedFrom}`})`;
  if (tag.rule === "git-tag") return `${tag.value} (rule git-tag; git tag ${tag.derivedFrom ?? ""} on the promoted commit)`;
  if (tag.rule === "source-tag") return `${tag.value} (rule source-tag; the tag of ${tag.derivedFrom ?? "the upstream image"})`;
  return `${tag.value} (rule next-version; continues ${tag.derivedFrom ?? ""} — a SUGGESTION: confirm it before handing over)`;
}

function renderHuman(report: HandoffReport, json: boolean): string {
  if (json) return `${JSON.stringify(report, null, 2)}\n`;
  const lines = [
    `release-radar handoff-package — ${report.component} → stage ${report.stage} (receiving owner: ${report.receivingOwner}; nothing was sent or triggered)`,
    `  promoted commit: ${report.promotedCommit}`,
    `  package: ${report.package.dir}`,
    `  manifest: ${report.package.manifest} (${MANIFEST_FILE}, canonical)`,
    `  complete: ${report.complete ? "yes" : "NO"}`,
  ];
  for (const finding of report.blocking) lines.push(`  BLOCKING: ${finding}`);
  if (report.image === null) lines.push("  image: unknown (see blocking findings)");
  else {
    const proof = report.image.commitProof === "unproven" ? "; commit NOT proven by the tag" : "";
    lines.push(`  image: ${report.image.reference}  digest: ${report.image.digest}  (from stage ${report.image.sourceStage}: ${report.image.targets.join(", ")}${proof})`);
  }
  lines.push(`  settings files copied verbatim (contents not shown): ${report.files.length === 0 ? "none" : report.files.map((file) => `${file.path} (${file.bytes} bytes)`).join(", ")}`);
  if (report.settingsDiff.status === "compared") {
    lines.push(`  settings diff vs ${(report.settingsDiff.deployedCommit ?? "").slice(0, 7)} (deployed on ${report.stage}): ${report.settingsDiff.files.map((file) => `${file.path} ${file.status}`).join(", ") || "no files"}`);
  } else lines.push(`  settings diff: not compared — ${report.settingsDiff.reason ?? ""}`);
  lines.push(`  beforePromote: workspace ${report.beforePromote.workspace ?? "none"}; component ${report.beforePromote.component ?? "none"}`);
  for (const warning of report.literalSecretWarnings) lines.push(`  literal-secret warning: ${warning.file} ${warning.key === "" ? "(root)" : warning.key} (value not shown)`);
  if (report.tasks !== null) {
    lines.push(`  destination tag: ${describeDestination(report.tasks.destinationTag)}`);
    if (report.tasks.stepsFile === null) lines.push("  deployment steps: not rendered (see blocking findings)");
    else {
      lines.push(`  deployment steps: ${report.tasks.stepsFile} (one JSON array, execution order):`);
      report.tasks.steps.forEach((step, index) => lines.push(`    ${index + 1}. ${step.name}${step.target === null ? "" : ` [${step.target}]`}`));
    }
  }
  for (const warning of report.warnings) lines.push(`  warning: ${warning}`);
  lines.push(`  retention: keeping ${report.retention.keep} per component and stage; pruned ${report.retention.deleted.length}`);
  return `${lines.join("\n")}\n`;
}
