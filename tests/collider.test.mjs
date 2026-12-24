import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { Document } from "@gltf-transform/core";
import * as THREE from "three";
import { auditColliders, createIO } from "../dist/check.js";
import { addCollider, fitCollider } from "../dist/collider.js";

const root = resolve(import.meta.dirname, "..");
const codes = (items) => items.map((item) => item.code);
const lying = (geometry) => geometry.rotateZ(Math.PI / 2);

test("auto takes the tightest primitive that does not go below the model", () => {
  const cases = [
    ["box", model(new THREE.BoxGeometry(1, 0.5, 2))],
    ["sphere", model(new THREE.SphereGeometry(0.5, 48, 32))],
    ["capsule", model(new THREE.CapsuleGeometry(0.3, 1, 16, 48))],
    ["capsule", model(lying(new THREE.CylinderGeometry(0.2, 0.2, 3, 64)))],
    // A sphere and a vertical capsule are smaller for these two, but they extend below the floor.
    ["box", model(new THREE.SphereGeometry(0.5, 48, 32).scale(1, 0.85, 1))],
    ["box", model(new THREE.CylinderGeometry(0.2, 0.2, 3, 64))],
  ];
  for (const [index, [expected, document]] of cases.entries()) {
    const fitted = fitCollider(document, "auto");
    assert.equal(fitted.shape.type, expected, `case ${index}`);
    assert.equal(fitted.below, 0, `case ${index}`);
  }
  assert.equal(fitCollider(cases[3][1], "auto").shape.direction, 0);
});

test("each collider contains the whole model at the node that Unity resolves", () => {
  for (const choice of ["auto", "box", "sphere", "capsule"]) {
    const document = model(new THREE.TorusKnotGeometry(0.4, 0.1, 80, 12), { translation: [3, 1, -2], rotation: [0.2705981, 0.2705981, 0, 0.9238795], scale: [2, 0.5, 1] });
    const points = worldPoints(document);
    const { runtime } = addCollider(document, fitCollider(document, choice), "prop");
    assert.deepEqual(auditColliders(runtime.colliders), []);
    const { node, data } = runtime.colliders.collider;
    const target = resolveLikeUnity(document, node.path);
    assert.equal(target.getName(), node.name);
    assert.deepEqual(target.getWorldScale().map((value) => Math.round(value * 1e6) / 1e6), [1, 1, 1]);
    const center = target.getWorldTranslation();
    for (const point of points) assert.ok(contains(data, point.map((value, axis) => value - center[axis])), `${choice} does not contain ${point}`);
  }
});

test("reports the fill, and does not guess it for a mesh with openings", () => {
  const ball = fitCollider(model(new THREE.SphereGeometry(0.5, 64, 48)), "box");
  assert.ok(Math.abs(ball.fill - Math.PI / 6) < 0.01, String(ball.fill));
  assert.ok(Math.abs(fitCollider(model(new THREE.BoxGeometry(1, 2, 3)), "box").fill - 1) < 1e-6);
  assert.equal(fitCollider(model(new THREE.CylinderGeometry(0.5, 0.5, 1, 64, 1, true)), "box").fill, null);
  assert.equal(fitCollider(model(new THREE.PlaneGeometry(1, 1)), "box").fill, null);
  assert.ok(fitCollider(model(new THREE.PlaneGeometry(1, 1)), "box").shape.size.every((value) => value > 0));
});

test("warns about a loose collider and about one that goes below the model", () => {
  const issues = (document, choice) => codes(addCollider(document, fitCollider(document, choice), "prop").issues);
  const thin = () => model(lying(new THREE.CylinderGeometry(0.02, 0.02, 1, 32)));
  assert.deepEqual(issues(thin(), "sphere"), ["COLLIDER_LOOSE", "COLLIDER_BELOW_MODEL"]);
  assert.deepEqual(issues(thin(), "auto"), []);
});

test("a second run replaces the old collider node", () => {
  const document = model(new THREE.BoxGeometry(1, 1, 1));
  addCollider(document, fitCollider(document, "box"), "prop");
  const { runtime } = addCollider(document, fitCollider(document, "sphere"), "prop");
  const nodes = document.getRoot().listNodes().filter((node) => node.getName() === "threeport-collider");
  assert.equal(nodes.length, 1);
  assert.equal(resolveLikeUnity(document, runtime.colliders.collider.node.path), nodes[0]);
});

test("fix command: writes the trio that the Unity package requires", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "threeport-collider-"));
  try {
    const input = join(workspace, "prop.glb");
    await writeFile(input, await createIO().writeBinary(model(new THREE.BoxGeometry(0.4, 0.6, 0.4))));
    const rules = join(workspace, "rules.json");
    await writeFile(rules, JSON.stringify({ requireCollider: true }));
    const output = join(workspace, "out");
    assert.equal(run(["fix", input, "--collider", "mesh"]).status, 2);
    assert.match(run(["check", input, "--rules", rules]).stdout, /COLLIDER_MISSING/);

    const fixed = run(["fix", input, "--rules", rules, "--out-dir", output, "--json"]);
    assert.equal(fixed.status, 0, `${fixed.stdout}\n${fixed.stderr}`);
    assert.deepEqual((await readdir(output)).sort(), ["prop.asset.json", "prop.compare.png", "prop.glb", "prop.report.json"]);
    // The same values that ThreeportPrefabBuilder.ValidateHandoff reads.
    const [asset, report] = await Promise.all(["asset", "report"].map(async (kind) => JSON.parse(await readFile(join(output, `prop.${kind}.json`), "utf8"))));
    for (const file of [asset, report]) assert.deepEqual([file.schemaVersion, file.target], ["0.1", "unity"]);
    assert.ok(["pass", "warning"].includes(report.status));
    assert.equal(report.validation.gltf.errors, 0);
    assert.deepEqual(asset.coordinates, { handedness: "right", upAxis: "Y", unit: "meter", metersPerSourceUnit: 1 });
    const glb = await readFile(join(output, "prop.glb"));
    assert.equal(report.artifact.sha256, createHash("sha256").update(glb).digest("hex"));
    assert.equal(basename(report.outputs.asset), "prop.asset.json");
    const document = await createIO().readBinary(glb);
    assert.equal(resolveLikeUnity(document, asset.runtime.colliders.collider.node.path)?.getName(), "threeport-collider");
    // Three rows: before, after, and the collider.
    assert.equal((await readFile(join(output, "prop.compare.png"))).readUInt32BE(20), 1440);
    assert.equal(run(["check", join(output, "prop.glb"), "--rules", rules]).status, 0);

    // A run without a collider must not keep the sidecar of the earlier run.
    assert.equal(run(["fix", input, "--out-dir", output, "--overwrite"]).status, 0);
    assert.deepEqual((await readdir(output)).sort(), ["prop.compare.png", "prop.glb", "prop.report.json"]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

function model(geometry, { translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] } = {}) {
  const document = new Document();
  const buffer = document.createBuffer();
  const primitive = document.createPrimitive()
    .setAttribute("POSITION", document.createAccessor().setType("VEC3").setBuffer(buffer).setArray(new Float32Array(geometry.attributes.position.array)))
    .setIndices(document.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(new Uint32Array(geometry.index.array)));
  const node = document.createNode("shape").setMesh(document.createMesh("shape").addPrimitive(primitive));
  document.createScene().addChild(node.setTranslation(translation).setRotation(rotation).setScale(scale));
  return document;
}

function worldPoints(document) {
  const node = document.getRoot().listNodes().find((item) => item.getMesh());
  const matrix = new THREE.Matrix4().fromArray(node.getWorldMatrix());
  const position = node.getMesh().listPrimitives()[0].getAttribute("POSITION");
  return Array.from({ length: position.getCount() }, (_, index) => new THREE.Vector3(...position.getElement(index, [])).applyMatrix4(matrix).toArray());
}

/** The same steps as ResolvePath in ThreeportPrefabBuilder.cs. The single scene node is the prefab root. */
function resolveLikeUnity(document, path) {
  const top = document.getRoot().listScenes()[0].listChildren();
  assert.equal(top.length, 1);
  let current = top[0];
  for (const segment of path.split("/")) {
    const hash = segment.lastIndexOf("#");
    const child = current.listChildren()[Number(segment.slice(hash + 1))];
    if (child?.getName() !== decodeURIComponent(segment.slice(0, hash))) return null;
    current = child;
  }
  return current;
}

function contains(data, point) {
  const slack = 1e-5;
  if (data.type === "box") return point.every((value, axis) => Math.abs(value) <= data.size[axis] / 2 + slack);
  if (data.type === "sphere") return Math.hypot(...point) <= data.radius + slack;
  const half = data.height / 2 - data.radius;
  const closest = point.map((value, axis) => (axis === data.direction ? Math.max(-half, Math.min(half, value)) : 0));
  return Math.hypot(...point.map((value, axis) => value - closest[axis])) <= data.radius + slack;
}

function run(args) {
  const browser = process.env.THREEPORT_BROWSER;
  if (browser && args[0] === "fix") args.push("--browser-executable", browser);
  return spawnSync(process.execPath, [join(root, "dist", "cli.js"), ...args], { cwd: root, encoding: "utf8", timeout: 120_000 });
}
