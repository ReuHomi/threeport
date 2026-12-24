import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { Document } from "@gltf-transform/core";
import { KHRMaterialsEmissiveStrength } from "@gltf-transform/extensions";
import { createIO, judge, measureDocument, unknownExtensions } from "../dist/check.js";
import { applyTextures, findBlockers, place, simplify } from "../dist/fix.js";

const root = resolve(import.meta.dirname, "..");
const codes = (items) => items.map((item) => item.code);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-4, `${message ?? ""} ${actual} ≠ ${expected}`);

test("reduces indexed and unindexed meshes and keeps every attribute aligned", async () => {
  for (const indexed of [true, false]) {
    const document = sphere({ indexed });
    const before = measureDocument(document);
    const applied = await simplify(document, { maxTriangles: 500 });
    const after = measureDocument(document);
    assert.deepEqual(codes(applied), ["TRIANGLES_REDUCED"], `indexed=${indexed}`);
    assert.ok(after.triangles <= 500 && after.triangles > 300, `indexed=${indexed}: ${after.triangles}`);
    after.bounds.size.forEach((value, axis) => assert.ok(Math.abs(value - before.bounds.size[axis]) < 0.05));

    // On this sphere the normal is the position × 2 and U is X + 0.5. A wrong vertex map breaks both.
    const primitive = document.getRoot().listMeshes()[0].listPrimitives()[0];
    const [position, normal, uv] = ["POSITION", "NORMAL", "TEXCOORD_0"].map((name) => primitive.getAttribute(name));
    assert.equal(new Set([position.getCount(), normal.getCount(), uv.getCount()]).size, 1);
    assert.ok(position.getCount() < 500);
    for (let index = 0; index < position.getCount(); index += 1) {
      const point = position.getElement(index, []);
      near(normal.getElement(index, [])[0], point[0] * 2, "normal");
      near(uv.getElement(index, [])[0], point[0] + 0.5, "uv");
    }
  }
});

test("does not change a mesh that is within the limit", async () => {
  const document = sphere({});
  assert.deepEqual(await simplify(document, { maxTriangles: 1_000_000 }), []);
});

test("removes only emission that nobody can see", () => {
  const peaks = { black: [2, 1, 1], almostBlack: [13, 12, 10], visible: [60, 0, 0] };
  for (const [name, peak] of Object.entries(peaks)) {
    const document = new Document();
    const texture = document.createTexture(name);
    const material = document.createMaterial("m").setEmissiveTexture(texture).setEmissiveFactor([1, 1, 1]);
    const applied = applyTextures(document, [{ index: 0, peak }]);
    assert.equal(applied.length, name === "visible" ? 0 : 1, name);
    assert.equal(material.getEmissiveTexture() === null, name !== "visible", name);
    assert.equal(document.getRoot().listTextures().length, name === "visible" ? 1 : 0, name);
  }
});

test("keeps weak emission that a strength factor makes visible, and keeps shared textures", () => {
  const strong = new Document();
  const strength = strong.createExtension(KHRMaterialsEmissiveStrength).createEmissiveStrength().setEmissiveStrength(50);
  strong.createMaterial("m").setEmissiveTexture(strong.createTexture("e")).setEmissiveFactor([1, 1, 1]).setExtension("KHR_materials_emissive_strength", strength);
  assert.deepEqual(applyTextures(strong, [{ index: 0, peak: [13, 12, 10] }]), []);

  const shared = new Document();
  const texture = shared.createTexture("both");
  const material = shared.createMaterial("m").setEmissiveTexture(texture).setBaseColorTexture(texture).setEmissiveFactor([1, 1, 1]);
  assert.deepEqual(codes(applyTextures(shared, [{ index: 0, peak: [0, 0, 0] }])), ["BLACK_EMISSIVE_REMOVED"]);
  assert.equal(material.getBaseColorTexture(), texture);
  assert.equal(shared.getRoot().listTextures().length, 1);
});

test("moves and scales every top node together, below a root that stays at zero", () => {
  const document = sphere({});
  const scene = document.getRoot().listScenes()[0];
  const first = scene.listChildren()[0].setTranslation([3, 2, 1]).setRotation([0, 0, Math.SQRT1_2, Math.SQRT1_2]).setScale([2, 1, 1]);
  scene.addChild(document.createNode("second").setMesh(first.getMesh()).setTranslation([5, 2, 1]));
  const rules = { size: { axis: "y", meters: 0.5 }, pivot: "bottom" };
  const before = measureDocument(document);
  assert.deepEqual(codes(place(document, rules, judge(before, rules), "prop")), ["PIVOT_MOVED", "SIZE_SCALED"]);

  const after = measureDocument(document).bounds;
  near(after.size[1], 0.5);
  near(after.min[1], 0);
  near(after.min[0] + after.max[0], 0);
  near(after.min[2] + after.max[2], 0);
  near(after.size[0] / after.size[1], before.bounds.size[0] / before.bounds.size[1], "aspect ratio");
  assert.equal(scene.listChildren().length, 1);
  assert.equal(scene.listChildren()[0].getName(), "prop");
  assert.deepEqual(scene.listChildren()[0].getTranslation(), [0, 0, 0]);
  assert.deepEqual(judge(measureDocument(document), rules), []);
});

test("does not move a pivot that check accepts", () => {
  const document = sphere({});
  document.getRoot().listScenes()[0].listChildren()[0].setTranslation([0, 0.3, 0]);
  assert.deepEqual(place(document, {}, judge(measureDocument(document)), "prop"), []);
});

test("blocks animated files and files with extension data that it cannot keep", async () => {
  const document = sphere({});
  assert.deepEqual(findBlockers(document, []), []);
  document.createAnimation("open");
  assert.deepEqual(codes(findBlockers(document, ["KHR_physics_rigid_bodies"])), ["FIX_ANIMATED_UNSUPPORTED", "FIX_EXTENSION_UNSUPPORTED"]);

  const glb = await createIO().writeBinary(sphere({}));
  const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
  const text = Buffer.from(JSON.stringify({ ...json, extensionsUsed: ["KHR_physics_rigid_bodies", "KHR_materials_clearcoat"] }));
  const header = Buffer.alloc(20);
  header.writeUInt32LE(text.length, 12);
  assert.deepEqual(unknownExtensions(Buffer.concat([header, text])), ["KHR_physics_rigid_bodies"]);
});

test("fix command: writes a corrected copy, keeps the input, and reports what it did not solve", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "threeport-fix-"));
  try {
    const document = sphere({ scale: 1.9 });
    const material = document.getRoot().listMaterials()[0];
    material.setEmissiveTexture(document.createTexture("dark").setMimeType("image/png").setImage(png(64, [0, 0, 0]))).setEmissiveFactor([1, 1, 1]);
    material.setNormalTexture(document.createTexture("normal").setMimeType("image/png").setImage(png(64, [128, 128, 255])));
    const input = join(workspace, "raw.glb");
    await writeFile(input, await createIO().writeBinary(document));
    const original = await readFile(input);
    const rules = join(workspace, "rules.json");
    await writeFile(rules, JSON.stringify({ maxTriangles: 500, maxTextureSize: 16 }));
    const output = join(workspace, "out");

    const fixed = run(["fix", input, "--rules", rules, "--out-dir", output, "--json"]);
    assert.equal(fixed.status, 0, `${fixed.stdout}\n${fixed.stderr}`);
    const report = JSON.parse(fixed.stdout);
    assert.deepEqual(codes(report.applied), ["BLACK_EMISSIVE_REMOVED", "TEXTURE_RESIZED", "TRIANGLES_REDUCED", "PIVOT_MOVED"]);
    assert.deepEqual(codes(report.issues), ["SIZE_LOOKS_NORMALIZED"]);
    assert.equal(report.validation.gltf.errors, 0);
    assert.deepEqual((await readdir(output)).sort(), ["raw.compare.png", "raw.glb", "raw.report.json"]);
    assert.deepEqual(await readFile(input), original);
    assert.equal((await readFile(join(output, "raw.compare.png"))).readUInt32BE(16), 1920);

    const result = await createIO().readBinary(await readFile(join(output, "raw.glb")));
    const [texture] = result.getRoot().listTextures();
    assert.equal(result.getRoot().listTextures().length, 1);
    assert.deepEqual(texture.getSize(), [16, 16]);
    near(measureDocument(result).bounds.min[1], 0);

    assert.equal(run(["fix", input, "--out-dir", output]).status, 8);
    const same = run(["fix", input, "--out-dir", workspace, "--overwrite"]);
    assert.equal(same.status, 2);
    assert.deepEqual(await readFile(input), original);

    // The first rules file did not declare a size, so the fixed file still needs one.
    await writeFile(rules, JSON.stringify({ size: { axis: "y", meters: 0.6 }, maxTriangles: 4 }));
    const sized = run(["fix", join(output, "raw.glb"), "--rules", rules, "--out-dir", join(workspace, "sized"), "--json"]);
    assert.equal(sized.status, 5);
    assert.deepEqual(codes(JSON.parse(sized.stdout).applied), ["TRIANGLES_REDUCED", "SIZE_SCALED"]);
    assert.deepEqual(codes(JSON.parse(sized.stdout).issues), ["TRIANGLES_OVER_LIMIT"]);

    const clean = run(["fix", join(workspace, "sized", "raw.glb"), "--out-dir", join(workspace, "clean"), "--json"]);
    assert.equal(clean.status, 0);
    assert.deepEqual(JSON.parse(clean.stdout).applied, []);
    assert.equal(JSON.parse(clean.stdout).outputs, null);
    await assert.rejects(readdir(join(workspace, "clean")));

    await writeFile(join(workspace, "raw.asset.json"), "{}");
    assert.equal(run(["fix", input, "--out-dir", join(workspace, "sidecar")]).status, 5);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

/** A unit sphere with a normal and a UV that follow from the position. */
function sphere({ indexed = true, scale = 1 }) {
  const rings = 40;
  const points = [];
  const triangles = [];
  for (let ring = 0; ring <= rings; ring += 1) {
    for (let step = 0; step < rings; step += 1) {
      const polar = (ring / rings) * Math.PI;
      const turn = (step / rings) * Math.PI * 2;
      const pole = ring === 0 || ring === rings;
      points.push([pole ? 0 : Math.sin(polar) * Math.cos(turn) / 2, Math.cos(polar) / 2, pole ? 0 : Math.sin(polar) * Math.sin(turn) / 2]);
      if (ring === rings) continue;
      const next = (step + 1) % rings;
      const [a, b, c, d] = [ring * rings + step, ring * rings + next, (ring + 1) * rings + step, (ring + 1) * rings + next];
      if (ring > 0) triangles.push(a, b, c);
      if (ring < rings - 1) triangles.push(b, d, c);
    }
  }
  const order = indexed ? points.map((_, index) => index) : triangles;
  const document = new Document();
  const buffer = document.createBuffer();
  const attribute = (type, read) => document.createAccessor().setType(type).setBuffer(buffer).setArray(new Float32Array(order.flatMap((index) => read(points[index]))));
  const primitive = document.createPrimitive()
    .setAttribute("POSITION", attribute("VEC3", (point) => point))
    .setAttribute("NORMAL", attribute("VEC3", (point) => point.map((value) => value * 2)))
    .setAttribute("TEXCOORD_0", attribute("VEC2", (point) => [point[0] + 0.5, point[1] + 0.5]))
    .setMaterial(document.createMaterial("m"));
  if (indexed) primitive.setIndices(document.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(new Uint16Array(triangles)));
  document.createScene().addChild(document.createNode("ball").setScale([scale, scale, scale]).setMesh(document.createMesh("ball").addPrimitive(primitive)));
  return document;
}

function png(size, color) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(8);
    frame.writeUInt32BE(data.length, 0);
    frame.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
  };
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  const row = Buffer.from([0, ...Array.from({ length: size }, () => color).flat()]);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array(size).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

function run(args) {
  const browser = process.env.THREEPORT_BROWSER;
  if (browser) args.push("--browser-executable", browser);
  return spawnSync(process.execPath, [join(root, "dist", "cli.js"), ...args], { cwd: root, encoding: "utf8", timeout: 120_000 });
}
