import type { Document } from "@gltf-transform/core";
import type { Issue } from "./browser.js";
import { ensureRoot, type AppliedFix } from "./fix.js";

export const COLLIDER_CHOICES = ["auto", "box", "sphere", "capsule"] as const;
export type ColliderChoice = (typeof COLLIDER_CHOICES)[number];

type Vector3 = [number, number, number];
type Shape =
  | { type: "box"; size: Vector3 }
  | { type: "sphere"; radius: number }
  /** direction: 0 is X, 1 is Y, 2 is Z. height includes the two round ends, as in Unity. */
  | { type: "capsule"; radius: number; height: number; direction: 0 | 1 | 2 };
export type FittedCollider = {
  shape: Shape;
  center: Vector3;
  /** Distance from the bottom of the model down to the bottom of the collider, in meters. */
  below: number;
  /** Part of the collider volume that the model fills. Null if the mesh has large openings. */
  fill: number | null;
};

const NODE_NAME = "threeport-collider";
/** Unity rejects a size of zero, so a flat model gets this thickness in meters. */
const MIN_SIZE = 0.001;
const LOOSE_FILL = 0.35;
/** Part of the model height. A collider that goes lower holds the model above the floor. */
const BELOW_TOLERANCE = 0.02;

/**
 * Fits one primitive that contains every vertex. 'auto' takes the primitive with the smallest volume,
 * but not one that extends below the model, because the model must be able to stand on a floor.
 */
export function fitCollider(document: Document, choice: ColliderChoice): FittedCollider | null {
  const geometry = readWorldGeometry(document);
  if (!geometry) return null;
  const { points, center, size, meshVolume } = geometry;

  const candidates: Shape[] = [];
  if (choice === "auto" || choice === "box") candidates.push({ type: "box", size: size.map((value) => Math.max(value, MIN_SIZE)) as Vector3 });
  if (choice === "auto" || choice === "sphere") candidates.push({ type: "sphere", radius: Math.max(farthest(points, center), MIN_SIZE / 2) });
  if (choice === "auto" || choice === "capsule") {
    const capsules = ([0, 1, 2] as const).map((direction) => fitCapsule(points, center, direction));
    candidates.push(...capsules.sort((a, b) => volume(a) - volume(b)).slice(0, 1));
  }
  const below = (shape: Shape) => Math.max(0, halfHeight(shape) - size[1] / 2);
  // The box is always a candidate for 'auto', and it never extends below the model.
  const usable = choice === "auto" ? candidates.filter((shape) => shape.type === "box" || below(shape) <= size[1] * BELOW_TOLERANCE) : candidates;
  // Candidates go from simple to complex. A rounding difference must not select the more complex shape.
  const shape = usable.reduce((best, candidate) => (volume(candidate) < volume(best) * 0.99 ? candidate : best));
  return { shape, center, below: below(shape) > size[1] * BELOW_TOLERANCE && size[1] > MIN_SIZE ? below(shape) : 0, fill: meshVolume === null ? null : Math.min(1, meshVolume / volume(shape)) };
}

/** Adds an empty node at the collider center. The sidecar connects the collider to this node. */
export function addCollider(document: Document, fitted: FittedCollider, rootName: string): { runtime: Record<string, unknown>; applied: AppliedFix; issues: Issue[] } {
  // A second run on the same model must not collect old collider nodes.
  for (const old of document.getRoot().listNodes()) {
    if (old.getExtras().threeportId === NODE_NAME && !old.getMesh() && old.listChildren().length === 0) old.dispose();
  }
  const root = ensureRoot(document, rootName);
  const node = document.createNode(NODE_NAME).setTranslation(fitted.center).setExtras({ threeportId: NODE_NAME });
  root.addChild(node);
  const reference = { id: NODE_NAME, name: NODE_NAME, path: `${NODE_NAME}#${root.listChildren().indexOf(node)}` };
  const percent = fitted.fill === null ? null : Math.round(fitted.fill * 100);
  const issues: Issue[] = [];
  if (fitted.fill !== null && fitted.fill < LOOSE_FILL) {
    issues.push({ severity: "warning", code: "COLLIDER_LOOSE", message: `The model fills only approximately ${percent}% of the collider. Other objects can hit empty space.`, fix: "Look at the collider row of the comparison image. If the fit is not good enough, use several colliders or a mesh collider in Unity." });
  }
  if (fitted.below > 0) {
    issues.push({ severity: "warning", code: "COLLIDER_BELOW_MODEL", message: `The collider extends ${meters(fitted.below)} m below the model. Physics will hold the model above the floor.`, fix: "Use --collider box or --collider auto if the model must stand on a floor." });
  }
  return {
    runtime: {
      detected: true,
      nodes: { collider: reference },
      meshes: {},
      sockets: {},
      colliders: { collider: { node: reference, data: { ...fitted.shape, offset: [0, 0, 0], isTrigger: false } } },
      destructionGroups: {},
    },
    applied: {
      code: "COLLIDER_ADDED",
      message: `Added a ${describe(fitted.shape)}. ${percent === null ? "The fit was not estimated, because the mesh has openings." : `The model fills approximately ${percent}% of it.`}`,
    },
    issues,
  };
}

function halfHeight(shape: Shape): number {
  if (shape.type === "box") return shape.size[1] / 2;
  return shape.type === "capsule" && shape.direction === 1 ? shape.height / 2 : shape.radius;
}

function meters(value: number): string {
  return Number(value.toPrecision(3)).toString();
}

function describe(shape: Shape): string {
  if (shape.type === "box") return `box collider (${shape.size.map(meters).join(" × ")} m)`;
  if (shape.type === "sphere") return `sphere collider (radius ${meters(shape.radius)} m)`;
  return `capsule collider (radius ${meters(shape.radius)} m, height ${meters(shape.height)} m, ${"XYZ"[shape.direction]} axis)`;
}

function volume(shape: Shape): number {
  if (shape.type === "box") return shape.size[0] * shape.size[1] * shape.size[2];
  const ball = (4 / 3) * Math.PI * shape.radius ** 3;
  return shape.type === "sphere" ? ball : ball + Math.PI * shape.radius ** 2 * Math.max(0, shape.height - 2 * shape.radius);
}

function fitCapsule(points: Float64Array, center: Vector3, direction: 0 | 1 | 2): Extract<Shape, { type: "capsule" }> {
  const across = [0, 1, 2].filter((axis) => axis !== direction);
  const radial = (index: number) => Math.hypot(...across.map((axis) => (points[index + axis] ?? 0) - (center[axis] ?? 0)));
  let radius = MIN_SIZE / 2;
  for (let index = 0; index < points.length; index += 3) radius = Math.max(radius, radial(index));
  // Move the two ball centers apart until every point is inside.
  let half = 0;
  for (let index = 0; index < points.length; index += 3) {
    const along = Math.abs((points[index + direction] ?? 0) - center[direction]);
    half = Math.max(half, along - Math.sqrt(Math.max(0, radius ** 2 - radial(index) ** 2)));
  }
  return { type: "capsule", radius, height: 2 * (half + radius), direction };
}

function farthest(points: Float64Array, center: Vector3): number {
  let result = 0;
  for (let index = 0; index < points.length; index += 3) {
    result = Math.max(result, Math.hypot((points[index] ?? 0) - center[0], (points[index + 1] ?? 0) - center[1], (points[index + 2] ?? 0) - center[2]));
  }
  return result;
}

function readWorldGeometry(document: Document): { points: Float64Array; center: Vector3; size: Vector3; meshVolume: number | null } | null {
  const scene = document.getRoot().getDefaultScene() ?? document.getRoot().listScenes()[0];
  const parts: Array<{ points: Float64Array; indices: ArrayLike<number> | null }> = [];
  let supported = true;
  scene?.traverse((node) => {
    const mesh = node.getMesh();
    if (!mesh) return;
    if (node.getExtension("EXT_mesh_gpu_instancing")) supported = false;
    const m = node.getWorldMatrix();
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute("POSITION");
      if (!position) continue;
      const points = new Float64Array(position.getCount() * 3);
      const p: number[] = [];
      for (let index = 0; index < position.getCount(); index += 1) {
        position.getElement(index, p);
        const [x = 0, y = 0, z = 0] = p;
        points[index * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        points[index * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        points[index * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      const indices = primitive.getIndices()?.getArray() ?? Array.from({ length: position.getCount() }, (_, index) => index);
      parts.push({ points, indices: primitive.getMode() === 4 ? indices : null });
    }
  });
  if (!supported || parts.length === 0) return null;

  const points = new Float64Array(parts.reduce((total, part) => total + part.points.length, 0));
  let offset = 0;
  for (const part of parts) {
    points.set(part.points, offset);
    offset += part.points.length;
  }
  const min: Vector3 = [Infinity, Infinity, Infinity];
  const max: Vector3 = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < points.length; index += 1) {
    const axis = (index % 3) as 0 | 1 | 2;
    min[axis] = Math.min(min[axis], points[index] ?? 0);
    max[axis] = Math.max(max[axis], points[index] ?? 0);
  }
  const center = min.map((value, axis) => (value + (max[axis] ?? 0)) / 2) as Vector3;
  const size = min.map((value, axis) => (max[axis] ?? 0) - value) as Vector3;
  return { points, center, size, meshVolume: closedVolume(parts, center, Math.hypot(...size)) };
}

/** Returns null if the surface has large openings, because then the volume has no meaning. */
function closedVolume(parts: Array<{ points: Float64Array; indices: ArrayLike<number> | null }>, center: Vector3, diagonal: number): number | null {
  let sixVolumes = 0;
  let area = 0;
  // In a closed surface, each edge is used in both directions, so all edges cancel out.
  // The key uses rounded positions, because a seam has several vertices at almost the same position.
  const keyOf = (point: Vector3) => point.map((value) => Math.round((value / diagonal) * 1e5)).join();
  const openEdges = new Map<string, { count: number; length: number }>();
  for (const { points, indices } of parts) {
    if (!indices) return null;
    const read = (corner: number): Vector3 => {
      const index = (indices[corner] ?? 0) * 3;
      return [(points[index] ?? 0) - center[0], (points[index + 1] ?? 0) - center[1], (points[index + 2] ?? 0) - center[2]];
    };
    for (let corner = 0; corner + 2 < indices.length; corner += 3) {
      const [a, b, c] = [read(corner), read(corner + 1), read(corner + 2)];
      for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
        const [fromKey, toKey] = [keyOf(from), keyOf(to)];
        if (fromKey === toKey) continue;
        const forward = fromKey < toKey;
        const key = forward ? `${fromKey}|${toKey}` : `${toKey}|${fromKey}`;
        const count = (openEdges.get(key)?.count ?? 0) + (forward ? 1 : -1);
        if (count === 0) openEdges.delete(key);
        else openEdges.set(key, { count, length: Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) });
      }
      const normal = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      sixVolumes += a[0] * normal[0] + a[1] * normal[1] + a[2] * normal[2];
      area += Math.hypot(...normal);
    }
  }
  const result = Math.abs(sixVolumes / 6);
  // Generated meshes often have very small holes. They do not change the volume much.
  const openLength = [...openEdges.values()].reduce((sum, edge) => sum + edge.length, 0);
  return result > 0 && openLength < 0.1 * Math.sqrt(area / 2) ? result : null;
}

function cross(a: Vector3, b: Vector3): Vector3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
