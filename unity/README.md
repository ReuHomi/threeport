# threeport Unity package

This local Unity package turns a threeport trio into an editable Prefab:

```text
model.glb + model.asset.json + model.report.json
    → Assets/threeport/Build Unity Prefab from GLB
    → model.prefab (unique path, Mesh/Material hierarchy, sockets, primitive colliders)
```

Install this folder as a local package in Unity Package Manager, or copy it into
`Packages/com.reuhomi.threeport`. Install a compatible glTFast version first;
the package consumes the imported GLB and does not implement another GLB importer.
After publication, use the Git URL `https://github.com/reuhomi/threeport.git?path=/unity`.

Select the `.glb` in the Project window and choose **Assets > threeport > Build
Unity Prefab from GLB**. The matching `.asset.json` and `.report.json` must sit
beside the GLB. The command creates a new unique `.prefab`; it never overwrites
an existing Prefab.

The package restores only explicit `box`, `sphere`, and `capsule` collider data,
and adds a `ThreeportSocket` marker to verified socket Transforms. Collider
dimensions are local node-space values; the GLB hierarchy already contains the
meter scale from `metersPerSourceUnit`, so the package does not multiply them a
second time. Collider center offsets are stored in glTF/Three.js right-handed
space and are converted to Unity by negating X; sizes, radii, and heights are
unchanged.

After creation, review Transform scale, collider center/size/radius/height,
Rigidbody mass, axis orientation, and materials in the Unity Inspector. threeport
does not infer physical mass, visual equivalence, mesh colliders, or gameplay
behavior.

For CI or a headless editor, call:

```text
-threeportGlb Assets/Handoff/model.glb
-executeMethod Threeport.Editor.ThreeportPrefabBuilder.BuildFromCommandLine
```
