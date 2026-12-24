import { Logger, NodeIO, getBounds, type Document } from "@gltf-transform/core";
import { ALL_EXTENSIONS, type InstancedMesh } from "@gltf-transform/extensions";
import type { Issue, Severity } from "./browser.js";

type Vector3 = [number, number, number];
type Axis = "x" | "y" | "z";
type Pivot = "bottom" | "center" | "any";

/** Project decisions. A rule that the project declares is an error when broken; a built-in default is only a warning. */
export type CheckRules = {
  size?: { axis: Axis; meters: number; tolerance?: number };
  pivot?: Pivot;
  maxTriangles?: number;
  maxMaterials?: number;
  maxTextureSize?: number;
  requireCollider?: boolean;
};

export type Measurements = {
  meshes: number;
  triangles: number;
  materials: number;
  textures: Array<{ name: string; width: number | null; height: number | null }>;
  /** Null when the bounds cannot be measured faithfully (GPU instancing). */
  bounds: { min: Vector3; max: Vector3; size: Vector3 } | null;
};

export const DEFAULTS = { maxTriangles: 50_000, maxMaterials: 8, maxTextureSize: 2048 };
const DEFAULT_SIZE_TOLERANCE = 0.05;
const PIVOT_TOLERANCE = 0.02;
const AXES: Axis[] = ["x", "y", "z"];
const UNITY_COLLIDERS = ["box", "sphere", "capsule"];

export function createIO(): NodeIO {
  return new NodeIO().setLogger(new Logger(Logger.Verbosity.SILENT)).registerExtensions(ALL_EXTENSIONS);
}

export async function measureGlb(glb: Uint8Array): Promise<Measurements> {
  return measureDocument(await createIO().readBinary(glb));
}

/** Lists extensions that the reader ignores. A rewrite of the file would remove their data. */
export function unknownExtensions(glb: Uint8Array): string[] {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true)))) as { extensionsUsed?: string[] };
  const known = new Set<string>(ALL_EXTENSIONS.map((extension) => extension.EXTENSION_NAME));
  return (json.extensionsUsed ?? []).filter((name) => !known.has(name));
}

export function measureDocument(document: Document): Measurements {
  const root = document.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  let meshes = 0;
  let triangles = 0;
  let instanced = false;
  const materials = new Set<unknown>();

  scene?.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const instances = node.getExtension<InstancedMesh>("EXT_mesh_gpu_instancing")?.listAttributes()[0]?.getCount();
    if (instances !== undefined) instanced = true;
    meshes += 1;
    for (const primitive of mesh.listPrimitives()) {
      const count = primitive.getIndices()?.getCount() ?? primitive.getAttribute("POSITION")?.getCount() ?? 0;
      const mode = primitive.getMode();
      // 4 = TRIANGLES, 5 = TRIANGLE_STRIP, 6 = TRIANGLE_FAN; points and lines have no triangles.
      const primitiveTriangles = mode === 4 ? Math.floor(count / 3) : mode === 5 || mode === 6 ? Math.max(count - 2, 0) : 0;
      triangles += primitiveTriangles * (instances ?? 1);
      const material = primitive.getMaterial();
      if (material) materials.add(material);
    }
  });

  let bounds: Measurements["bounds"] = null;
  if (scene && !instanced) {
    const { min, max } = getBounds(scene);
    if ([...min, ...max].every(Number.isFinite)) {
      bounds = {
        min: [...min] as Vector3,
        max: [...max] as Vector3,
        size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      };
    }
  }

  return {
    meshes,
    triangles,
    materials: materials.size,
    textures: root.listTextures().map((texture, index) => {
      const size = texture.getSize();
      return { name: texture.getName() || `texture-${index}`, width: size?.[0] ?? null, height: size?.[1] ?? null };
    }),
    bounds,
  };
}

export function judge(measured: Measurements, rules: CheckRules = {}, colliderCount?: number): Issue[] {
  const issues: Issue[] = [];
  if (measured.meshes === 0) {
    issues.push(issue("error", "NO_MESHES", "The default scene contains no meshes."));
    return issues;
  }

  if (measured.bounds) {
    judgeSize(measured.bounds, rules, issues);
    judgePivot(measured.bounds, rules, issues);
  } else {
    issues.push(issue(
      rules.size || (rules.pivot && rules.pivot !== "any") ? "error" : "warning",
      "BOUNDS_NOT_MEASURED",
      "Size and pivot were not checked because the bounds could not be measured. GPU-instanced meshes cause this.",
      "Convert instances to ordinary meshes and run the check again.",
    ));
  }

  judgeLimit(measured.triangles, "maxTriangles", "TRIANGLES_OVER_LIMIT", "triangles", "Reduce the mesh, for example with the Blender Decimate modifier.", rules, issues);
  judgeLimit(measured.materials, "maxMaterials", "MATERIALS_OVER_LIMIT", "materials", "Merge materials. Each material normally adds a draw call.", rules, issues);

  const sized = measured.textures.filter((texture) => texture.width !== null && texture.height !== null);
  const largest = Math.max(0, ...sized.map((texture) => Math.max(texture.width ?? 0, texture.height ?? 0)));
  judgeLimit(largest, "maxTextureSize", "TEXTURE_OVER_LIMIT", "pixels on the longest texture side", "Resize the texture.", rules, issues);
  if (sized.length < measured.textures.length) {
    issues.push(issue(
      rules.maxTextureSize === undefined ? "warning" : "error",
      "TEXTURE_SIZE_NOT_MEASURED",
      `${measured.textures.length - sized.length} texture(s) have an unreadable image size.`,
      "Convert the texture to PNG or JPEG.",
    ));
  }

  if (rules.requireCollider && !colliderCount) {
    issues.push(issue("error", "COLLIDER_MISSING", "The rules require a collider, but no collider is declared.", "Run threeport fix with these rules to add a collider, or declare one in the asset sidecar next to the GLB."));
  }
  return issues;
}

function judgeSize({ min, max, size }: { min: Vector3; max: Vector3; size: Vector3 }, rules: CheckRules, issues: Issue[]): void {
  if (rules.size) {
    const { axis, meters, tolerance = DEFAULT_SIZE_TOLERANCE } = rules.size;
    const actual = size[AXES.indexOf(axis)] ?? 0;
    if (Math.abs(actual - meters) > meters * tolerance) {
      issues.push(issue(
        "error",
        "SIZE_MISMATCH",
        `The ${axis.toUpperCase()} size is ${round(actual)} m. The rules require ${round(meters)} m (±${round(tolerance * 100)}%).`,
        actual > 0 ? `Scale the model by ${round(meters / actual)}.` : "The model is flat on this axis. Check the axis in the rules.",
      ));
    }
    return;
  }
  const longest = Math.max(...size);
  if (longest > 50 || longest < 0.01) {
    issues.push(issue("warning", "SIZE_IMPLAUSIBLE", `The longest side is ${round(longest)} m. This is unusual for a prop.`, "Check the source unit, then declare the real size with the 'size' rule."));
  } else if (centerOf(min, max).every((value) => Math.abs(value) <= longest * PIVOT_TOLERANCE) && (near(longest, 1, 0.02) || (longest >= 1.88 && longest <= 2.02))) {
    // A hand-made 1 m crate is common. Only a normalized size together with an exactly centered origin is the generator pattern.
    issues.push(issue("warning", "SIZE_LOOKS_NORMALIZED", `The longest side is ${round(longest)} m and the origin is at the exact center. Generators often scale every model to such a box, so this is possibly not the real size.`, "Declare the real size with the 'size' rule. threeport does not guess it."));
  }
}

function judgePivot({ min, max, size }: { min: Vector3; max: Vector3; size: Vector3 }, rules: CheckRules, issues: Issue[]): void {
  if (rules.pivot === "any") return;
  const tolerance = Math.max(...size) * PIVOT_TOLERANCE;
  const center = centerOf(min, max);
  const centeredXZ = Math.abs(center[0]) <= tolerance && Math.abs(center[2]) <= tolerance;
  const atBottom = centeredXZ && Math.abs(min[1]) <= tolerance;
  const atCenter = centeredXZ && Math.abs(center[1]) <= tolerance;
  const toBottom = `Move the model by (${move(-center[0])}, ${move(-min[1])}, ${move(-center[2])}) m to put the origin at the bottom center. Do this before you scale it.`;

  if (rules.pivot === "bottom" && !atBottom) {
    issues.push(issue("error", "PIVOT_MISMATCH", "The rules require the origin at the bottom center of the model.", toBottom));
  } else if (rules.pivot === "center" && !atCenter) {
    issues.push(issue("error", "PIVOT_MISMATCH", "The rules require the origin at the center of the model.", `Move the model by (${center.map((value) => move(-value)).join(", ")}) m. Do this before you scale it.`));
  } else if (!rules.pivot && min.some((value, index) => value > tolerance || (max[index] ?? 0) < -tolerance)) {
    issues.push(issue("warning", "PIVOT_OUTSIDE_MODEL", "The origin is outside the model. The model rotates around a distant point.", toBottom));
  } else if (!rules.pivot && atCenter && !atBottom) {
    issues.push(issue("warning", "PIVOT_AT_CENTER", `The origin is at the center. If you place the model on a floor, ${round(-min[1])} m goes below the floor.`, `${toBottom} If the center is correct, set the 'pivot' rule to 'center'.`));
  }
}

function judgeLimit(
  actual: number,
  rule: "maxTriangles" | "maxMaterials" | "maxTextureSize",
  code: string,
  unit: string,
  fix: string,
  rules: CheckRules,
  issues: Issue[],
): void {
  const declared = rules[rule];
  const limit = declared ?? DEFAULTS[rule];
  if (actual <= limit) return;
  const source = declared === undefined ? "threeport default" : "project";
  issues.push(issue(
    declared === undefined ? "warning" : "error",
    code,
    `The model has ${actual.toLocaleString("en-US")} ${unit}. The ${source} limit is ${limit.toLocaleString("en-US")}.`,
    declared === undefined ? `${fix} If this value is correct for your project, set the '${rule}' rule.` : fix,
  ));
}

/** Applies the same collider contract as unity/Editor/ThreeportPrefabBuilder.cs, before the asset reaches Unity. */
export function auditColliders(colliders: Record<string, { data?: unknown }>): Issue[] {
  const issues: Issue[] = [];
  for (const [key, entry] of Object.entries(colliders)) {
    const data = (entry && typeof entry.data === "object" && !Array.isArray(entry.data) ? entry.data : null) as Record<string, unknown> | null;
    if (!data) {
      issues.push(issue("error", "COLLIDER_INVALID", `Collider '${key}' has no data object.`, "Declare a type and dimensions."));
      continue;
    }
    const type = typeof data.type === "string" ? data.type.toLowerCase() : "missing";
    if (!UNITY_COLLIDERS.includes(type)) {
      issues.push(issue("warning", "COLLIDER_TYPE_UNSUPPORTED", `Collider '${key}' has the type '${type}'. The Unity package skips it.`, "Use box, sphere, or capsule."));
      continue;
    }
    const problems: string[] = [];
    if (data.offset !== undefined && data.offset !== null && !isVector3(data.offset)) problems.push("offset must be three finite numbers");
    const boxSize = data.size ?? data.scale;
    if (type === "box" && !(isVector3(boxSize) && boxSize.every((value) => value > 0))) problems.push("size must be three positive numbers");
    if (type !== "box" && !isPositive(data.radius)) problems.push("radius must be a positive number");
    if (type === "capsule" && !isPositive(data.height)) problems.push("height must be a positive number");
    if (type === "capsule" && data.direction !== undefined && data.direction !== null && ![0, 1, 2].includes(data.direction as number)) {
      problems.push("direction must be 0, 1, or 2");
    }
    if (problems.length > 0) {
      issues.push(issue("error", "COLLIDER_INVALID", `Collider '${key}' (${type}) cannot be built in Unity: ${problems.join("; ")}.`, "Correct the collider values in the source."));
    }
  }
  return issues;
}

/** Rejects unknown keys so that a typing error cannot silently disable a rule. */
export function parseRules(value: unknown): CheckRules {
  if (!isRecord(value)) throw new Error("The rules file must contain one JSON object.");
  const known = ["size", "pivot", "maxTriangles", "maxMaterials", "maxTextureSize", "requireCollider"];
  rejectUnknown(value, known, "rule");
  if (value.size !== undefined) {
    if (!isRecord(value.size)) throw new Error("'size' must be an object with 'axis' and 'meters'.");
    rejectUnknown(value.size, ["axis", "meters", "tolerance"], "'size' key");
    if (!AXES.includes(value.size.axis as Axis)) throw new Error("'size.axis' must be x, y, or z.");
    if (!isPositive(value.size.meters)) throw new Error("'size.meters' must be a positive number.");
    if (value.size.tolerance !== undefined && !isPositive(value.size.tolerance)) throw new Error("'size.tolerance' must be a positive number. For example, 0.05 is 5%.");
  }
  if (value.pivot !== undefined && !["bottom", "center", "any"].includes(value.pivot as string)) {
    throw new Error("'pivot' must be bottom, center, or any.");
  }
  for (const key of ["maxTriangles", "maxMaterials", "maxTextureSize"]) {
    if (value[key] !== undefined && !(isPositive(value[key]) && Number.isInteger(value[key]))) throw new Error(`'${key}' must be a positive integer.`);
  }
  if (value.requireCollider !== undefined && typeof value.requireCollider !== "boolean") throw new Error("'requireCollider' must be true or false.");
  return value as CheckRules;
}

function rejectUnknown(value: Record<string, unknown>, known: string[], label: string): void {
  const unknown = Object.keys(value).filter((key) => !known.includes(key));
  if (unknown.length > 0) throw new Error(`Unknown ${label}: ${unknown.join(", ")}. Use ${known.join(", ")}.`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isVector3(value: unknown): value is Vector3 {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number" && Number.isFinite(item));
}

function centerOf(min: Vector3, max: Vector3): Vector3 {
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

function near(value: number, target: number, tolerance: number): boolean {
  return Math.abs(value - target) <= tolerance;
}

function round(value: number): string {
  return (Number(value.toPrecision(3)) + 0).toString();
}

/** Positions below 0.1 mm are export noise, not a correction. */
function move(value: number): string {
  return (Math.round(value * 10_000) / 10_000 + 0).toString();
}

function issue(severity: Severity, code: string, message: string, fix?: string): Issue {
  return { severity, code, message, ...(fix ? { fix } : {}) };
}
