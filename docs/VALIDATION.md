# Validation evidence

Date: 2026-08-24 (Asia/Seoul)
Reference input: `examples/img2threejs-prop.ts` → `createDemoCrate`

This file separates build, format validation, and target-application evidence. It is not a claim about assets that were not tested.

## Environment

| Layer | Version |
|---|---|
| OS | Windows 11 |
| Node.js | 22.17.0 |
| Three.js | 0.185.1 |
| Browser runtime | Microsoft Edge (installed system browser) |
| Khronos glTF Validator npm package | 2.0.0-dev.3.10 |
| Blender | 4.5.0 |
| Unity Editor | 6000.0.40f1 |
| Unity glTFast | 6.12.1 |

## Results

| Check | Result | Evidence |
|---|---|---|
| TypeScript build | PASS | `tsc -p tsconfig.json`, exit 0 |
| npm dependency audit | PASS | 61 packages audited, 0 vulnerabilities |
| End-to-end integration tests | PASS | 2 tests, 2 passes, parent exit 0 |
| Repeat-export safety | PASS | default refusal exit 8; `--overwrite` replaced the complete validated set |
| Structured CLI errors | PASS | usage exit 2, factory exit 3, audit blocker exit 5, JSON output parsed |
| Unsupported ShaderMaterial negative case | PASS | blocked with `SHADER_MATERIAL_UNSUPPORTED`; no final GLB |
| GLB standard validation | PASS | 0 errors, 0 warnings, 0 infos, 0 hints |
| Blender background import | PASS | Blender process exit 0 |
| Unity glTFast import | PASS | Unity process exit 0 |
| Unity threeport Prefab package | PASS | Runtime/Editor asmdefs compile; headless process exit 0; socket + BoxCollider inspected |

Reference GLB:

```text
bytes: 3256
sha256: 90371a8d5502b62cfcae8d5d88326e7846c08e0fe3f116098dc8b549266787ba
objects: 4
meshes: 1
materials: 1
textures: 1
triangles: 12
boundsSourceUnits: [1, 1, 1]
```

### Blender 4.5 result

```json
{
  "status": "pass",
  "blenderVersion": "4.5.0",
  "objects": 4,
  "meshes": 1,
  "materials": 1,
  "triangles": 12,
  "objectNames": [
    "DemoCrate",
    "crate-body",
    "crate-body-mesh",
    "socket-top"
  ]
}
```

### Unity 6 result

The GLB was copied into a temporary Unity project with the official glTFast package and imported through its `ScriptedImporter`. An Editor CLI method loaded the produced GameObject asset and inspected the imported hierarchy.

```json
{
  "status": "pass",
  "unityVersion": "6000.0.40f1",
  "gltfastVersion": "6.12.1",
  "transforms": 4,
  "meshes": 1,
  "materials": 1,
  "triangles": 12,
  "texturedMaterials": 1,
  "names": [
    "crate-body",
    "crate-body-mesh",
    "demo-crate",
    "socket-top"
  ]
}
```

The Unity process ended with exit code 0. The same reference GLB was re-exported and rechecked in Blender and Unity after the CLI/audit usability hardening on 2026-08-24. The result proves structural import for this reference asset; it does not prove in-game appearance on every render pipeline or device.

### Unity threeport Prefab consumer

The local `unity/` package was added to the same disposable Unity project through a `file:` package reference. Unity resolved `com.unity.cloud.gltfast@6.12.1` and `com.unity.nuget.newtonsoft-json@3.2.2`, compiled the Runtime and Editor assembly definitions, imported the GLB, and ran the package's headless entry point.

Command shape (the method calls `EditorApplication.Exit` so `-quit` is intentionally omitted):

```powershell
Unity.exe -batchmode -nographics `
  -projectPath .\work\threeport-unity-validation `
  -threeportGlb Assets/prefab-crate-offset.glb `
  -threeportPrefabReport .\work\threeport-unity-prefab-offset-final.json `
  -executeMethod ThreePortPrefabValidation.Run `
  -logFile .\work\threeport-unity-prefab-offset-final.log
```

The real Unity process exit code was `0`. The fixture sidecar declared the nonzero glTF/Three.js offset `[0.25, 0.1, -0.2]`; the inspected Unity Prefab contains `[-0.25, 0.1, -0.2]` after the required X conversion. The log contains `THREEPORT_PREFAB_VALIDATION_PASS`, and the inspected artifact was `Assets/prefab-crate-offset.prefab`:

```json
{
  "status": "pass",
  "unityVersion": "6000.0.40f1",
  "packageVersion": "0.1.0",
  "transforms": 4,
  "sockets": 1,
  "boxColliders": 1,
  "sphereColliders": 0,
  "capsuleColliders": 0,
  "trigger": false,
  "boxCenter": [-0.25, 0.1, -0.2],
  "boxSize": [1, 1, 1],
  "names": ["crate-body", "crate-body-mesh", "prefab-crate-offset", "socket-top"]
}
```

The float parser was then regression-tested with `CultureInfo.CurrentCulture` and `CurrentUICulture` forced to `de-DE`. Unity again exited `0`, preserved the JSON decimal values, and produced collider center `[-0.25, 0.1, -0.2]`. Evidence: `work/threeport-unity-prefab-review-final.log` and `work/threeport-unity-prefab-review-final.json`.

The negative paths were also run: `report.status: "error"`, a sidecar/report target mismatch, an outside-`Application.dataPath` path, and an unresolved declared socket each made Unity exit `1` without creating a Prefab. A second successful run created `Assets/prefab-crate-offset 1.prefab`, proving existing Prefabs are not overwritten.

## glTFast version finding

On Unity `6000.0.40f1`, the following package attempts were recorded before choosing the passing version:

| glTFast | Package compile | Finding |
|---|---|---|
| 6.19.0 | FAIL | `ReadOnlySpan<byte>` could not be passed to the available `Texture2D.LoadImage` overload |
| 6.18.0 | FAIL | same API mismatch |
| 6.16.0 | FAIL | same API mismatch in `GltfImport.cs` |
| 6.12.1 | PASS | package compile and reference GLB import both succeeded |

This is an Editor patch/package compatibility result, not a defect in the generated GLB. Newer Unity patches may support newer glTFast releases. CI should pin the exact pair it validates.

## Reproduction

Build and core test:

```powershell
npm install
npm test
```

Blender-gated export:

```powershell
node .\dist\cli.js export .\examples\img2threejs-prop.ts `
  --factory createDemoCrate `
  --target blender `
  --out-dir .\threeport-out `
  --blender-executable "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
```

The assertion helper used to inspect the generated Prefab lives only in the disposable validation project; the shipped package exposes `Threeport.Editor.ThreeportPrefabBuilder.BuildFromCommandLine` for headless creation. A separate per-asset Unity verification/report command remains a demand-gated follow-up.

## External GLB Unity import smoke test

On 2026-08-24, a user-supplied GLB was checked through the same target-side path. The file is AI-generated and was exported through Blender. This 12,350,880-byte file was not produced by threeport, so the result validates the Unity/glTFast import route rather than threeport's factory export path.

Khronos validation completed with 0 errors and 1 warning: the material used a normal map but the source primitive did not include tangents. Unity glTFast generated a complete tangent array during import.

```json
{
  "status": "pass",
  "unityProcessExitCode": 0,
  "unityVersion": "6000.0.40f1",
  "gltfastVersion": "6.12.1",
  "transforms": 1,
  "meshes": 1,
  "skinnedMeshes": 0,
  "materials": 1,
  "textures": 4,
  "vertices": 19377,
  "triangles": 30439,
  "meshesWithNormals": 1,
  "meshesWithTangents": 1,
  "animationClips": 0,
  "boundsMeters": [1.8995, 0.7610, 0.9201]
}
```

The CLI result proves structural Editor import. It does not prove visual equivalence under a particular render pipeline. Since X is the longest axis in both the source GLB and Unity bounds, an upright-use assumption should be checked visually rather than silently corrected by the pipeline.

### `threeport check` on the same sample

On 2026-12-24, `threeport check` was run on a GLB with the same byte, vertex, and triangle counts. The August file hash was not recorded, so a byte-identical match is not proven. The earlier format and import checks reported no usability problem. `check` with no rules file reported two:

| Code | Measured |
|---|---|
| `SIZE_LOOKS_NORMALIZED` | longest side 1.9 m, origin at the exact center |
| `PIVOT_AT_CENTER` | 0.382 m below the floor when placed at Y = 0 |

`check` did not detect that the 2048 × 2048 emissive texture is fully black, or judge whether the shape matches the requested subject. Both need a pixel or visual check.

### Real AI-generated samples

Goal: 10 samples. Decision rule: stop the new direction if `check` finds useful problems in fewer than 5 samples. The files are user-supplied and are not in this repository. No rules file was used.

| Sample | SHA-256 (first 12) | Generator field in the file | Triangles | Size (m) | Problems that `check` found | Problems that `check` missed |
|---|---|---|---:|---|---|---|
| 1 (the file above) | `4f7622d30d10` | Blender exporter | 30,439 | 1.9 × 0.761 × 0.92 | normalized size, centered origin | black 2048 px emissive texture |
| 2 | `0d8c747383a3` | Blender exporter | 31,223 | 1.4 × 1.9 × 0.941 | normalized size, centered origin | almost black 2048 px emissive texture (maximum 13 of 255) |
| 3 | `ce852f7a3b98` | tripo3d.ai | 1,984,084 | 0.215 × 0.2 × 0.221 | triangle count, 4096 px textures, centered origin | none known |

Result at 2026-12-24: useful problems in 3 of 3 samples.

### `threeport fix` on the same samples

No rules file was used. The Khronos validator reported 0 errors for each output. The comparison images were inspected and showed no visible damage at that distance.

| Sample | Corrections | Triangles | File size |
|---|---|---:|---:|
| 1 | black emissive texture removed, origin moved | 30,439 → 30,439 | 12.4 → 12.3 MB |
| 2 | almost black emissive texture removed, origin moved | 31,223 → 31,223 | 12.8 → 12.8 MB |
| 3 | triangles reduced (estimated shape error 0.38%), 4096 px textures resized to 2048 px, origin moved | 1,984,084 → 50,000 | 59.4 → 3.0 MB |

Unity: on 2026-12-24, the user imported the corrected sample 3 and reported a normal result. The question was whether the model stands on the floor. The Unity version, glTFast version, and render pipeline were not recorded. No import of the corrected samples 1 and 2 was reported.

Blender: the corrected files were not imported.

### `threeport fix --collider auto` on the same samples

The collider row of each comparison image was inspected. Each collider contains the model.

| Sample | Collider | Size (m) | Part that the model fills |
|---|---|---|---|
| 1 | box | 1.9 × 0.761 × 0.92 | not estimated, because the mesh has openings |
| 2 | box | 1.4 × 1.9 × 0.941 | 27%, `COLLIDER_LOOSE` warning |
| 3 | box | 0.214 × 0.2 × 0.221 | 37% |

The first version selected a sphere for sample 3, because its volume is smaller. The sphere extended 0.015 m below the model, so `auto` now rejects a shape that does this.

An automated test uses the path rules and the checked values of `ThreeportPrefabBuilder.cs`. The Prefab was not built in Unity from these files.

## Not verified

- visual pixel comparison between Three.js, Blender, and Unity;
- URP/HDRP/Built-in render-pipeline equivalence;
- mobile or console rendering;
- files above 25 MB;
- arbitrary third-party generated factories;
- skinning, animation, ShaderMaterial, displacement baking, or LOD;
- a Unity Prefab from a collider that `fix` made;
- mass inference, axis correction, or render-pipeline material equivalence;
- character, animation, mesh-collider, or gameplay behavior generation.
