import * as THREE from "three";

export function createDemoCrate(): THREE.Group {
  const root = new THREE.Group();
  root.name = "DemoCrate";

  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D is unavailable.");
  context.fillStyle = "#7a4c24";
  context.fillRect(0, 0, 64, 64);
  context.strokeStyle = "#d8a35b";
  context.lineWidth = 8;
  context.strokeRect(4, 4, 56, 56);
  context.beginPath();
  context.moveTo(8, 8);
  context.lineTo(56, 56);
  context.moveTo(56, 8);
  context.lineTo(8, 56);
  context.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshPhysicalMaterial({ map: texture, roughness: 0.78, metalness: 0.04 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  body.name = "crate-body-mesh";

  const bodyPivot = new THREE.Group();
  bodyPivot.name = "crate-body";
  bodyPivot.position.y = 0.5;
  bodyPivot.add(body);
  root.add(bodyPivot);

  const topSocket = new THREE.Object3D();
  topSocket.name = "socket-top";
  topSocket.position.y = 1;
  root.add(topSocket);

  root.userData.sculptRuntime = {
    nodes: { body: bodyPivot },
    meshes: { body },
    sockets: { top: topSocket },
    colliders: {
      body: { type: "box", offset: [0.25, 0.1, -0.2], scale: [1, 1, 1], isTrigger: false },
    },
    destructionGroups: { crate: [bodyPivot] },
  };
  return root;
}
