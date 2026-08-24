import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("exports, explains, and safely replaces a validated handoff", async () => {
  const root = resolve(import.meta.dirname, "..");
  const workspace = await mkdtemp(join(tmpdir(), "threeport-test-"));
  try {
    const output = join(workspace, "out");
    const success = run(root, [
      "export",
      join(root, "examples", "img2threejs-prop.ts"),
      "--factory", "createDemoCrate",
      "--target", "unity",
      "--meters-per-unit", "0.01",
      "--out-dir", output,
      "--name", "demo-crate",
    ]);
    assert.equal(success.status, 0, `${success.stdout}\n${success.stderr}`);

    const glb = await readFile(join(output, "demo-crate.glb"));
    assert.equal(glb.subarray(0, 4).toString("ascii"), "glTF");
    const asset = JSON.parse(await readFile(join(output, "demo-crate.asset.json"), "utf8"));
    assert.equal(asset.runtime.detected, true);
    assert.equal(asset.runtime.nodes.body.path, "crate-body#0");
    assert.equal(asset.runtime.meshes.body.name, "crate-body-mesh");
    assert.equal(asset.runtime.sockets.top.name, "socket-top");
    assert.equal(asset.runtime.sockets.top.worldPosition[1], 0.01);
    assert.equal(asset.runtime.colliders.body.data.type, "box");
    assert.deepEqual(asset.runtime.colliders.body.data.offset, [0.25, 0.1, -0.2]);
    assert.equal(asset.runtime.destructionGroups.crate[0].name, "crate-body");
    assert.equal(asset.coordinates.metersPerSourceUnit, 0.01);
    const report = JSON.parse(await readFile(join(output, "demo-crate.report.json"), "utf8"));
    assert.equal(report.validation.gltf.errors, 0);
    assert.equal(report.audit.meshes, 1);
    assert.deepEqual(report.audit.boundsSourceUnits, [1, 1, 1]);
    assert.equal(report.outputs.glb, join(output, "demo-crate.glb"));
    assert.match(success.stdout, /Size:\s+0\.01 × 0\.01 × 0\.01 m/);
    assert.match(success.stdout, /Assets → threeport → Build Unity Prefab from GLB/);

    const repeated = run(root, [
      "export",
      join(root, "examples", "img2threejs-prop.ts"),
      "--factory", "createDemoCrate",
      "--out-dir", output,
      "--name", "demo-crate",
    ]);
    assert.equal(repeated.status, 8);
    assert.match(repeated.stderr, /OUTPUT_EXISTS/);
    assert.match(repeated.stderr, /Refusing to overwrite existing output/);
    assert.deepEqual(await readFile(join(output, "demo-crate.glb")), glb);

    await writeFile(join(output, "demo-crate.glb"), "stale", "utf8");
    const overwritten = run(root, [
      "export",
      join(root, "examples", "img2threejs-prop.ts"),
      "--factory", "createDemoCrate",
      "--out-dir", output,
      "--name", "demo-crate",
      "--overwrite",
      "--json",
    ]);
    assert.equal(overwritten.status, 0, `${overwritten.stdout}\n${overwritten.stderr}`);
    assert.equal(JSON.parse(overwritten.stdout).status, "pass");
    assert.equal((await readFile(join(output, "demo-crate.glb"))).subarray(0, 4).toString("ascii"), "glTF");

    const unsupported = join(workspace, "unsupported.ts");
    await writeFile(unsupported, [
      'import * as THREE from "three";',
      "export function createModel() {",
      "  return new THREE.Mesh(new THREE.BoxGeometry(), new THREE.ShaderMaterial());",
      "}",
    ].join("\n"), "utf8");
    const blockedOutput = join(workspace, "blocked");
    const blocked = run(root, ["export", unsupported, "--out-dir", blockedOutput, "--json"]);
    assert.equal(blocked.status, 5);
    const blockedJson = JSON.parse(blocked.stdout);
    assert.equal(blockedJson.error.code, "EXPORT_BLOCKED");
    assert.equal(blockedJson.issues[0].code, "SHADER_MATERIAL_UNSUPPORTED");
    assert.match(blockedJson.issues[0].fix, /MeshStandardMaterial/);
    await assert.rejects(readFile(join(blockedOutput, "unsupported.glb")));

    const unresolvedRuntime = join(workspace, "unresolved-runtime.ts");
    await writeFile(unresolvedRuntime, [
      'import * as THREE from "three";',
      "export function createModel() {",
      "  const root = new THREE.Group();",
      "  root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));",
      "  root.userData.sculptRuntime = {",
      "    sockets: { grip: 'missing' },",
      "    colliders: { body: { type: 'box', size: [1, 1, 1] } },",
      "  };",
      "  return root;",
      "}",
    ].join("\n"), "utf8");
    const unresolvedOutput = join(workspace, "unresolved-runtime-out");
    const unresolved = run(root, ["export", unresolvedRuntime, "--target", "unity", "--out-dir", unresolvedOutput, "--json"]);
    assert.equal(unresolved.status, 5);
    const unresolvedJson = JSON.parse(unresolved.stdout);
    assert.deepEqual(unresolvedJson.issues.map((item) => item.code), ["SOCKET_NODE_UNRESOLVED", "COLLIDER_NODE_UNRESOLVED"]);
    await assert.rejects(readFile(join(unresolvedOutput, "unresolved-runtime.glb")));

    const wrongFactory = run(root, [
      "export",
      join(root, "examples", "img2threejs-prop.ts"),
      "--out-dir", join(workspace, "wrong-factory"),
      "--json",
    ]);
    assert.equal(wrongFactory.status, 3);
    assert.match(JSON.parse(wrongFactory.stdout).error.message, /createDemoCrate/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("supports positional help, structured usage errors, warnings, and doctor", async () => {
  const root = resolve(import.meta.dirname, "..");
  const workspace = await mkdtemp(join(tmpdir(), "threeport-cli-test-"));
  try {
    const help = run(root, ["export", "--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /threeport doctor/);

    const badTarget = run(root, [
      "export", join(root, "examples", "img2threejs-prop.ts"),
      "--target", "unknown", "--json",
    ]);
    assert.equal(badTarget.status, 2);
    assert.equal(JSON.parse(badTarget.stdout).error.code, "USAGE_ERROR");

    const warningInput = join(workspace, "warning.ts");
    await writeFile(warningInput, [
      'import * as THREE from "three";',
      "export function createModel() {",
      "  return new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshPhongMaterial());",
      "}",
    ].join("\n"), "utf8");
    const warning = run(root, ["export", warningInput, "--out-dir", join(workspace, "warning-out"), "--json"]);
    assert.equal(warning.status, 0, `${warning.stdout}\n${warning.stderr}`);
    const warningJson = JSON.parse(warning.stdout);
    assert.equal(warningJson.status, "warning");
    assert.equal(warningJson.issues[0].code, "MATERIAL_APPROXIMATED");
    assert.match(warningJson.issues[0].fix, /MeshStandardMaterial/);

    const noCollider = run(root, ["export", warningInput, "--out-dir", join(workspace, "no-collider-out")]);
    assert.equal(noCollider.status, 0, `${noCollider.stdout}\n${noCollider.stderr}`);
    assert.match(noCollider.stdout, /Assets → threeport → Build Unity Prefab from GLB/);

    const doctor = run(root, ["doctor", "--json"]);
    assert.equal(doctor.status, 0, `${doctor.stdout}\n${doctor.stderr}`);
    assert.equal(JSON.parse(doctor.stdout).browser.status, "pass");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

function run(root, args) {
  const browser = process.env.THREEPORT_BROWSER;
  if (browser) args.push("--browser-executable", browser);
  return spawnSync(process.execPath, [join(root, "dist", "cli.js"), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
  });
}
