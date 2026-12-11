// handoff-package deployment task payloads: rendering in execution order (shared tasks, then every
// perTarget task per targets[] entry), the destination-tag rules (next-version suggestion, git-tag,
// --destination-tag), the unproven image of an upstream stage with tag convention "none",
// all-or-nothing rendering, component.json validation (24), format --check on task files, and
// backward compatibility of manifests written before these fields existed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMPONENT_SCHEMA, WORKSPACE_SCHEMA } from "../dist/config.js";
import { canonicalize, classify, render } from "../dist/format.js";
import { HANDOFF_MANIFEST_SCHEMA } from "../dist/handoff.js";
import { cliHarness, commandComponent, installDeploy, ref, runCli, threeStageWorkspace } from "./fixtures/cli-harness.mjs";
import { handoffFleet } from "./fixtures/handoff-fixtures.mjs";
import { buildFleet, commitAll, git, put } from "./fixtures/workspace-fixtures.mjs";

function taskBlock(rule) {
  return {
    destinationTag: rule,
    variables: { prodRepo: "acme-api_prod", project: "Acme" },
    shared: [{ name: "copy-repo", payload: { branch: "main", destinationrepo: "{var.prodRepo}", project: "{var.project}", repo: "{component}", tag: "" } }],
    perTarget: [
      {
        name: "copy-image",
        payload: { destinationacr: "{var.acr}", destinationimagetag: "{destination.tag}", imagerepo: "{source.repository}", override: false, sourceacr: "{source.registryName}", sourceimagetag: "{source.tag}" },
      },
      {
        name: "set-image",
        payload: { appimagetag: "{var.acr}.azurecr.io/{source.repository}:{destination.tag}", appname: "{var.app}", configpath: "{var.configPath}", slot: false, target: "{target}" },
      },
    ],
    targets: [
      { target: "api-we", values: { acr: "acrwe", app: "webapp-api-we", configPath: "configuration/api/" } },
      { target: "api-ne", values: { acr: "acrne", app: "webapp-api-ne", configPath: "configuration/ne/" } },
    ],
  };
}

/** acme-api with stage-3 deployed to api-ne and api-we and the task block (edited by `edit`). */
function tasksComponent({ rule = "next-version", edit, stage3Convention } = {}) {
  const value = commandComponent("acme-api", { "stage-1": ["api"], "stage-2": ["api"], "stage-3": ["api-ne", "api-we"] });
  if (stage3Convention !== undefined) value.tagConventionOverrides = { "stage-3": stage3Convention };
  value.stages["stage-3"].handoff = { settingsFiles: ["config/appsettings.json"], tasks: taskBlock(rule) };
  if (typeof edit === "function") edit(value.stages["stage-3"].handoff.tasks, value);
  return canonicalize(value, COMPONENT_SCHEMA);
}

/**
 * One commit c1 (optionally git-tagged); stage-1/stage-2 run c1 by sha, stage-3 runs `stage3`
 * (`{ "api-we": tag|null, "api-ne": tag|null }`, null = target missing).
 */
function tasksFleet(t, { component = tasksComponent(), workspace, tags = [], stage2Tag, stage3 = { "api-we": "v1.0.18", "api-ne": "v1.0.18" } } = {}) {
  const ws = threeStageWorkspace();
  if (typeof workspace === "function") workspace(ws);
  const fleet = buildFleet(t, { workspace: canonicalize(ws, WORKSPACE_SCHEMA), api: component, worker: commandComponent("acme-worker", { "stage-1": ["worker"], "stage-2": null, "stage-3": null }) });
  put(join(fleet.api, "config", "appsettings.json"), { Logging: { Level: "level-information-aa1" } });
  const commits = { c1: commitAll(fleet.api, "feat: release") };
  for (const tag of tags) git(fleet.api, "tag", tag);
  commits.w1 = commitAll(fleet.worker, "feat: worker");
  const short = Object.fromEntries(Object.entries(commits).map(([key, sha]) => [key, sha.slice(0, 7)]));
  const h = cliHarness(t);
  const images = {
    "stage-1/api": ref("api", short.c1),
    "stage-2/api": ref("api", stage2Tag ?? short.c1),
    "stage-3/api-we": stage3["api-we"] === null ? null : ref("api", stage3["api-we"]),
    "stage-3/api-ne": stage3["api-ne"] === null ? null : ref("api", stage3["api-ne"]),
    "stage-1/worker": ref("worker", short.w1),
  };
  installDeploy(h, images);
  return { ...fleet, h, commits, short, ws: ["--workspace", fleet.platform] };
}

function handoff(fx, extra = [], { json = true } = {}) {
  return runCli(assert, fx.h, ["handoff-package", ...fx.ws, "acme-api", "--stage", "stage-3", "--commit", fx.commits.c1, ...extra, ...(json ? ["--json"] : [])]);
}

const STEPS_FILE = "acme-api-steps.json";
const EXPECTED_STEPS = [["copy-repo", null], ["copy-image", "api-we"], ["set-image", "api-we"], ["copy-image", "api-ne"], ["set-image", "api-ne"]];
/** The steps file of a package: one plain JSON array of the payloads, in execution order. */
const steps = (dir) => JSON.parse(readFileSync(join(dir, STEPS_FILE), "utf8"));

test("tasks: next-version — one steps array in execution order, exact payloads, hashes in the manifest, format --check canonical", (t) => {
  const fx = tasksFleet(t);
  const r = handoff(fx);
  assert.equal(r.status, 0, r.out);
  const tag = r.json.tasks.destinationTag;
  assert.deepEqual(tag, { rule: "next-version", value: "v1.0.19", source: "derived", derivedFrom: "v1.0.18" });
  const dir = r.json.package.dir;
  assert.equal(r.json.tasks.stepsFile, join(dir, STEPS_FILE));
  assert.deepEqual(r.json.tasks.steps.map((step) => [step.name, step.target]), EXPECTED_STEPS);

  const array = steps(dir);
  assert.ok(Array.isArray(array), "plain array, no wrapper");
  assert.equal(array.length, 5);
  assert.deepEqual(r.json.tasks.steps.map((step) => step.payload), array);
  assert.deepEqual(array[0], { branch: "main", destinationrepo: "acme-api_prod", project: "Acme", repo: "acme-api", tag: "" });
  assert.deepEqual(array[1], { destinationacr: "acrwe", destinationimagetag: "v1.0.19", imagerepo: "acme/api", override: false, sourceacr: "registry", sourceimagetag: fx.short.c1 });
  assert.deepEqual(array[2], { appimagetag: "acrwe.azurecr.io/acme/api:v1.0.19", appname: "webapp-api-we", configpath: "configuration/api/", slot: false, target: "api-we" });
  assert.deepEqual(array[4], { appimagetag: "acrne.azurecr.io/acme/api:v1.0.19", appname: "webapp-api-ne", configpath: "configuration/ne/", slot: false, target: "api-ne" });
  // Canonical bytes: sorted keys, two-space indent, trailing newline.
  const bytes = readFileSync(join(dir, STEPS_FILE));
  assert.equal(bytes.toString("utf8"), render(array));

  const manifest = JSON.parse(readFileSync(r.json.package.manifest, "utf8"));
  assert.equal(classify(readFileSync(r.json.package.manifest, "utf8"), HANDOFF_MANIFEST_SCHEMA, "manifest.json").state, "canonical");
  assert.equal(Object.keys(manifest).at(-1), "tasks");
  assert.deepEqual(manifest.tasks.stepsFile, { file: STEPS_FILE, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length });
  assert.deepEqual(manifest.tasks.steps.map((step) => [step.name, step.target]), EXPECTED_STEPS);
  assert.deepEqual(readdirSync(dir).sort(), [STEPS_FILE, "files", "manifest.json"]);
  assert.deepEqual(manifest.image.commitProof, "tag-resolved");

  const check = runCli(assert, fx.h, ["format", "--check", ...fx.ws, "--json"]);
  assert.equal(check.status, 0, check.out);
  const stepEntries = check.json.files.filter((file) => file.kind === "handoff-steps");
  assert.equal(stepEntries.length, 1);
  assert.equal(stepEntries[0].state, "canonical");
  assert.equal(stepEntries[0].action, "never-rewritten");

  const human = handoff(fx, [], { json: false });
  assert.equal(human.status, 0, human.out);
  assert.match(human.stdout, /destination tag: v1\.0\.19 \(rule next-version; continues v1\.0\.18 — a SUGGESTION: confirm it before handing over\)/);
  assert.match(human.stdout, /deployment steps: .*acme-api-steps\.json \(one JSON array, execution order\):/);
  assert.match(human.stdout, /5\. set-image \[api-ne\]/);
});

test("tasks: next-version continues from the highest version, skips a missing target, warns about version drift", (t) => {
  const fx = tasksFleet(t, { stage3: { "api-we": "v1.0.9", "api-ne": "v1.0.10" } });
  const r = handoff(fx);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.json.tasks.destinationTag.value, "v1.0.11", "numeric, not string, order");
  assert.ok(r.json.warnings.some((warning) => /run different versions \(.*\); the suggestion continues from the highest, v1\.0\.10/.test(warning)), r.out);

  const missing = tasksFleet(t, { stage3: { "api-we": "release-07", "api-ne": null } });
  const m = handoff(missing);
  assert.equal(m.status, 0, m.out);
  assert.equal(m.json.tasks.destinationTag.value, "release-08", "the width of the last number is kept");
  assert.equal(m.json.tasks.steps.length, 5, "a target that does not exist yet still gets its tasks");
});

test("tasks: no version-like tag to continue from → blocking (23), no steps file written; --destination-tag resolves it", (t) => {
  const fx = tasksFleet(t, { stage3: { "api-we": "latest", "api-ne": null } });
  const r = handoff(fx);
  assert.equal(r.status, 23, r.out);
  assert.equal(r.json.complete, false);
  assert.deepEqual(r.json.tasks.destinationTag, { rule: "next-version", value: null, source: null, derivedFrom: null });
  assert.ok(r.json.blocking.some((finding) => /^destination tag unknown: stage "stage-3" runs no version-like tag to continue from \(its targets run latest\); pass --destination-tag <tag>$/.test(finding)), r.out);
  assert.ok(r.json.blocking.some((finding) => /^deployment tasks not rendered: \{destination\.tag\} — see the destination-tag finding \(used by copy-image \(api-we\), set-image \(api-we\), copy-image \(api-ne\), set-image \(api-ne\)\)$/.test(finding)), r.out);
  assert.equal(r.json.tasks.stepsFile, null);
  assert.deepEqual(r.json.tasks.steps, []);
  assert.ok(!existsSync(join(r.json.package.dir, STEPS_FILE)), "all or nothing");
  assert.ok(r.json.warnings.some((warning) => /target api-we of stage "stage-3" runs tag "latest", which is not version-like/.test(warning)));

  const chosen = handoff(fx, ["--destination-tag", "v2.0.0"]);
  assert.equal(chosen.status, 0, chosen.out);
  assert.deepEqual(chosen.json.tasks.destinationTag, { rule: "next-version", value: "v2.0.0", source: "operator", derivedFrom: null });
  const again = handoff(tasksFleet(t), ["--destination-tag", "v1.0.18"]);
  assert.equal(again.status, 0, again.out);
  assert.ok(again.json.warnings.includes('destination tag v1.0.18 is what target api-we of stage "stage-3" already runs'), again.out);
});

test("tasks: git-tag — the one git tag on the promoted commit (prefix stripped); several or none block; --destination-tag must name one", (t) => {
  const fx = tasksFleet(t, { component: tasksComponent({ rule: "git-tag" }), tags: ["v2.0.0", "other-1"], stage3: { "api-we": "1.0.0", "api-ne": "1.0.0" } });
  const r = handoff(fx);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.json.tasks.destinationTag, { rule: "git-tag", value: "2.0.0", source: "derived", derivedFrom: "v2.0.0" });
  assert.equal(steps(r.json.package.dir)[1].destinationimagetag, "2.0.0");

  const none = handoff(tasksFleet(t, { component: tasksComponent({ rule: "git-tag" }) }));
  assert.equal(none.status, 23, none.out);
  assert.ok(none.json.blocking.some((finding) => /no git tag "v\*" points at the promoted commit [0-9a-f]{7} in the local clone/.test(finding)), none.out);

  const several = tasksFleet(t, { component: tasksComponent({ rule: "git-tag" }), tags: ["v2.0.0", "v2.0.0-rc1"] });
  const s = handoff(several);
  assert.equal(s.status, 23, s.out);
  assert.ok(s.json.blocking.some((finding) => /several git tags point at the promoted commit [0-9a-f]{7} \(v2\.0\.0, v2\.0\.0-rc1\); pass --destination-tag <tag> naming one/.test(finding)), s.out);
  const pick = handoff(several, ["--destination-tag", "2.0.0-rc1"]);
  assert.equal(pick.status, 0, pick.out);
  assert.deepEqual(pick.json.tasks.destinationTag, { rule: "git-tag", value: "2.0.0-rc1", source: "operator", derivedFrom: "v2.0.0-rc1" });
  const wrong = handoff(several, ["--destination-tag", "9.9.9"]);
  assert.equal(wrong.status, 23, wrong.out);
  assert.ok(wrong.json.blocking.some((finding) => /--destination-tag 9\.9\.9 needs the git tag "v9\.9\.9" on the promoted commit/.test(finding)), wrong.out);
});

test("tasks: source-tag — a commit-sha tag is kept across stages (sha convention); --destination-tag that differs is warned about", (t) => {
  const component = tasksComponent({ rule: "source-tag", stage3Convention: { type: "sha" } });
  const fx = tasksFleet(t, { component, stage3: { "api-we": "0000000", "api-ne": null } });
  const r = handoff(fx);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.json.tasks.destinationTag, { rule: "source-tag", value: fx.short.c1, source: "derived", derivedFrom: ref("api", fx.short.c1) });
  const copy = steps(r.json.package.dir)[1];
  assert.equal(copy.destinationimagetag, fx.short.c1);
  assert.equal(copy.sourceimagetag, fx.short.c1);
  assert.equal(steps(r.json.package.dir)[2].appimagetag, `acrwe.azurecr.io/acme/api:${fx.short.c1}`);
  assert.deepEqual(r.json.warnings, []);
  const other = handoff(fx, ["--destination-tag", "abcdef0"]);
  assert.equal(other.status, 0, other.out);
  assert.ok(other.json.warnings.includes(`--destination-tag abcdef0 differs from the upstream image's tag ${fx.short.c1} that rule "source-tag" keeps`), other.out);
});

test("tasks: an upstream stage with tag convention none — image recorded as unproven, mutable source tag warned about, not blocking", (t) => {
  const fx = tasksFleet(t, { workspace: (ws) => (ws.stages[1].tagConvention = { type: "none" }), stage2Tag: "latest" });
  const r = handoff(fx);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.json.complete, true);
  assert.equal(r.json.image.commitProof, "unproven");
  assert.equal(r.json.image.tag, "latest");
  assert.equal(steps(r.json.package.dir)[1].sourceimagetag, "latest");
  assert.ok(r.json.warnings.some((warning) => /declares tag convention "none": nothing proves its image .* was built from the promoted commit/.test(warning)), r.out);
  assert.ok(r.json.warnings.some((warning) => /the tasks copy source tag "latest", which can move before they run, and its digest is unknown here/.test(warning)), r.out);
  assert.match(r.stderr, /release-radar: warning — upstream stage "stage-2" declares tag convention "none"/);
  const manifest = JSON.parse(readFileSync(r.json.package.manifest, "utf8"));
  assert.equal(manifest.warnings.length, 2);

  // Without a "none" declaration an unresolved upstream stage still blocks (unchanged behaviour).
  const unresolved = tasksFleet(t, { stage2Tag: "latest" });
  const u = handoff(unresolved);
  assert.equal(u.status, 23, u.out);
  assert.equal(u.json.image, null);
  assert.ok(u.json.blocking.some((finding) => /^deployment tasks not rendered: \{source\.registryName\} — no image/.test(finding)), u.out);
});

test("tasks: component.json validation — every rule fails with 24 at the offending key, before any adapter call", (t) => {
  const cases = [
    [{ edit: (tasks) => (tasks.perTarget[0].payload.sourceimagetag = "{image.tag}") }, /unknown placeholder \{image\.tag\}/],
    [{ edit: (tasks) => delete tasks.targets[1].values.configPath }, /\{var\.configPath\} is not defined for target "api-ne"/],
    [{ edit: (tasks) => tasks.targets.pop() }, /target "api-ne" of stage "stage-3" has no entry: list every target of the stage/],
    [{ edit: (tasks) => (tasks.targets[1].target = "api-xx") }, /"api-xx" is not a target of stage "stage-3"/],
    [{ edit: (tasks) => (tasks.shared[0].payload.repo = "{target}") }, /\{target\} is only available in perTarget tasks/],
    [{ edit: (tasks) => (tasks.targets[0].values.project = "Other") }, /"project" is also a shared variable: a target value must not shadow it/],
    [{ edit: (tasks) => (tasks.variables.project = "{component}") }, /variable values are literal: placeholders belong in the payload/],
    [{ edit: (tasks) => (tasks.shared[0].name = "copy-image") }, /duplicate task name "copy-image"/],
    [{ edit: (tasks) => (tasks.shared[0].payload = {}) }, /a task payload must be a non-empty JSON object/],
    [{ edit: (tasks) => (tasks.perTarget[1].payload.appname = "{var.app") }, /unmatched "\{"/],
    [{ rule: "git-tag", stage3Convention: { type: "none" } }, /"git-tag" takes the tag prefix from the stage's git-tag convention, but the effective tag convention of stage "stage-3" is "none"/],
    [{ stage3Convention: { type: "sha" } }, /"next-version" continues a version-like tag, but stage "stage-3" tags images with commit shas/],
  ];
  for (const [options, pattern] of cases) {
    const fx = tasksFleet(t, { component: tasksComponent(options) });
    const r = handoff(fx, [], { json: false });
    assert.equal(r.status, 24, `${pattern}: ${r.out}`);
    assert.match(r.stderr, pattern);
    assert.match(r.stderr, /stages\/stage-3\/handoff\/tasks/);
    assert.equal(fx.h.calls("acme-deploy").length, 0, `${pattern}: no adapter call`);
  }
});

test("tasks: --destination-tag is refused (64) when no tasks are declared or the tag is not a legal image tag", (t) => {
  const fx = handoffFleet(t);
  const r = runCli(assert, fx.h, ["handoff-package", ...fx.ws, "acme-api", "--stage", "stage-3", "--commit", fx.commits.c3, "--destination-tag", "v1.0.1"]);
  assert.equal(r.status, 64, r.out);
  assert.match(r.stderr, /declares no handoff\.tasks for stage "stage-3"/);
  const bad = runCli(assert, fx.h, ["handoff-package", ...fx.ws, "acme-api", "--stage", "stage-3", "--commit", fx.commits.c3, "--destination-tag", "-bad/tag"]);
  assert.equal(bad.status, 64, bad.out);
  assert.match(bad.stderr, /not a legal image tag/);
  assert.equal(fx.h.calls("acme-deploy").length, 0);
});

test("tasks: a modified steps file makes the package invalid and is never rewritten; an unlisted file is a stray", (t) => {
  const fx = tasksFleet(t);
  const r = handoff(fx);
  assert.equal(r.status, 0, r.out);
  const file = join(r.json.package.dir, STEPS_FILE);
  writeFileSync(file, '[{"appname":"edited"}]\n');
  const f = runCli(assert, fx.h, ["format", "--check", ...fx.ws, "--json"]);
  assert.equal(f.status, 24, f.out);
  const entry = f.json.files.find((candidate) => candidate.file === file);
  assert.equal(entry.state, "invalid");
  assert.match(entry.error.message, /steps file differs from the manifest/);
  assert.equal(readFileSync(file, "utf8"), '[{"appname":"edited"}]\n', "never re-formatted");

  const clean = tasksFleet(t);
  const c = handoff(clean);
  writeFileSync(join(c.json.package.dir, "other-steps.json"), "[]\n");
  const s = runCli(assert, clean.h, ["format", "--check", ...clean.ws, "--json"]);
  assert.ok(JSON.stringify(s.json).includes("other-steps.json"), "the unlisted steps file is reported");
});

test("tasks: a manifest written before warnings / commitProof / tasks existed is still a valid, canonical package", (t) => {
  const fx = tasksFleet(t);
  const r = handoff(fx);
  assert.equal(r.status, 0, r.out);
  const manifest = JSON.parse(readFileSync(r.json.package.manifest, "utf8"));
  delete manifest.warnings;
  delete manifest.tasks;
  delete manifest.image.commitProof;
  writeFileSync(r.json.package.manifest, render(canonicalize(manifest, HANDOFF_MANIFEST_SCHEMA)));
  rmSync(join(r.json.package.dir, STEPS_FILE));
  const check = runCli(assert, fx.h, ["format", "--check", ...fx.ws, "--json"]);
  assert.equal(check.status, 0, check.out);
  assert.equal(check.json.files.find((file) => file.kind === "handoff-manifest").state, "canonical");
});
