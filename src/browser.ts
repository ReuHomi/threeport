import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

export type Target = "portable" | "unity" | "blender";
export type Severity = "error" | "warning";

export type Issue = {
  severity: Severity;
  code: string;
  message: string;
  path?: string;
  fix?: string;
};

type NodeReference = {
  id: string;
  name: string;
  path: string;
};

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type BrowserExportResult = {
  glbBase64?: string;
  issues: Issue[];
  audit: {
    objects: number;
    meshes: number;
    vertices: number;
    triangles: number;
    materials: number;
    textures: number;
    boundsSourceUnits: [number, number, number];
  };
  runtime: {
    detected: boolean;
    nodes: Record<string, NodeReference>;
    meshes: Record<string, NodeReference>;
    sockets: Record<string, NodeReference & {
      worldPosition: [number, number, number];
      worldRotation: [number, number, number, number];
      worldScale: [number, number, number];
    }>;
    colliders: Record<string, { node?: NodeReference; data: JsonValue }>;
    destructionGroups: Record<string, NodeReference[]>;
  };
};

type ExportOptions = {
  factory: string;
  metersPerUnit: number;
  target: Target;
};

type RuntimeData = {
  nodes?: Record<string, unknown>;
  meshes?: Record<string, unknown>;
  sockets?: Record<string, unknown>;
  colliders?: Record<string, unknown>;
  destructionGroups?: Record<string, unknown>;
};

export async function exportScene(factory: unknown, options: ExportOptions, availableFactories: string[] = []): Promise<BrowserExportResult> {
  if (typeof factory !== "function") {
    const available = availableFactories.length > 0 ? ` Available function exports: ${availableFactories.join(", ")}.` : "";
    throw new Error(`Export '${options.factory}' is not a function.${available} Pass the intended name with --factory.`);
  }

  const root = await factory();
  if (!(root instanceof THREE.Object3D)) {
    throw new Error(`Factory '${options.factory}' must return a THREE.Object3D.`);
  }

  root.updateMatrixWorld(true);
  const issues: Issue[] = [];
  const audit = auditScene(root, options.target, issues);
  if (issues.some((issue) => issue.severity === "error")) {
    return { issues, audit, runtime: emptyRuntime() };
  }

  root.scale.multiplyScalar(options.metersPerUnit);
  assignStableIds(root);
  root.updateMatrixWorld(true);
  const runtime = extractRuntime(root, issues, options.target);
  if (issues.some((item) => item.severity === "error")) {
    return { issues, audit, runtime };
  }
  sanitizeUserData(root, issues);
  root.updateMatrixWorld(true);

  const exported = await new GLTFExporter().parseAsync(root, {
    binary: true,
    onlyVisible: false,
    includeCustomExtensions: false,
  });
  if (!(exported instanceof ArrayBuffer)) {
    throw new Error("GLTFExporter returned JSON instead of a binary GLB.");
  }

  // ponytail: base64 keeps the browser bridge tiny; stream chunks if real assets routinely exceed 25 MB.
  return { glbBase64: arrayBufferToBase64(exported), issues, audit, runtime };
}

function auditScene(root: THREE.Object3D, target: Target, issues: Issue[]): BrowserExportResult["audit"] {
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  let objects = 0;
  let meshes = 0;
  let vertices = 0;
  let triangles = 0;

  root.traverse((object) => {
    objects += 1;
    if ((object as THREE.BatchedMesh).isBatchedMesh) {
      issues.push(issue(
        "error",
        "BATCHED_MESH_UNSUPPORTED",
        "BatchedMesh uses renderer-specific batch data that v0.1 cannot hand off faithfully.",
        objectPath(object),
        "Convert it to ordinary Mesh objects before export.",
      ));
    }
    if ((object as THREE.SkinnedMesh).isSkinnedMesh) {
      issues.push(issue("error", "SKINNING_UNSUPPORTED", "SkinnedMesh export is outside the v0.1 static-prop scope.", objectPath(object), "Convert it to a static Mesh for v0.1."));
    }
    if ((object as THREE.Sprite).isSprite) {
      issues.push(issue("error", "SPRITE_UNSUPPORTED", "Sprite objects are not included by the GLB export path.", objectPath(object), "Replace the sprite with mesh geometry or remove it from the exported root."));
    }
    if ((object as THREE.Camera).isCamera || (object as THREE.Light).isLight) {
      issues.push(issue("warning", "SCENE_CONTENT_INCLUDED", `${object.type} is scene setup rather than static-prop geometry and may import differently.`, objectPath(object), "Remove cameras and lights when exporting a reusable prop."));
    }
    if ((object as THREE.Line).isLine || (object as THREE.Points).isPoints) {
      issues.push(issue("warning", "NON_MESH_PRIMITIVE", `${object.type} is outside the tested hard-surface prop scope.`, objectPath(object), "Use ordinary Mesh geometry if target importers must render it consistently."));
    }
    if (!(object as THREE.Mesh).isMesh) return;

    meshes += 1;
    const mesh = object as THREE.Mesh;
    const instanceCount = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1;
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      issues.push(issue("warning", "INSTANCING_TARGET_DEPENDENT", "InstancedMesh exports through EXT_mesh_gpu_instancing, which must be supported by the target importer.", objectPath(object), "Convert instances to ordinary meshes if the target does not support the extension."));
    }
    const position = mesh.geometry.getAttribute("position");
    if (position) vertices += position.count * instanceCount;
    triangles += Math.floor((mesh.geometry.index?.count ?? position?.count ?? 0) / 3) * instanceCount;
    if (Object.values(mesh.geometry.morphAttributes).some((attributes) => attributes.length > 0)) {
      issues.push(issue("warning", "MORPH_TARGETS_UNTESTED", "Morph targets can be exported by glTF but are outside the v0.1 validation fixtures.", objectPath(object), "Visually verify every morph in the target engine, or remove morph attributes for a static prop."));
    }

    const meshMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of meshMaterials) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if ((value as THREE.Texture | undefined)?.isTexture) textures.add(value as THREE.Texture);
      }
      auditMaterial(material, target, object, issues);
    }
  });

  if (meshes === 0) {
    issues.push(issue("error", "NO_MESHES", "The factory returned no meshes."));
  }
  if (root.animations.length > 0) {
    issues.push(issue("error", "ANIMATION_UNSUPPORTED", "Animation clips are outside the v0.1 static-prop scope.", undefined, "Remove animation clips or export a static pose."));
  }

  const bounds = new THREE.Box3().setFromObject(root);
  const boundsSize = meshes > 0 ? bounds.getSize(new THREE.Vector3()).toArray() : [0, 0, 0];
  return {
    objects,
    meshes,
    vertices,
    triangles,
    materials: materials.size,
    textures: textures.size,
    boundsSourceUnits: boundsSize as [number, number, number],
  };
}

function auditMaterial(material: THREE.Material, target: Target, object: THREE.Object3D, issues: Issue[]): void {
  const candidate = material as THREE.Material & Record<string, unknown>;
  const path = objectPath(object);

  if ((material as THREE.ShaderMaterial).isShaderMaterial || (material as THREE.RawShaderMaterial).isRawShaderMaterial) {
    issues.push(issue("error", "SHADER_MATERIAL_UNSUPPORTED", `${material.type} cannot be represented faithfully in core glTF PBR.`, path, "Use MeshStandardMaterial or MeshPhysicalMaterial."));
    return;
  }
  if (!(material as THREE.MeshStandardMaterial).isMeshStandardMaterial && !(material as THREE.MeshBasicMaterial).isMeshBasicMaterial) {
    issues.push(issue("warning", "MATERIAL_APPROXIMATED", `${material.type} is approximated as glTF metallic-roughness material.`, path, "Use MeshStandardMaterial or MeshPhysicalMaterial for predictable PBR output."));
  }
  if (candidate.displacementMap) {
    issues.push(issue("warning", "DISPLACEMENT_NOT_BAKED", "displacementMap is not baked into geometry and may be lost.", path, "Bake the displacement into geometry before exporting."));
  }
  if (candidate.bumpMap) {
    issues.push(issue("warning", "BUMP_TARGET_DEPENDENT", "bumpMap uses an extension that is not supported consistently by game importers.", path, "Prefer a normalMap or verify the material in the target importer."));
  }
  if (target === "unity") {
    for (const [property, code] of [
      ["anisotropy", "UNITY_ANISOTROPY_LIMITED"],
      ["clearcoat", "UNITY_CLEARCOAT_LIMITED"],
      ["iridescence", "UNITY_IRIDESCENCE_LIMITED"],
      ["sheen", "UNITY_SHEEN_LIMITED"],
      ["transmission", "UNITY_TRANSMISSION_LIMITED"],
    ] as const) {
      if (typeof candidate[property] === "number" && candidate[property] > 0) {
        issues.push(issue("warning", code, `${property} support depends on the Unity render pipeline and glTFast material path.`, path, `Set ${property} to 0 for the safest handoff, or verify it in the project's render pipeline.`));
      }
    }
  }
}

function assignStableIds(root: THREE.Object3D): void {
  let index = 0;
  root.traverse((object) => {
    object.userData.threeportId = `tp-${String(index).padStart(4, "0")}`;
    index += 1;
  });
}

function extractRuntime(root: THREE.Object3D, issues: Issue[], target: Target): BrowserExportResult["runtime"] {
  const runtime = root.userData.sculptRuntime as RuntimeData | undefined;
  if (!runtime || typeof runtime !== "object") return emptyRuntime();

  const nodes: Record<string, NodeReference> = {};
  for (const [key, value] of Object.entries(runtime.nodes ?? {})) {
    if (isSceneNode(value, root)) nodes[key] = nodeReference(value, root);
  }

  const meshes: Record<string, NodeReference> = {};
  for (const [key, value] of Object.entries(runtime.meshes ?? {})) {
    if (isSceneNode(value, root)) meshes[key] = nodeReference(value, root);
  }

  const sockets: BrowserExportResult["runtime"]["sockets"] = {};
  for (const [key, value] of Object.entries(runtime.sockets ?? {})) {
    if (!isSceneNode(value, root)) {
      issues.push(issue(target === "unity" ? "error" : "warning", "SOCKET_NODE_UNRESOLVED", `Socket '${key}' has no matching runtime node.`, undefined, "Reference an Object3D inside the exported root."));
      continue;
    }
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    value.matrixWorld.decompose(position, rotation, scale);
    sockets[key] = {
      ...nodeReference(value, root),
      worldPosition: position.toArray(),
      worldRotation: rotation.toArray(),
      worldScale: scale.toArray(),
    };
  }

  const colliders: BrowserExportResult["runtime"]["colliders"] = {};
  for (const [key, value] of Object.entries(runtime.colliders ?? {})) {
    const explicitNode = value && typeof value === "object" && "node" in value && isSceneNode(value.node, root)
      ? nodeReference(value.node, root)
      : undefined;
    const linkedNode = explicitNode ?? nodes[key];
    colliders[key] = {
      ...(linkedNode ? { node: linkedNode } : {}),
      data: toJsonValue(value),
    };
    if (!linkedNode) {
      const colliderType = value && typeof value === "object" && "type" in value && typeof value.type === "string"
        ? value.type.toLowerCase()
        : undefined;
      const supportedByUnity = colliderType === "box" || colliderType === "sphere" || colliderType === "capsule";
      issues.push(issue(target === "unity" && supportedByUnity ? "error" : "warning", "COLLIDER_NODE_UNRESOLVED", `Collider '${key}' has no matching runtime node.`, undefined, "Use the same key in sculptRuntime.nodes or reference an Object3D inside the exported root with collider.node."));
    }
  }

  const destructionGroups: Record<string, NodeReference[]> = {};
  for (const [key, value] of Object.entries(runtime.destructionGroups ?? {})) {
    if (!Array.isArray(value)) continue;
    destructionGroups[key] = value
      .filter((node): node is THREE.Object3D => node instanceof THREE.Object3D)
      .map((node) => nodeReference(node, root));
  }

  return { detected: true, nodes, meshes, sockets, colliders, destructionGroups };
}

function emptyRuntime(): BrowserExportResult["runtime"] {
  return { detected: false, nodes: {}, meshes: {}, sockets: {}, colliders: {}, destructionGroups: {} };
}

function isSceneNode(value: unknown, root: THREE.Object3D): value is THREE.Object3D {
  return value instanceof THREE.Object3D && (value === root || root.getObjectById(value.id) === value);
}

function sanitizeUserData(root: THREE.Object3D, issues: Issue[]): void {
  root.traverse((object) => {
    const state = { dropped: false };
    object.userData = toJsonValue(object.userData, new WeakSet(), state) as Record<string, unknown>;
    if (state.dropped) {
      issues.push(issue("warning", "USER_DATA_PRUNED", "Non-JSON or circular userData was removed after known runtime metadata was extracted.", objectPath(object), "Move gameplay references into sculptRuntime or plain JSON userData."));
    }
  });
}

function toJsonValue(value: unknown, seen = new WeakSet<object>(), state = { dropped: false }): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") {
    state.dropped = true;
    return value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "undefined") {
    state.dropped = true;
    return null;
  }
  if (value instanceof THREE.Object3D) {
    state.dropped = true;
    return null;
  }
  if (seen.has(value)) {
    state.dropped = true;
    return null;
  }
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => toJsonValue(item, seen, state));

  const result: { [key: string]: JsonValue } = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "sculptRuntime") continue;
    result[key] = toJsonValue(item, seen, state);
  }
  return result;
}

function nodeReference(node: THREE.Object3D, root: THREE.Object3D): NodeReference {
  return {
    id: String(node.userData.threeportId),
    name: node.name || node.type,
    path: relativeObjectPath(node, root),
  };
}

function relativeObjectPath(node: THREE.Object3D, root: THREE.Object3D): string {
  const parts: string[] = [];
  for (let current: THREE.Object3D | null = node; current && current !== root; current = current.parent) {
    const siblingIndex = current.parent ? current.parent.children.indexOf(current) : 0;
    parts.push(`${encodeURIComponent(current.name || current.type)}#${siblingIndex}`);
  }
  return parts.reverse().join("/");
}

function objectPath(node: THREE.Object3D): string {
  const parts: string[] = [];
  for (let current: THREE.Object3D | null = node; current; current = current.parent) {
    const siblingIndex = current.parent ? current.parent.children.indexOf(current) : 0;
    parts.push(`${encodeURIComponent(current.name || current.type)}#${siblingIndex}`);
  }
  return parts.reverse().join("/");
}

function issue(severity: Severity, code: string, message: string, path?: string, fix?: string): Issue {
  return { severity, code, message, ...(path ? { path } : {}), ...(fix ? { fix } : {}) };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
