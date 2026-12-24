import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Document, NodeIO } from "@gltf-transform/core";
import { EXTMeshGPUInstancing } from "@gltf-transform/extensions";
import { auditColliders, judge, measureGlb, parseRules } from "../dist/check.js";

const root = resolve(import.meta.dirname, "..");
const codes = (issues) => issues.map((item) => `${item.severity}:${item.code}`);

test("measures world-space size, not local size", async () => {
  // A 2 × 1 × 1 box that is turned 90 degrees around Z and scaled by 0.5 is 0.5 × 1 × 0.5 in the world.
  const measured = await measureGlb(await box({ size: [2, 1, 1], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: 0.5 }));
  assert.deepEqual(measured.bounds.size.map((value) => Number(value.toFixed(5))), [0.5, 1, 0.5]);
  assert.equal(measured.triangles, 12);
  assert.equal(measured.materials, 1);
});

test("warns about the generator pattern that a real AI-generated GLB showed", async () => {
  // Same bounds as the first real sample. Khronos validation and a Unity import both passed for that file.
  const measured = await measureGlb(await box({ size: [1.8995, 0.761, 0.9201] }));
  const issues = judge(measured);
  assert.deepEqual(codes(issues), ["warning:SIZE_LOOKS_NORMALIZED", "warning:PIVOT_AT_CENTER"]);
  assert.match(issues[1].message, /0\.38\d? m goes below the floor/);
});

test("does not warn about a prop with a real size and a usable pivot", async () => {
  assert.deepEqual(judge(await measureGlb(await box({ size: [0.4, 0.6, 0.4], offset: [0, 0.3, 0] }))), []);
  // A 1 m crate that stands on the floor is not the generator pattern.
  assert.deepEqual(judge(await measureGlb(await box({ size: [1, 1, 1], offset: [0, 0.5, 0] }))), []);
  // A handle is a valid pivot. It is inside the model but not at the center.
  assert.deepEqual(judge(await measureGlb(await box({ size: [0.1, 1.2, 0.05], offset: [0, 0.4, 0] }))), []);
});

test("treats declared rules as errors and gives the exact correction", async () => {
  const measured = await measureGlb(await box({ size: [1.9, 0.76, 0.92] }));
  const issues = judge(measured, { size: { axis: "y", meters: 0.6 }, pivot: "bottom", maxTriangles: 10, requireCollider: true }, 0);
  assert.deepEqual(codes(issues), ["error:SIZE_MISMATCH", "error:PIVOT_MISMATCH", "error:TRIANGLES_OVER_LIMIT", "error:COLLIDER_MISSING"]);
  assert.match(issues[0].fix, /Scale the model by 0\.789/);
  assert.match(issues[1].fix, /Move the model by \(0, 0\.38, 0\) m/);
  assert.deepEqual(judge(measured, { size: { axis: "y", meters: 0.76 }, pivot: "center", requireCollider: true }, 1), []);
  const noisy = judge(await measureGlb(await box({ size: [0.2, 0.2, 0.2], offset: [0.0000073, 0, 0.000016] })));
  assert.match(noisy[0].fix, /Move the model by \(0, 0\.1, 0\) m/);
  assert.deepEqual(judge(measured, { size: { axis: "y", meters: 0.76 }, pivot: "any" }), []);
});

test("flags a distant pivot, an implausible size, and default limits", () => {
  const issues = judge({
    meshes: 60, triangles: 2_012_400, materials: 60,
    textures: [{ name: "a", width: 4096, height: 4096 }, { name: "b", width: null, height: null }],
    bounds: { min: [499, 299, -1], max: [601.3, 301, 1], size: [102.3, 2, 2] },
  });
  assert.deepEqual(codes(issues), [
    "warning:SIZE_IMPLAUSIBLE", "warning:PIVOT_OUTSIDE_MODEL", "warning:TRIANGLES_OVER_LIMIT",
    "warning:MATERIALS_OVER_LIMIT", "warning:TEXTURE_OVER_LIMIT", "warning:TEXTURE_SIZE_NOT_MEASURED",
  ]);
});

test("does not report bounds for GPU-instanced meshes", async () => {
  const measured = await measureGlb(await box({ size: [1, 1, 1], instances: 5 }));
  assert.equal(measured.bounds, null);
  assert.equal(measured.triangles, 60);
  assert.deepEqual(codes(judge(measured)), ["warning:BOUNDS_NOT_MEASURED"]);
  assert.deepEqual(codes(judge(measured, { pivot: "bottom" })), ["error:BOUNDS_NOT_MEASURED"]);
});

test("applies the Unity collider contract", () => {
  const issues = auditColliders({
    ok: { data: { type: "Box", scale: [1, 1, 1], offset: [0.25, 0, 0] } },
    capsule: { data: { type: "capsule", radius: 0.2, height: 1, direction: 2 } },
    noSize: { data: { type: "box" } },
    zero: { data: { type: "sphere", radius: 0 } },
    badCapsule: { data: { type: "capsule", radius: 1, direction: 3 } },
    cylinder: { data: { type: "cylinder", radius: 1, height: 1 } },
    empty: {},
  });
  assert.deepEqual(issues.map((item) => [item.severity, item.message.match(/'(.+?)'/)[1]]), [
    ["error", "noSize"], ["error", "zero"], ["error", "badCapsule"], ["warning", "cylinder"], ["error", "empty"],
  ]);
});

test("rejects unknown and malformed rules", () => {
  assert.throws(() => parseRules({ maxTriangle: 10 }), /Unknown rule: maxTriangle/);
  assert.throws(() => parseRules({ size: { axis: "y" } }), /size\.meters/);
  assert.throws(() => parseRules({ size: { axis: "up", meters: 1 } }), /size\.axis/);
  assert.throws(() => parseRules({ pivot: "top" }), /pivot/);
  assert.throws(() => parseRules({ maxMaterials: "2" }), /maxMaterials/);
  assert.throws(() => parseRules([]), /JSON object/);
});

test("check command: exit codes, JSON, sidecar, and bad input", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "threeport-check-"));
  try {
    const glb = join(workspace, "prop.glb");
    await writeFile(glb, await box({ size: [1.9, 0.76, 0.92] }));

    const defaults = run(["check", glb, "--json"]);
    assert.equal(defaults.status, 0, defaults.stderr);
    const report = JSON.parse(defaults.stdout);
    assert.equal(report.status, "warning");
    assert.equal(report.measured.triangles, 12);
    assert.equal(report.measured.colliders, 0);
    assert.equal(report.validation.gltf.errors, 0);

    const strict = run(["check", glb, "--rules", join(root, "examples", "prop-rules.json"), "--json"]);
    assert.equal(strict.status, 5);
    assert.equal(JSON.parse(strict.stdout).status, "error");
    assert.deepEqual(codes(JSON.parse(strict.stdout).issues), ["error:SIZE_MISMATCH", "error:PIVOT_MISMATCH", "error:COLLIDER_MISSING"]);

    await writeFile(join(workspace, "prop.asset.json"), JSON.stringify({ runtime: { colliders: { body: { data: { type: "box" } } } } }));
    const sidecar = run(["check", glb]);
    assert.equal(sidecar.status, 5);
    assert.match(sidecar.stdout, /COLLIDER_INVALID/);

    const badRules = join(workspace, "bad.json");
    await writeFile(badRules, '{"maxTriangle": 1}');
    const typo = run(["check", glb, "--rules", badRules, "--json"]);
    assert.equal(typo.status, 2);
    assert.equal(JSON.parse(typo.stdout).error.code, "RULES_INVALID");

    const notGlb = join(workspace, "fake.glb");
    await writeFile(notGlb, "not a glb");
    assert.equal(run(["check", notGlb]).status, 3);
    assert.equal(run(["check", join(workspace, "missing.glb")]).status, 3);
    assert.equal(run(["check"]).status, 2);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("export blocks an invalid Unity collider and judges the delivered GLB", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "threeport-export-check-"));
  try {
    const source = (collider, x) => [
      'import * as THREE from "three";',
      "export function createModel() {",
      "  const root = new THREE.Group();",
      "  const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());",
      `  body.name = "body"; body.position.x = ${x}; root.add(body);`,
      `  root.userData.sculptRuntime = { nodes: { body }, colliders: { body: ${collider} } };`,
      "  return root;",
      "}",
    ].join("\n");
    const invalid = join(workspace, "invalid.ts");
    await writeFile(invalid, source('{ type: "box" }', 0));
    const blocked = run(["export", invalid, "--out-dir", join(workspace, "a"), "--json"]);
    assert.equal(blocked.status, 5);
    assert.deepEqual(codes(JSON.parse(blocked.stdout).issues), ["error:COLLIDER_INVALID"]);

    const distant = join(workspace, "distant.ts");
    await writeFile(distant, source('{ type: "cylinder", radius: 1, height: 1 }', 500));
    const warned = run(["export", distant, "--out-dir", join(workspace, "b"), "--json"]);
    assert.equal(warned.status, 0, warned.stdout);
    assert.deepEqual(codes(JSON.parse(warned.stdout).issues), [
      "warning:COLLIDER_TYPE_UNSUPPORTED", "warning:PIVOT_OUTSIDE_MODEL",
    ]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

async function box({ size, offset = [0, 0, 0], rotation = [0, 0, 0, 1], scale = 1, instances = 0 }) {
  const document = new Document();
  const buffer = document.createBuffer();
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((bit) => [0, 1, 2].map((axis) => ((bit >> axis) & 1 ? 0.5 : -0.5) * size[axis] + offset[axis]));
  const position = document.createAccessor().setType("VEC3").setArray(new Float32Array(corners)).setBuffer(buffer);
  const indices = document.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(new Uint16Array([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]));
  const primitive = document.createPrimitive().setAttribute("POSITION", position).setIndices(indices).setMaterial(document.createMaterial("m"));
  const node = document.createNode("box").setMesh(document.createMesh("box").addPrimitive(primitive)).setRotation(rotation).setScale([scale, scale, scale]);
  if (instances > 0) {
    const translation = document.createAccessor().setType("VEC3").setArray(new Float32Array(instances * 3)).setBuffer(buffer);
    node.setExtension("EXT_mesh_gpu_instancing", document.createExtension(EXTMeshGPUInstancing).createInstancedMesh().setAttribute("TRANSLATION", translation));
  }
  document.createScene().addChild(node);
  return new NodeIO().registerExtensions([EXTMeshGPUInstancing]).writeBinary(document);
}

function run(args) {
  const browser = process.env.THREEPORT_BROWSER;
  if (browser && args[0] === "export") args.push("--browser-executable", browser);
  return spawnSync(process.execPath, [join(root, "dist", "cli.js"), ...args], { cwd: root, encoding: "utf8", timeout: 120_000 });
}
