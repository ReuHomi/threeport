import type { Document, Node, Primitive, Texture } from "@gltf-transform/core";
import type { EmissiveStrength } from "@gltf-transform/extensions";
import { MeshoptSimplifier } from "meshoptimizer";
import type { Issue } from "./browser.js";
import { DEFAULTS, measureDocument, type CheckRules } from "./check.js";

export type AppliedFix = { code: string; message: string };
export type TextureJob = { index: number; mimeType: string; maxSize: number };
export type TextureResult = {
  index: number;
  /** Highest value of each color channel, 0 to 255. */
  peak: [number, number, number];
  resized?: { base64: string; width: number; height: number };
};

/** The largest shape change that simplification can make, as a part of the model size. */
const MAX_SIMPLIFY_ERROR = 0.05;
/** Linear emission below this value is not visible. It is approximately 16 of 255 in an sRGB texture. */
const INVISIBLE_EMISSION = 0.005;
const PIVOT_CODES = ["PIVOT_MISMATCH", "PIVOT_AT_CENTER", "PIVOT_OUTSIDE_MODEL"];
const BROWSER_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Finds content that these fixes cannot keep correct. An empty list means that the file can be fixed. */
export function findBlockers(document: Document, unknownExtensions: string[]): Issue[] {
  const root = document.getRoot();
  const blockers: Issue[] = [];
  if (root.listSkins().length > 0 || root.listAnimations().length > 0) {
    blockers.push({ severity: "error", code: "FIX_ANIMATED_UNSUPPORTED", message: "The GLB has a skin or an animation. fix supports static props only.", fix: "Export a static pose." });
  }
  if (unknownExtensions.length > 0) {
    blockers.push({ severity: "error", code: "FIX_EXTENSION_UNSUPPORTED", message: `fix would remove data of these glTF extensions: ${unknownExtensions.join(", ")}.`, fix: "Export the GLB without these extensions." });
  }
  return blockers;
}

/** Selects only the textures that need pixels: emissive textures and textures above the size limit. */
export function planTextures(document: Document, rules: CheckRules): TextureJob[] {
  const maxSize = rules.maxTextureSize ?? DEFAULTS.maxTextureSize;
  const emissive = new Set(document.getRoot().listMaterials().map((material) => material.getEmissiveTexture()));
  return document.getRoot().listTextures().flatMap((texture, index) => {
    const mimeType = texture.getMimeType();
    const oversized = Math.max(...(texture.getSize() ?? [0])) > maxSize;
    return BROWSER_IMAGE_TYPES.includes(mimeType) && (oversized || emissive.has(texture)) ? [{ index, mimeType, maxSize }] : [];
  });
}

export function applyTextures(document: Document, results: TextureResult[]): AppliedFix[] {
  const applied: AppliedFix[] = [];
  const textures = document.getRoot().listTextures();
  const peaks = new Map<Texture, TextureResult["peak"]>();
  const removed = new Set<Texture>();
  for (const result of results) {
    const texture = textures[result.index];
    if (texture) peaks.set(texture, result.peak);
  }

  for (const material of document.getRoot().listMaterials()) {
    const texture = material.getEmissiveTexture();
    const peak = texture && peaks.get(texture);
    if (!texture || !peak) continue;
    const strength = material.getExtension<EmissiveStrength>("KHR_materials_emissive_strength")?.getEmissiveStrength() ?? 1;
    const factor = material.getEmissiveFactor();
    if (peak.some((value, channel) => srgbToLinear(value / 255) * (factor[channel] ?? 0) * strength > INVISIBLE_EMISSION)) continue;
    material.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]);
    applied.push({ code: "BLACK_EMISSIVE_REMOVED", message: `Removed the emissive texture of material '${material.getName()}'. Its brightest value is ${Math.max(...peak)} of 255.` });
    // The document root is always one parent. No other parent means that no material uses the texture.
    if (texture.listParents().length <= 1) {
      removed.add(texture);
      texture.dispose();
    }
  }

  for (const { index, resized } of results) {
    const texture = textures[index];
    if (!texture || !resized || removed.has(texture)) continue;
    const before = texture.getSize();
    texture.setImage(new Uint8Array(Buffer.from(resized.base64, "base64")));
    applied.push({ code: "TEXTURE_RESIZED", message: `Resized texture '${texture.getName() || index}' from ${before?.join(" × ")} to ${resized.width} × ${resized.height}.` });
  }
  return applied;
}

/** Reduces each triangle primitive by the same ratio. It stops early if the shape would change too much. */
export async function simplify(document: Document, rules: CheckRules): Promise<AppliedFix[]> {
  const limit = rules.maxTriangles ?? DEFAULTS.maxTriangles;
  const before = measureDocument(document).triangles;
  if (before <= limit) return [];
  await MeshoptSimplifier.ready;

  let error = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      if (primitive.getMode() === 4) error = Math.max(error, simplifyPrimitive(document, primitive, limit / before));
    }
  }
  const after = measureDocument(document).triangles;
  if (after === before) return [];
  return [{
    code: "TRIANGLES_REDUCED",
    message: `Reduced the triangles from ${before.toLocaleString("en-US")} to ${after.toLocaleString("en-US")}. The estimated shape error is ${Number((error * 100).toPrecision(2))}% of the model size.`,
  }];
}

function simplifyPrimitive(document: Document, primitive: Primitive, ratio: number): number {
  const vertexCount = primitive.getAttribute("POSITION")?.getCount();
  if (!vertexCount) return 0;
  // Unused vertices at a used position look like seams, and seams block the simplifier. Remove them first.
  compact(document, primitive, primitive.getIndices() ? Uint32Array.from(primitive.getIndices()?.getArray() ?? []) : weld(primitive, vertexCount));

  const position = primitive.getAttribute("POSITION");
  const indices = primitive.getIndices();
  if (!position || !indices) return 0;
  const source = Uint32Array.from(indices.getArray() ?? []);
  const target = Math.max(1, Math.floor((source.length / 3) * ratio)) * 3;
  const normal = primitive.getAttribute("NORMAL");
  const [reduced, error] = normal
    ? MeshoptSimplifier.simplifyWithAttributes(source, readFloats(position), 3, readFloats(normal), 3, [0.5, 0.5, 0.5], null, target, MAX_SIMPLIFY_ERROR)
    : MeshoptSimplifier.simplify(source, readFloats(position), 3, target, MAX_SIMPLIFY_ERROR);
  compact(document, primitive, reduced);
  return error;
}

/** Keeps only the vertices that 'indices' uses. */
function compact(document: Document, primitive: Primitive, indices: Uint32Array): void {
  // compactMesh rewrites 'indices' in place and returns old vertex → new vertex.
  const [remap, uniqueCount] = MeshoptSimplifier.compactMesh(indices);
  const buffer = primitive.getAttribute("POSITION")?.getBuffer() ?? null;
  for (const owner of [primitive, ...primitive.listTargets()]) {
    for (const source of owner.listAttributes()) {
      const values = source.getArray();
      if (!values) continue;
      const width = source.getElementSize();
      const compacted = values.slice(0, uniqueCount * width);
      for (let vertex = 0; vertex < source.getCount(); vertex += 1) {
        const destination = remap[vertex];
        if (destination === undefined || destination >= uniqueCount) continue;
        for (let item = 0; item < width; item += 1) compacted[destination * width + item] = values[vertex * width + item] ?? 0;
      }
      const accessor = document.createAccessor(source.getName()).setType(source.getType()).setNormalized(source.getNormalized()).setBuffer(buffer).setArray(compacted);
      owner.swap(source, accessor);
      if (source.listParents().length <= 1) source.dispose();
    }
  }
  const oldIndices = primitive.getIndices();
  primitive.setIndices(document.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(uniqueCount <= 65_535 ? Uint16Array.from(indices) : indices.slice()));
  if (oldIndices && oldIndices.listParents().length <= 1) oldIndices.dispose();
}

/** Gives equal vertices of an unindexed mesh the same index. Without this, no edge is shared and nothing can collapse. */
function weld(primitive: Primitive, vertexCount: number): Uint32Array {
  const streams = [primitive, ...primitive.listTargets()].flatMap((owner) => owner.listAttributes()).map((accessor) => ({ values: accessor.getArray() ?? [], width: accessor.getElementSize() }));
  const first = new Map<string, number>();
  return Uint32Array.from({ length: vertexCount }, (_, vertex) => {
    let key = "";
    for (const { values, width } of streams) {
      for (let item = 0; item < width; item += 1) key += `${values[vertex * width + item]},`;
    }
    const match = first.get(key);
    if (match !== undefined) return match;
    first.set(key, vertex);
    return vertex;
  });
}

function readFloats(accessor: NonNullable<ReturnType<Primitive["getAttribute"]>>): Float32Array {
  const array = accessor.getArray();
  if (array instanceof Float32Array) return array;
  const result = new Float32Array(accessor.getCount() * accessor.getElementSize());
  const element: number[] = [];
  for (let index = 0; index < accessor.getCount(); index += 1) result.set(accessor.getElement(index, element), index * accessor.getElementSize());
  return result;
}

/** Corrects the origin and, only if the project declared a size, the scale. */
export function place(document: Document, rules: CheckRules, issues: Issue[], rootName: string): AppliedFix[] {
  const bounds = measureDocument(document).bounds;
  const scene = document.getRoot().getDefaultScene() ?? document.getRoot().listScenes()[0];
  if (!bounds || !scene) return [];
  const applied: AppliedFix[] = [];
  const { min, max, size } = bounds;

  let offset: [number, number, number] = [0, 0, 0];
  if (issues.some((item) => PIVOT_CODES.includes(item.code))) {
    const toCenter = rules.pivot === "center";
    offset = [-(min[0] + max[0]) / 2, toCenter ? -(min[1] + max[1]) / 2 : -min[1], -(min[2] + max[2]) / 2];
    applied.push({ code: "PIVOT_MOVED", message: `Moved the origin to the ${toCenter ? "center" : "bottom center"} of the model.` });
  }

  let scale = 1;
  if (rules.size && issues.some((item) => item.code === "SIZE_MISMATCH")) {
    const actual = size[["x", "y", "z"].indexOf(rules.size.axis)] ?? 0;
    if (actual > 0) {
      scale = rules.size.meters / actual;
      applied.push({ code: "SIZE_SCALED", message: `Scaled the model by ${Number(scale.toPrecision(4))}. The ${rules.size.axis.toUpperCase()} size is now ${rules.size.meters} m.` });
    }
  }
  if (applied.length === 0) return applied;

  for (const child of ensureRoot(document, rootName).listChildren()) {
    const [x, y, z] = child.getTranslation();
    const [sx, sy, sz] = child.getScale();
    child.setTranslation([(x + offset[0]) * scale, (y + offset[1]) * scale, (z + offset[2]) * scale]);
    child.setScale([sx * scale, sy * scale, sz * scale]);
  }
  return applied;
}

/**
 * Returns a single empty top node that stays at zero. An importer can use a single top node as the
 * prefab root and overwrite its position, so corrections go on the children of this node.
 */
export function ensureRoot(document: Document, name: string): Node {
  const scene = document.getRoot().getDefaultScene() ?? document.getRoot().listScenes()[0] ?? document.createScene();
  const children = scene.listChildren();
  const [first] = children;
  if (first && children.length === 1 && !first.getMesh() && first.getMatrix().every((value, index) => value === (index % 5 === 0 ? 1 : 0))) return first;
  const root = document.createNode(name);
  for (const child of children) {
    scene.removeChild(child);
    root.addChild(child);
  }
  scene.addChild(root);
  return root;
}

function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}
