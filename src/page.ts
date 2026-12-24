import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { FittedCollider } from "./collider.js";
import type { TextureJob, TextureResult } from "./fix.js";

/** Runs in Chromium, because Node.js has no image decoder. */
export async function processTexture(url: string, job: TextureJob): Promise<TextureResult> {
  const blob = new Blob([await (await fetch(url)).arrayBuffer()], { type: job.mimeType });
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const { width, height } = bitmap;
  const context = canvas(width, height);
  context.drawImage(bitmap, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  const peak: [number, number, number] = [0, 0, 0];
  for (let index = 0; index < pixels.length; index += 4) {
    for (let channel = 0; channel < 3; channel += 1) peak[channel] = Math.max(peak[channel] ?? 0, pixels[index + channel] ?? 0);
  }

  const ratio = job.maxSize / Math.max(width, height);
  if (ratio >= 1) return { index: job.index, peak };
  const target = canvas(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)));
  target.imageSmoothingQuality = "high";
  target.drawImage(bitmap, 0, 0, target.canvas.width, target.canvas.height);
  const encoded = target.canvas.toDataURL(job.mimeType, 0.92);
  return { index: job.index, peak, resized: { base64: encoded.slice(encoded.indexOf(",") + 1), width: target.canvas.width, height: target.canvas.height } };
}

/** Draws each model from four sides, one model per row, and returns a PNG. */
export async function renderComparison(rows: Array<{ url: string; label: string; collider?: FittedCollider }>): Promise<string> {
  const tile = 480;
  const sheet = canvas(tile * 4, tile * rows.length);
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(tile, tile);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment()).texture;

  for (const [row, { url, label, collider }] of rows.entries()) {
    const { scene: model } = await new GLTFLoader().loadAsync(url);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x555a60);
    scene.environment = environment;
    scene.add(model);
    if (collider) scene.add(drawCollider(collider));
    const bounds = new THREE.Box3().setFromObject(scene);
    const center = bounds.getCenter(new THREE.Vector3());
    const distance = bounds.getSize(new THREE.Vector3()).length() * 1.4;
    const camera = new THREE.PerspectiveCamera(40, 1, distance / 100, distance * 10);
    const directions = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0.62, 0.45, 0.64)];
    for (const [column, direction] of directions.entries()) {
      camera.position.copy(direction).normalize().multiplyScalar(distance).add(center);
      camera.lookAt(center);
      renderer.render(scene, camera);
      sheet.drawImage(renderer.domElement, column * tile, row * tile);
    }
    sheet.font = "26px sans-serif";
    sheet.fillStyle = "#ffffff";
    sheet.fillText(label, 16, row * tile + 36);
  }
  const encoded = sheet.canvas.toDataURL("image/png");
  return encoded.slice(encoded.indexOf(",") + 1);
}

function drawCollider({ shape, center }: FittedCollider): THREE.Object3D {
  const geometry = shape.type === "box"
    ? new THREE.EdgesGeometry(new THREE.BoxGeometry(...shape.size))
    : new THREE.WireframeGeometry(shape.type === "sphere"
      ? new THREE.SphereGeometry(shape.radius, 20, 12)
      : new THREE.CapsuleGeometry(shape.radius, Math.max(0, shape.height - 2 * shape.radius), 6, 20));
  if (shape.type === "capsule" && shape.direction === 0) geometry.rotateZ(Math.PI / 2);
  if (shape.type === "capsule" && shape.direction === 2) geometry.rotateX(Math.PI / 2);
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x39ff6a, toneMapped: false }));
  lines.position.set(...center);
  return lines;
}

function canvas(width: number, height: number): CanvasRenderingContext2D {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  const context = element.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Canvas 2D is unavailable.");
  return context;
}
