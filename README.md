# threeport

[한국어](README.ko.md) | English

**Check and fix AI-generated GLB models before you put them into Unity.**

![A brain model from Tripo before and after threeport fix](docs/images/fix-before-after.jpg)

*One Tripo model, corrected with the default rules: 1,984,084 → 50,000 triangles, 59.4 → 3.0 MB.*

AI tools make a model quickly. The file is often not ready for a game: it has too many triangles, no real size, an origin in the middle of the model, or textures that do nothing. A format validator does not report these problems, because the file is valid.

- `check` measures a GLB and compares it with the rules of your project.
- `fix` writes a corrected copy, a report, and a before/after image. It can also add a collider. The input file does not change.
- `export` makes a GLB from a Three.js model factory, and keeps sockets and colliders for a Unity Prefab.

threeport works with a GLB from any tool. It runs locally. It needs no account, API key, or upload.

> Status: early. The first test used three AI-generated models, and `check` found useful problems in all three. One corrected model was imported into Unity. threeport supports static props only. See the [validation evidence](docs/VALIDATION.md).

## Quick start

Build threeport from source:

```bash
git clone https://github.com/reuhomi/threeport.git
```

```bash
cd threeport && npm install && npm run build && npm link
```

Check a model, then fix it:

```bash
threeport check model.glb
```

```bash
threeport fix model.glb --out-dir fixed
```

Look at `fixed/model.compare.png`. Then copy `fixed/model.glb` into the `Assets/` folder of a Unity project that has the glTFast package.

threeport does not guess the real size of a model. To set the size and your own limits, use a [rules file](#check-an-existing-glb).

## Requirements

- Node.js 22 or newer
- npm
- a local Chromium-family browser:
  - Playwright Chromium, or
  - installed Microsoft Edge, Chrome, or Chromium
- optional: Blender for a real background import check
- optional: Unity 6 plus the official glTFast package to consume the GLB

No server, account, API key, or uploaded source code is required.

Check the local runtime before the first export:

```powershell
node dist/cli.js doctor
```

## Install from source

```powershell
git clone https://github.com/reuhomi/threeport.git
cd threeport
npm install
npm run build
```

Run the bundled example:

```powershell
npm run example
```

The same command works on macOS/Linux, or anywhere, when written on one line:

```bash
node dist/cli.js export ./examples/img2threejs-prop.ts --factory createDemoCrate --target unity --out-dir ./threeport-out
```

If no compatible browser is found automatically, you have two options. Install Playwright Chromium:

```powershell
npx playwright-core install chromium
```

Or pass the browser executable explicitly:

```powershell
node dist/cli.js export .\examples\img2threejs-prop.ts `
  --factory createDemoCrate `
  --browser-executable "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
```

To use a global `threeport` command during development, run `npm link` after building; it replaces `node dist/cli.js`.

## Check an existing GLB

`check` judges a GLB from any tool, for example Meshy, Tripo, Blender, or Three.js. It does not change the file. It does not write files. It does not need a browser.

```powershell
threeport check .\prop.glb
threeport check .\prop.glb --rules .\examples\prop-rules.json --json
```

Write only the values that your project decided in the rules file. All rules are optional.

```json
{
  "size": { "axis": "y", "meters": 0.6, "tolerance": 0.05 },
  "pivot": "bottom",
  "maxTriangles": 20000,
  "maxMaterials": 2,
  "maxTextureSize": 1024,
  "requireCollider": true
}
```

| Rule | Meaning | If you do not declare it |
|---|---|---|
| `size` | real size in meters on one axis; the default tolerance is 5% | warning if the size looks normalized or is outside 0.01–50 m |
| `pivot` | `bottom` (bottom center), `center`, or `any` (no check) | warning if the origin is at the exact center or outside the model |
| `maxTriangles` | triangle limit | warning above 50,000 |
| `maxMaterials` | material limit | warning above 8 |
| `maxTextureSize` | limit for the longest texture side in pixels | warning above 2048 |
| `requireCollider` | the asset must have a collider | the count is shown only |

- A broken declared rule is an error. The exit code is 5.
- A value above a built-in default is a warning. The defaults come from threeport. They are not your project budget.
- threeport does not guess the real size. If you declare `size`, threeport calculates the necessary scale factor.
- An unknown rule name stops the command with exit code 2.
- If `<name>.asset.json` is next to the GLB, `check` applies the collider contract of the Unity package.
- `check` does not support Draco or meshopt compression. Check the uncompressed file.
- `check` does not judge the shape of the model or the content of the textures. Look at the model.

`export` applies the same default checks to the GLB that it writes.

## Fix a GLB

`fix` writes a new GLB that corrects the problems that `check` finds. It does not change the input file. It uses the same rules file as `check`. It needs a browser.

```powershell
threeport fix .\prop.glb --rules .\examples\prop-rules.json --out-dir .\fixed
```

```text
prop.glb           corrected model
prop.report.json   applied corrections, measurements before and after, remaining problems
prop.compare.png   the model before and after, from four sides
prop.asset.json    collider data for the Unity package, only if fix adds a collider
```

| Correction | Condition |
|---|---|
| move the origin | `check` reports a pivot problem; the origin moves to the center if `pivot` is `center`, or to the bottom center |
| scale the model | only if you declare `size` |
| reduce triangles | the count is above `maxTriangles`, or above the default of 50,000 |
| resize textures | a side is above `maxTextureSize`, or above the default of 2048 pixels |
| remove an emissive texture | the texture is too dark to see |
| add a collider | only if you use `--collider` or declare `requireCollider` |

- `fix` stops the triangle reduction if the shape would change by more than 5%. It then reports the remaining problem.
- The result shows the problems that `fix` did not solve. If a declared rule is still broken, `fix` writes the files and the exit code is 5.
- If there is nothing to correct, `fix` does not write files.
- `fix` blocks a GLB that has a skin, an animation, a glTF extension that it cannot keep, or an `.asset.json` file next to it.
- `fix` does not merge materials.
- Three.js renders the comparison image. The image does not prove the result in Unity.

### Add a collider

`--collider` adds one collider that contains the full model. The comparison image shows it in a third row.

```powershell
threeport fix .\prop.glb --collider auto --out-dir .\fixed
```

| Value | Result |
|---|---|
| `auto` | the box, sphere, or capsule with the smallest volume, but not one that extends below the model |
| `box`, `sphere`, `capsule` | the type that you select |

- `COLLIDER_LOOSE`: the model fills less than 35% of the collider. Other objects can hit empty space. A bust or a chair often has this problem.
- `COLLIDER_BELOW_MODEL`: the collider extends below the model, so the model cannot stand on a floor.
- threeport does not make several colliders, mesh colliders, or a Rigidbody.
- A GLB file does not contain the collider. To get it in Unity, copy the GLB, `.asset.json`, and `.report.json` together, and [build the Prefab](#unity-workflow).

## Export from Three.js code

`export` is one input path. Use it if your model is Three.js code, for example code from [img2threejs](https://github.com/img2threejs/img2threejs) or a coding agent. Three.js already has a [`GLTFExporter`](https://threejs.org/docs/pages/GLTFExporter.html); `export` adds a compatibility audit, gameplay metadata, and validation.

### What a plain export can lose

A browser render is not a game asset. A generated `THREE.Group` can contain data that core glTF does not express, and a successful export can still hide loss:

- `ShaderMaterial` has no faithful general PBR conversion.
- displacement maps are not automatically baked into geometry.
- importer support for some material extensions varies.
- `root.userData.sculptRuntime` often contains circular `Object3D` references, so generic JSON export can drop it.
- a valid GLB says nothing about collider or socket semantics.

threeport treats these as handoff problems, not file-extension problems.

### Export output

For an input named `crate.ts`, a successful export writes exactly three files:

```text
crate.glb          portable visual asset
crate.asset.json   gameplay/runtime meaning that GLB cannot carry reliably
crate.report.json  preservation, compatibility, and validation evidence
```

The optional Unity package consumes this complete trio and adds a unique editable `<name>.prefab` with verified socket markers and explicit primitive colliders.

Existing files are not overwritten by default. `--overwrite` safely replaces the complete three-file set after validation. Unsupported or invalid input leaves no final output.

## Input contract

The input is a local TypeScript or JavaScript module exporting a zero-argument factory:

```ts
import * as THREE from "three";

export function createModel(): THREE.Object3D {
  const material = new THREE.MeshPhysicalMaterial({
    color: 0x6f8ea8,
    roughness: 0.7,
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  mesh.name = "body";

  const root = new THREE.Group();
  root.name = "crate";
  root.add(mesh);
  return root;
}
```

The factory may return a `Promise<THREE.Object3D>`. It runs in a local browser context so `CanvasTexture` and ordinary DOM canvas operations work.

The module must be self-contained and deterministic:

- use only trusted local source;
- do not require Node-only modules such as `fs`;
- do not depend on remote images or network requests;
- finish creating textures before returning the root object.

### img2threejs runtime metadata

If the root contains this established runtime shape, threeport extracts it before sanitizing `userData`:

```ts
root.userData.sculptRuntime = {
  nodes: Record<string, THREE.Object3D>,
  meshes: Record<string, THREE.Mesh>,
  sockets: Record<string, THREE.Object3D>,
  colliders: Record<string, unknown>,
  destructionGroups: Record<string, THREE.Object3D[]>,
};
```

Pass the actual generated factory name:

```powershell
threeport export .\generated\MagicWandModel.ts `
  --factory createMagicWandModel `
  --target unity `
  --out-dir .\game-assets
```

threeport does not require `sculptRuntime`; ordinary Three.js factories still export, with an empty runtime section in the sidecar.

## Command reference

```text
threeport export <module.ts> [options]
threeport check <model.glb> [--rules <rules.json>] [--json]
threeport fix <model.glb> [--rules <rules.json>] [--collider <type>] [--out-dir <path>] [--name <name>] [--overwrite] [--json]
threeport doctor [options]

--factory <name>                   exported factory name; default createModel
--target <unity|blender|portable>  compatibility profile; default unity
--out-dir <path>                   output directory; default threeport-out
--name <name>                      output base name; default input file name
--collider <auto|box|sphere|capsule>  fix only: add one collider
--meters-per-unit <number>         physical calibration; default 1
--browser-executable <path>        explicit Chrome/Edge/Chromium executable
--blender-executable <path>        also perform a real Blender import check
--overwrite                        safely replace the complete output set
--json                             print one JSON result to stdout, including failures
--help                             show help
--version                          show the CLI version
```

`--target` selects compatibility warnings. It does not silently rewrite a material for that engine.

Use `--overwrite` for the normal edit → export → inspect → edit loop. Without it, any existing output still stops the command. Use `--json` in CI or with coding agents; success and failure both produce one JSON object, and failure uses categorized exit codes.

## Physical scale

glTF uses meters. threeport assumes one Three.js unit is one meter unless told otherwise.

For a model authored in centimeters:

```powershell
threeport export .\prop.ts --meters-per-unit 0.01
```

The scale is applied to the exported root. The sidecar records `metersPerSourceUnit`; raw collider definitions remain traceable to their source units rather than being silently reinterpreted.

## Output details

### `*.glb`

- glTF 2.0 binary
- right-handed, Y-up, meters
- mesh/group hierarchy and object names
- standard PBR material data supported by Three.js `GLTFExporter`
- textures embedded in the binary
- a deterministic `threeportId` in node extras for sidecar correlation

### `*.asset.json`

Example shape:

```json
{
  "schemaVersion": "0.1",
  "target": "unity",
  "coordinates": {
    "handedness": "right",
    "upAxis": "Y",
    "unit": "meter",
    "metersPerSourceUnit": 1
  },
  "runtime": {
    "detected": true,
    "nodes": {
      "body": { "id": "tp-0001", "name": "crate-body", "path": "crate-body#0" }
    },
    "meshes": {
      "body": { "id": "tp-0002", "name": "crate-body-mesh", "path": "crate-body#0/crate-body-mesh#0" }
    },
    "sockets": {},
    "colliders": {},
    "destructionGroups": {}
  }
}
```

Runtime paths are relative to the exported root, because importers may rename that root to the file name. Socket transforms are world transforms in exported meter space. Collider payloads remain JSON data plus the sidecar's source-unit calibration. threeport v0.1 does not guess how a project wants to create physics components.

### `*.report.json`

The report contains:

- `status`: `pass` or `warning`;
- source module and factory;
- absolute output paths;
- GLB byte length and SHA-256;
- object, mesh, vertex, triangle, material, texture, and source-unit bounds;
- compatibility issue codes plus one-line fixes where possible;
- all Khronos validator counts and messages;
- a Blender structural report if `--blender-executable` was used.

`status: pass` means the implemented audit and Khronos validation passed. Check `validation.blender.status` separately; passing standard validation does not mean every target application actually ran the import.

Human output repeats the mesh/triangle/texture count, physical size, Blender status, up to three warnings with fixes, and the next Unity or Blender action. Machine output is available with `--json`.

## Blender workflow

Blender has built-in glTF 2.0 import. To make Blender import part of the export gate:

```powershell
threeport export .\prop.ts `
  --factory createModel `
  --target blender `
  --blender-executable "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
```

threeport writes the candidate GLB to a temporary directory, starts Blender in background mode, imports it, verifies that at least one mesh exists, and records Blender version plus structural counts. A failed Blender check prevents final output.

Without `--blender-executable`, `--target blender` only enables the Blender compatibility profile and the report says `not-run` for the actual importer.

## Unity workflow

Unity's most common built-in DCC interchange format is FBX, but converting a Three.js GLB to FBX adds another lossy step. Unity 6 can import GLB directly through the official [`com.unity.cloud.gltfast`](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@6.19/manual/index.html) package.

1. Open **Window → Package Manager**.
2. Install **Unity glTFast** (`com.unity.cloud.gltfast`).
3. Lock a package version compatible with the exact Unity Editor patch used by the project.
4. Copy the generated `.glb` into `Assets/`; glTFast imports it as a GameObject asset.
5. Keep the matching `.asset.json` and `.report.json` beside the GLB.
6. Install the local `unity/` package from this repository through **Window → Package Manager → + → Add package from disk**, selecting `unity/package.json`.
7. Select the `.glb`, then choose **Assets → threeport → Build Unity Prefab from GLB**.

After this repository is published, the same package can be installed with Unity Package Manager's **Add package from git URL** using `https://github.com/reuhomi/threeport.git?path=/unity`. Separately, install and pin a glTFast version compatible with the exact Unity Editor patch; threeport does not replace the GLB importer or force it to a different version.

The repository reference asset was actually imported with Unity `6000.0.40f1` and glTFast `6.12.1`: 4 transforms, 1 mesh, 1 material with texture, and 12 triangles. Newer glTFast releases may require a newer Unity patch despite the broad package compatibility label. See [validation evidence](docs/VALIDATION.md) before copying the exact version.

The package cross-checks the sidecar schema, report status/target, glTF error count, and (when present) the report GLB SHA-256 before building. It resolves stable node paths first, falling back to a node name only when that name is unique, then verifies sockets and restores explicit `box`, `sphere`, or `capsule` colliders. A declared socket or supported collider that cannot be resolved stops the build; unsupported collider shapes are warned and skipped. The output is a new unique `.prefab`; an existing Prefab is never overwritten.

Collider dimensions are applied in the imported node's local space. The GLB hierarchy already contains the `metersPerSourceUnit` scale, so the package does not multiply collider values a second time. Collider center offsets are stored in glTF/Three.js right-handed local space and are converted to Unity by negating X; sizes, radii, and heights are unchanged. threeport does not infer Rigidbody mass, mesh colliders, axis corrections, render-pipeline material fixes, or gameplay behavior. After creation, review Transform scale, collider center/size/radius/height, Rigidbody mass, axes, and materials in the Unity Inspector.

For headless validation, use Unity's Editor CLI with `-threeportGlb Assets/Handoff/model.glb` and `-executeMethod Threeport.Editor.ThreeportPrefabBuilder.BuildFromCommandLine`. See the [Unity package README](unity/README.md) and [Prefab plan](docs/UNITY_PREFAB_PLAN.ko.md).

## Audit behavior

| Feature | v0.1 result | Why |
|---|---|---|
| Mesh / Group hierarchy | export | core glTF path |
| MeshStandardMaterial | export | core glTF PBR |
| MeshPhysicalMaterial | export with profile checks | extension support varies |
| CanvasTexture | export | browser execution provides canvas APIs |
| socket / collider / destruction metadata | sidecar | gameplay semantics are not standard glTF |
| ShaderMaterial / RawShaderMaterial | block | no faithful general conversion |
| SkinnedMesh | block | static-prop scope |
| BatchedMesh / Sprite | block | would be dropped or misrepresented |
| InstancedMesh / morph targets | warn | standard export exists but target path is not in the v0.1 fixtures |
| Lambert / Phong / Toon materials | warn | exporter approximates metallic-roughness PBR |
| cameras / lights / lines / points | warn | outside reusable hard-surface prop scope |
| animation clips | block | static-prop scope |
| displacementMap | warn | geometry baking is not implemented |
| bumpMap | warn | importer extension support varies |
| Unity anisotropy / clearcoat / iridescence / sheen / transmission | warn | render-pipeline and material-path dependent |
| missing or invalid Unity collider values | block | the Prefab cannot be built |
| collider type that the Unity package does not support | warn | the Unity package skips it |
| circular or non-JSON userData | extract known runtime, then prune and warn | prevents invalid extras |

The policy is deliberately fail-closed for unsupported structure and warn-open for target-dependent appearance. threeport never reports success while silently dropping a feature it could not preserve.

## Security model

The input module is executable code. threeport bundles it for a browser and invokes the requested export.

- Run only source you trust.
- The browser context blocks HTTP, HTTPS, WS, and WSS requests.
- Node built-ins are unavailable inside the browser bundle.
- This is not a secure multi-tenant sandbox.
- Do not expose the CLI directly as a public code-execution API.

A hosted service would require a different serialized input contract and strong process isolation; it is intentionally outside v0.1.

## Development and validation

```powershell
npm install
npm test
```

The integration tests:

1. bundle the CanvasTexture example;
2. export GLB, sidecar, and report;
3. check the GLB magic header;
4. check extracted node, mesh, socket, collider, and destruction metadata plus meter scaling;
5. require zero Khronos validator errors;
6. confirm safe overwrite and default overwrite refusal;
7. confirm structured usage/blocker errors and factory candidate hints;
8. confirm warning fixes and the doctor command;
9. confirm `check` measurements, rule results, and exit codes;
10. confirm `fix` corrections, an unchanged input file, and the report of remaining problems;
11. confirm that each collider contains the model and that the output files match the Unity package contract.

CI installs Playwright Chromium and runs the same test on Node 22.

Validation is reported in layers. A TypeScript build is not a browser export; a valid GLB is not a Blender import; a Blender import is not a Unity import. Exact local evidence is recorded in [docs/VALIDATION.md](docs/VALIDATION.md).

## Architecture

The implementation is intentionally small:

- `src/cli.ts` — arguments, browser orchestration, validation, optional Blender process, safe final writes
- `src/check.ts` — GLB measurement, project rules, Unity collider contract
- `src/fix.ts` — triangle, texture, origin, and scale corrections
- `src/collider.ts` — box, sphere, and capsule fit, and the sidecar for the Unity package
- `src/page.ts` — texture processing and the comparison image, in Chromium
- `src/browser.ts` — Three.js audit, runtime extraction, `userData` sanitization, official GLB export
- `unity/` — local Unity Editor package that validates the trio and restores sockets/primitive colliders into a unique Prefab
- `scripts/blender_validate.py` — actual Blender import and structural report
- `examples/img2threejs-prop.ts` — reproducible CanvasTexture + runtime metadata example
- `tests/` — end-to-end CLI contracts and focused tests for `check`, `fix`, and colliders

Read the Korean [product and technical plan](docs/PLAN.ko.md) for requirements, demand assumptions, trade-offs, release gates, and kill criteria.

## What this is not

- a 3D generator;
- an arbitrary format conversion buffet;
- a CDN or asset server;
- automatic retopology, rigging, LOD, UV, or shader baking;
- a Claude or Codex-only skill;
- a replacement for visual review in the target engine.

The CLI is the product core. A coding-agent skill can call the same command and interpret the same JSON report without creating a second implementation.

The Unity package is a consumer, not a replacement GLB importer: glTFast imports the visual hierarchy, while threeport reads the sidecars to restore only explicit gameplay meaning.

## Roadmap

The next work is demand-gated:

1. a test with 10 real AI-generated models (3 are complete);
2. per-asset Unity CLI verification;
3. batch/CI report diffs after teams show repeated use;
4. material baking, skinning, and animation only after static props prove the wedge.

No hosted dashboard, account system, or plugin framework is planned until users repeatedly ask to share report history.

## License

Apache-2.0. See [LICENSE](LICENSE).
