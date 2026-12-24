# threeport

[English](README.md) | 한국어

**AI가 만든 GLB 모델을 Unity에 넣기 전에 검사하고 고쳐 주는 도구입니다.**

![Tripo로 만든 뇌 모델의 threeport fix 적용 전후](docs/images/fix-before-after.jpg)

*Tripo로 만든 모델 하나를 기본 규칙으로 수정한 결과입니다. 삼각형은 1,984,084개에서 50,000개로, 파일은 59.4MB에서 3.0MB로 줄었습니다.*

AI 도구는 모델을 빠르게 만들지만, 그 파일을 게임에 바로 쓰기는 어렵습니다. 삼각형이 너무 많거나, 실제 크기가 정해져 있지 않거나, 원점이 모델 한가운데에 있거나, 아무 역할도 하지 않는 텍스처가 들어 있습니다. 파일 형식은 올바르기 때문에 형식 검사기는 이런 문제를 알려 주지 않습니다.

- `check`는 GLB를 측정하고 프로젝트 규칙과 비교합니다.
- `fix`는 수정한 새 파일, 보고서, 전후 비교 이미지를 만듭니다. 충돌체도 추가할 수 있습니다. 원본은 바꾸지 않습니다.
- `export`는 Three.js 모델 팩토리로 GLB를 만들고, Unity Prefab에 쓸 socket과 collider를 보존합니다.

어떤 도구로 만든 GLB든 사용할 수 있습니다. 모든 작업은 로컬에서 실행되며 계정, API key, 업로드가 필요하지 않습니다.

> 현재는 초기 단계입니다. AI가 만든 모델 3개로 시험했고, `check`가 3개 모두에서 쓸모 있는 문제를 찾았습니다. 수정한 모델 1개는 Unity 임포트까지 확인했습니다. 정적 소품만 지원합니다. 자세한 내용은 [검증 기록](docs/VALIDATION.md)에 있습니다.

## 빠른 시작

소스에서 빌드해 사용합니다.

```bash
git clone https://github.com/reuhomi/threeport.git
```

```bash
cd threeport && npm install && npm run build && npm link
```

모델을 검사한 다음 수정합니다.

```bash
threeport check model.glb
```

```bash
threeport fix model.glb --out-dir fixed
```

`fixed/model.compare.png`에서 겉모습을 확인하세요. 그다음 glTFast 패키지가 설치된 Unity 프로젝트의 `Assets/` 폴더에 `fixed/model.glb`를 넣습니다.

threeport는 모델의 실제 크기를 추측하지 않습니다. 크기와 상한을 직접 정하려면 [규칙 파일](#glb-검수)을 사용하세요.

## 요구 사항

- Node.js 22 이상
- npm
- 로컬 Chromium 계열 브라우저
  - Playwright Chromium, 또는
  - Microsoft Edge, Google Chrome, Chromium
- 선택: 실제 임포트 검사용 Blender
- 선택: GLB 소비용 Unity 6 + 공식 glTFast 패키지

서버, 계정, API key, 소스 업로드는 필요하지 않습니다.

## 설치

```powershell
git clone https://github.com/reuhomi/threeport.git
cd threeport
npm install
npm run build
```

첫 export 전에 환경을 확인합니다.

```powershell
node .\dist\cli.js doctor
```

정상 예시:

```text
Node:    pass (v22.17.0)
Browser: pass (chromium ...)
Blender: not-found (optional; pass --blender-executable to check it)
```

Blender도 확인하려면 경로를 넘깁니다.

```powershell
node .\dist\cli.js doctor `
  --blender-executable "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
```

브라우저를 찾지 못하면 Playwright Chromium을 설치합니다.

```powershell
npx playwright-core install chromium
```

또는 설치된 Edge/Chrome 경로를 export에 직접 넘길 수 있습니다.

## export 예제 실행

번들 예제:

```powershell
npm run example
```

직접 실행:

```powershell
node .\dist\cli.js export .\examples\img2threejs-prop.ts `
  --factory createDemoCrate `
  --target unity `
  --out-dir .\threeport-out
```

macOS/Linux 또는 한 줄 명령:

```bash
node dist/cli.js export ./examples/img2threejs-prop.ts --factory createDemoCrate --target unity --out-dir ./threeport-out
```

빌드 후 `npm link`를 실행하면 `node dist/cli.js` 대신 `threeport` 명령을 쓸 수 있습니다.

## GLB 검수

`check`는 이미 만들어진 GLB를 검사합니다. Meshy, Tripo, Blender, Three.js 등 어느 도구로 만든 파일이든 입력할 수 있습니다. 파일을 수정하거나 새로 쓰지 않으며, 브라우저도 필요하지 않습니다.

```powershell
threeport check .\prop.glb
threeport check .\prop.glb --rules .\examples\prop-rules.json --json
```

규칙 파일에는 프로젝트가 정한 값만 적습니다. 모든 항목은 선택 사항입니다.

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

| 항목 | 의미 | 선언하지 않으면 |
|---|---|---|
| `size` | 한 축의 실제 크기(m)와 허용 오차. 허용 오차 기본값은 5% | 정규화된 크기로 보이거나 0.01m~50m를 벗어나면 경고 |
| `pivot` | `bottom`(바닥 중앙), `center`(정중앙), `any`(검사 안 함) | 원점이 정중앙에 있거나 모델 밖에 있으면 경고 |
| `maxTriangles` | 삼각형 수 상한 | 50,000개를 넘으면 경고 |
| `maxMaterials` | 재질 수 상한 | 8개를 넘으면 경고 |
| `maxTextureSize` | 텍스처의 긴 변 상한(px) | 2048px을 넘으면 경고 |
| `requireCollider` | collider 필수 여부 | 개수만 표시 |

- **선언한 규칙을 어기면 오류입니다.** 종료 코드는 5입니다.
- **기본값을 넘으면 경고입니다.** 기본값은 threeport가 정한 값이며 프로젝트의 예산이 아닙니다.
- threeport는 실제 크기를 추측하지 않습니다. `size`를 선언하면 필요한 배율을 계산해 줍니다.
- 규칙 이름에 오타가 있으면 무시하지 않고 종료 코드 2로 중단합니다.
- GLB 옆에 `<name>.asset.json`이 있으면 collider 값도 Unity 패키지와 같은 기준으로 검사합니다.
- Draco 또는 meshopt로 압축된 GLB는 지원하지 않습니다. 압축하기 전 파일을 검사하세요.
- 모델이 의도한 모양인지, 텍스처 내용이 올바른지는 검사하지 않습니다. 눈으로 확인하세요.

`export`도 완성된 GLB에 같은 기본 검사를 적용합니다.

## GLB 자동 수정

`fix`는 `check`가 찾은 문제를 고친 새 GLB를 만듭니다. 원본 파일은 바꾸지 않습니다. `check`와 같은 규칙 파일을 사용하며, 브라우저가 필요합니다.

```powershell
threeport fix .\prop.glb --rules .\examples\prop-rules.json --out-dir .\fixed
```

```text
prop.glb           수정한 모델
prop.report.json   적용한 수정, 수정 전후 측정값, 남은 문제
prop.compare.png   네 방향에서 본 수정 전후 비교
prop.asset.json    Unity 패키지가 읽는 충돌체 정보. 충돌체를 추가한 경우에만 생성
```

| 수정 | 조건 |
|---|---|
| 원점 이동 | `check`가 원점 문제를 보고한 경우. `pivot`이 `center`이면 정중앙, 그 외에는 바닥 중앙 |
| 크기 조정 | `size`를 선언한 경우에만 |
| 삼각형 축소 | `maxTriangles` 또는 기본값 50,000개를 넘는 경우 |
| 텍스처 축소 | `maxTextureSize` 또는 기본값 2048px을 넘는 경우 |
| 발광 텍스처 제거 | 눈에 보이지 않을 만큼 어두운 경우 |
| 충돌체 추가 | `--collider`를 사용하거나 `requireCollider`를 선언한 경우에만 |

- 원본의 5%를 넘게 모양이 바뀌어야 한다면 삼각형 축소를 중간에 멈추고, 남은 문제로 보고합니다.
- `fix`가 고치지 못한 문제는 결과에 남습니다. 선언한 규칙을 여전히 어기면 파일을 만들고도 종료 코드 5를 반환합니다.
- 고칠 문제가 없으면 파일을 만들지 않습니다.
- skin이나 animation이 있는 GLB, 보존할 수 없는 glTF 확장이 있는 GLB, `.asset.json`이 함께 있는 GLB는 차단합니다.
- 재질 병합은 하지 않습니다.
- 비교 이미지는 Three.js로 렌더링합니다. Unity 화면과 같다는 증거는 아닙니다.

### 충돌체 추가

`--collider`는 모델 전체를 감싸는 충돌체를 하나 추가합니다. 비교 이미지의 세 번째 줄에서 충돌체를 확인할 수 있습니다.

```powershell
threeport fix .\prop.glb --collider auto --out-dir .\fixed
```

| 값 | 결과 |
|---|---|
| `auto` | 상자, 구, 캡슐 중 부피가 가장 작은 모양. 단, 모델 바닥보다 아래로 내려가는 모양은 제외 |
| `box`, `sphere`, `capsule` | 직접 지정한 모양 |

- `COLLIDER_LOOSE`: 모델이 충돌체의 35%도 채우지 못합니다. 다른 물체가 빈 공간에 부딪힐 수 있습니다. 흉상이나 의자에서 자주 나타납니다.
- `COLLIDER_BELOW_MODEL`: 충돌체가 모델 바닥보다 아래로 내려가서 모델이 바닥에 제대로 서지 못합니다.
- 여러 개의 충돌체, mesh collider, Rigidbody는 만들지 않습니다.
- GLB 파일 자체에는 충돌체가 들어 있지 않습니다. Unity에서 쓰려면 GLB, `.asset.json`, `.report.json`을 함께 복사하고 [Prefab을 만드세요](#unity).

## Three.js 코드에서 내보내기

`export`는 여러 입력 방식 중 하나입니다. [img2threejs](https://github.com/img2threejs/img2threejs)나 코딩 에이전트가 만든 Three.js 코드가 있을 때 사용하세요. Three.js에는 이미 공식 [`GLTFExporter`](https://threejs.org/docs/pages/GLTFExporter.html)가 있으며, `export`는 여기에 호환성 검사, 게임 메타데이터, 결과 검증을 더합니다.

### 단순 내보내기에서 잃을 수 있는 것

브라우저에서 잘 보인다고 게임 에셋이 된 것은 아닙니다.

- `THREE.Group`과 TypeScript 팩토리는 Unity나 Blender가 직접 읽을 수 없습니다.
- `ShaderMaterial`은 일반적인 glTF PBR 재질로 정확히 바꿀 방법이 없습니다.
- displacementMap은 자동으로 실제 geometry에 구워지지 않습니다.
- 일부 PBR 확장은 Unity 렌더 파이프라인과 importer에 따라 다르게 보입니다.
- `root.userData.sculptRuntime`은 `Object3D` 순환 참조 때문에 일반 JSON export에서 사라질 수 있습니다.
- 유효한 GLB라도 socket과 collider의 게임 의미는 알 수 없습니다.

threeport는 이것을 단순한 파일 확장자 문제가 아니라, **손실을 설명하고 게임 의미를 넘겨주는 인수인계 문제**로 다룹니다.

### export 결과물

`crate.ts`를 성공적으로 내보내면 세 파일이 생깁니다.

```text
crate.glb          Unity/Blender가 읽는 시각 에셋
crate.asset.json   socket/collider 등 GLB가 안정적으로 담지 못하는 게임 의미
crate.report.json  호환성 경고와 검증 증거
```

선택적인 Unity 패키지는 이 세 파일을 함께 읽어, 검증된 socket marker와 명시적 primitive collider가 포함된 고유하고 편집 가능한 `<name>.prefab`을 추가로 만듭니다.

기본적으로 기존 파일을 덮어쓰지 않습니다. 정상적인 수정 → 재출력 작업이라면 `--overwrite`를 명시하세요. 새 결과를 모두 검증한 뒤 기존 세 파일을 임시 백업하고 세트 단위로 교체하며, 교체 도중 실패하면 기존 세트를 그대로 복구합니다.

## 입력 계약

입력은 인자 없이 `THREE.Object3D`를 반환하는 로컬 TypeScript/JavaScript 모듈입니다.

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

`Promise<THREE.Object3D>`도 가능합니다. 브라우저에서 실행하므로 `CanvasTexture`와 일반 DOM canvas를 사용할 수 있습니다.

다음 조건을 지켜야 합니다.

- 신뢰하는 로컬 코드만 실행합니다.
- `fs`, `child_process` 같은 Node 전용 모듈을 사용하지 않습니다.
- 외부 이미지나 네트워크 요청에 의존하지 않습니다.
- factory가 반환되기 전에 texture 준비를 끝냅니다.

기본 factory 이름은 `createModel`입니다. 다른 이름이면 `--factory`로 명시합니다. 이름이 틀리면 threeport가 모듈에서 발견한 함수 export 목록을 보여 줍니다. 함수가 하나뿐이라고 해서 임의로 골라 쓰지는 않습니다. 명령을 항상 재현 가능하게 유지하기 위해서입니다.

### img2threejs 메타데이터

root에 다음 구조가 있으면 GLB용 `userData`를 정리하기 전에 별도 sidecar로 추출합니다.

```ts
root.userData.sculptRuntime = {
  nodes: Record<string, THREE.Object3D>,
  meshes: Record<string, THREE.Mesh>,
  sockets: Record<string, THREE.Object3D>,
  colliders: Record<string, unknown>,
  destructionGroups: Record<string, THREE.Object3D[]>,
};
```

생성된 실제 factory 이름을 넘깁니다.

```powershell
threeport export .\generated\MagicWandModel.ts `
  --factory createMagicWandModel `
  --target unity `
  --out-dir .\game-assets
```

`sculptRuntime`이 없어도 일반 Three.js factory는 정상적으로 GLB를 만들며 sidecar runtime 항목은 비어 있습니다.

## 명령어

```text
threeport export <module.ts> [options]
threeport check <model.glb> [--rules <rules.json>] [--json]
threeport fix <model.glb> [--rules <rules.json>] [--collider <type>] [--out-dir <path>] [--name <name>] [--overwrite] [--json]
threeport doctor [options]

--factory <name>                   factory export 이름, 기본 createModel
--target <unity|blender|portable>  호환성 프로필, 기본 unity
--out-dir <path>                   출력 폴더, 기본 threeport-out
--name <name>                      출력 파일 기본 이름, 기본 입력 파일명
--collider <auto|box|sphere|capsule>  fix 전용: 충돌체 하나 추가
--meters-per-unit <number>         물리 크기 보정값, 기본 1
--browser-executable <path>        Chrome/Edge/Chromium 실행 파일
--blender-executable <path>        Blender 실제 background import도 수행
--overwrite                        기존 세 파일을 안전하게 교체
--json                             성공·실패 결과 하나를 stdout JSON으로 출력
--help                             도움말
--version                          버전
```

`--target`은 대상별 경고를 선택합니다. 재질을 몰래 바꾸지 않습니다.

## 반복 출력

기본 보호:

```powershell
threeport export .\crate.ts
# OUTPUT_EXISTS로 중단
```

의도적인 재출력:

```powershell
threeport export .\crate.ts --overwrite
```

`--overwrite`도 바로 기존 파일을 지우지 않습니다. 번들, 브라우저 export, Khronos 검증, 선택적 Blender 검사를 먼저 통과한 다음 기존 세트를 백업하고 새 세트를 확정합니다.

## CI와 코딩 에이전트

`--json`에서는 stdout에 JSON 객체 하나만 출력합니다.

```powershell
threeport export .\crate.ts --factory createCrate --json
```

성공:

```json
{
  "schemaVersion": "0.1",
  "status": "pass",
  "target": "unity",
  "issues": [],
  "validation": {
    "gltf": { "errors": 0 },
    "blender": { "status": "not-run" }
  }
}
```

실패:

```json
{
  "schemaVersion": "0.1",
  "status": "error",
  "error": {
    "code": "EXPORT_BLOCKED",
    "exitCode": 5
  },
  "issues": [
    {
      "code": "SHADER_MATERIAL_UNSUPPORTED",
      "message": "ShaderMaterial cannot be represented faithfully...",
      "fix": "Use MeshStandardMaterial or MeshPhysicalMaterial."
    }
  ]
}
```

종료 코드:

| 코드 | 의미 |
|---:|---|
| 0 | 성공 또는 경고가 있는 성공 |
| 1 | 예상하지 못한 오류 또는 최종 파일 쓰기 실패 |
| 2 | 명령/인자 오류 |
| 3 | 입력 파일, 번들, factory 실행 오류 |
| 4 | 브라우저 실행 오류 |
| 5 | 호환성 audit 차단, `check` 규칙 위반, 또는 `fix` 차단·미해결 |
| 6 | Khronos validator 오류 |
| 7 | Blender 오류 |
| 8 | 기존 출력 존재 |

warning은 기존 warn-open 정책대로 종료 코드 0이며 report의 `status`가 `warning`이 됩니다.

## 물리 크기

glTF의 단위는 meter입니다. 기본값은 Three.js 1 unit = 1m입니다.

cm로 만든 모델:

```powershell
threeport export .\prop.ts --meters-per-unit 0.01
```

threeport는 성공 화면에 실제 출력 크기를 meter로 표시합니다.

```text
Size:    1 × 1 × 1 m (1 m per source unit)
```

자동으로 단위를 추측해 바꾸지는 않습니다. 결과가 의도한 실제 크기인지 사용자가 확인하고 `--meters-per-unit`으로 보정합니다.

## 성공 후 무엇을 해야 하나

사람용 출력에는 결과 통계, 실제 크기, Blender 실행 여부, 최대 3개의 경고와 수정법, 대상별 다음 행동이 표시됩니다.

Unity 대상 예시:

```text
threeport: pass — 1 mesh, 12 triangles, 1 texture
Size:    1 × 1 × 1 m (1 m per source unit)
Checks:  glTF pass; Blender not-run
Next:    Copy the GLB + asset JSON + report JSON into Unity Assets/, select the GLB, then run Assets → threeport → Build Unity Prefab from GLB.
```

### Unity

Unity의 대표적인 DCC 교환 흐름에는 FBX가 많이 쓰이지만 Three.js GLB를 다시 FBX로 바꾸면 또 다른 손실 단계가 생깁니다. Unity 6에서는 공식 [`com.unity.cloud.gltfast`](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@6.19/manual/index.html)로 GLB를 직접 가져옵니다.

1. **Window → Package Manager**를 엽니다.
2. **Unity glTFast**를 설치합니다.
3. 프로젝트의 정확한 Unity patch와 호환되는 패키지 버전을 고정합니다.
4. `.glb`를 `Assets/` 아래에 넣습니다.
5. 같은 폴더에 대응하는 `.asset.json`과 `.report.json`을 둡니다.
6. 이 저장소의 `unity/` 폴더를 **Window → Package Manager → + → Add package from disk**로 추가하고 `unity/package.json`을 선택합니다.
7. `.glb`를 선택한 뒤 **Assets → threeport → Build Unity Prefab from GLB**를 실행합니다.

저장소가 공개된 뒤에는 Unity Package Manager의 **Add package from git URL**에 `https://github.com/reuhomi/threeport.git?path=/unity`를 넣어 설치할 수도 있습니다. glTFast 버전은 프로젝트의 Unity Editor patch에 맞춰 별도로 설치·고정하세요. threeport가 importer를 대체하거나 강제로 낮추지 않습니다.

이 저장소의 기준 에셋은 Unity `6000.0.40f1` + glTFast `6.12.1`로 실제 임포트를 마쳤습니다. Transform 4, Mesh 1, texture 포함 Material 1, 12 triangles를 확인했습니다. 같은 Editor patch에서 glTFast 6.19/6.18/6.16은 API 불일치로 컴파일되지 않았습니다. 최신 버전을 무조건 복사하지 말고 [검증 기록](docs/VALIDATION.md)을 확인하세요.

이 Unity Editor 패키지는 빌드 전에 sidecar schema, report 상태/대상, glTF error 수, 가능하면 report의 GLB SHA-256을 교차 확인합니다. 안정적인 node 경로를 먼저 해석하고, 이름이 고유할 때만 보조 경로로 사용합니다. 그다음 socket을 검증하고 명시된 `box`·`sphere`·`capsule` collider를 복원합니다. 선언된 socket이나 지원하는 collider의 node를 찾지 못하면 불완전한 Prefab을 만드는 대신 중단하며, 지원하지 않는 shape만 경고 후 건너뜁니다. 기존 Prefab은 덮어쓰지 않고 Unity의 고유 경로에 새 Prefab을 만듭니다.

Collider 크기는 임포트된 node의 local space에 적용합니다. GLB 계층에 `metersPerSourceUnit` 스케일이 이미 들어 있으므로 collider 값에 다시 곱하지 않습니다. collider center offset은 glTF/Three.js 오른손 좌표계의 값이므로 Unity에서는 X를 부호 반전해 적용하며, size/radius/height는 그대로 둡니다. threeport는 Rigidbody 질량, mesh collider, 축 보정, 렌더 파이프라인별 재질 보정, 게임플레이 동작을 추측하지 않습니다. 생성 후 Unity Inspector에서 Transform scale, collider center/size/radius/height, Rigidbody mass, 축 방향, Material을 반드시 확인하세요.

헤드리스 검증은 Unity Editor CLI에서 `-threeportGlb Assets/Handoff/model.glb`와 `-executeMethod Threeport.Editor.ThreeportPrefabBuilder.BuildFromCommandLine`을 함께 사용합니다. 자세한 내용은 [Unity 패키지 README](unity/README.md)와 [Prefab 계획서](docs/UNITY_PREFAB_PLAN.ko.md)를 보세요.

### Blender

Blender는 glTF 2.0 import를 기본 제공합니다. 실제 임포트를 export 성공 조건에 포함하려면 실행 파일을 넘깁니다.

```powershell
threeport export .\prop.ts `
  --factory createModel `
  --target blender `
  --blender-executable "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
```

Blender를 지정하지 않은 `--target blender`는 호환성 프로필만 적용합니다. 성공 화면과 report에 `Blender not-run`이 명시됩니다.

## 산출물 계약

### `*.glb`

- glTF 2.0 binary
- right-handed, Y-up, meter
- Mesh/Group hierarchy와 이름
- 공식 GLTFExporter가 지원하는 표준 PBR 데이터
- 포함된 texture
- sidecar 연결용 `threeportId` extras

### `*.asset.json`

- 입력 파일과 factory
- target과 meter 보정값
- runtime node와 mesh의 상대 경로
- socket world position/rotation/scale
- collider 원본 의미와 연결 node
- destruction group의 node 목록

경로는 export root 기준 상대 경로입니다. Unity 같은 importer가 root 이름을 파일명으로 바꾸더라도 내부 node 경로를 계속 찾을 수 있도록 하기 위해서입니다.

socket transform은 meter가 적용된 export world space입니다. collider payload는 원본 JSON과 `metersPerSourceUnit`을 함께 보존합니다. `unity/` Editor 패키지가 이 sidecar를 읽어 명시된 primitive collider와 `ThreeportSocket` marker를 Prefab에 복원합니다. mass나 시각 mesh로부터 물리 값을 추측하지는 않습니다.

### `*.report.json`

- `pass` 또는 `warning`
- 입력/factory/절대 출력 경로
- GLB byte와 SHA-256
- object, mesh, vertex, triangle, material, texture 수
- source unit 기준 bounding size
- 호환성 issue와 가능한 수정법
- Khronos validator 메시지
- 실행했다면 Blender 구조 검사 결과

`status: pass`는 구현된 audit과 Khronos 검사를 통과했다는 뜻입니다. `validation.blender.status`가 `not-run`이면 Blender를 실제로 실행한 것이 아닙니다.

## 차단과 경고 정책

| 기능 | v0.1 처리 | 이유/다음 행동 |
|---|---|---|
| Mesh / Group | export | 핵심 범위 |
| MeshStandardMaterial | export | 표준 glTF PBR |
| MeshPhysicalMaterial | export + 대상별 경고 | 확장 지원이 importer마다 다름 |
| CanvasTexture | export | 브라우저 canvas 사용 |
| socket / collider / destruction | sidecar | 표준 glTF 게임 의미가 아님 |
| ShaderMaterial / RawShaderMaterial | 차단 | MeshStandard/Physical로 변경 |
| SkinnedMesh / animation | 차단 | 정적 prop 범위 |
| BatchedMesh / Sprite | 차단 | 누락 또는 잘못된 표현 가능 |
| InstancedMesh / morph targets | 경고 | glTF 경로는 있으나 v0.1 대상 검증 부족 |
| Lambert / Phong / Toon | 경고 | metallic-roughness로 근사됨 |
| camera / light / line / points | 경고 | 재사용 prop 범위 밖 |
| displacementMap | 경고 | geometry bake 필요 |
| bumpMap | 경고 | normalMap 권장 또는 대상 확인 |
| Unity anisotropy/clearcoat/iridescence/sheen/transmission | 경고 | 렌더 파이프라인별 확인 필요 |
| Unity collider 값 누락·오류 | 차단 | Prefab을 만들 수 없음 |
| Unity가 지원하지 않는 collider 종류 | 경고 | Unity 패키지가 건너뜀 |
| 순환·비JSON userData | 알려진 runtime 추출 후 정리·경고 | plain JSON 또는 sculptRuntime 사용 |

구조적으로 지원하지 않는 기능은 fail-closed, 대상에 따라 달라지는 표현은 warn-open입니다. 지원하지 않는 기능을 몰래 없애고 성공이라고 말하지 않습니다.

## 보안 모델

입력 모듈은 실행 가능한 코드입니다.

- 신뢰할 수 있는 로컬 소스만 실행하세요.
- HTTP, HTTPS, WS, WSS 요청은 브라우저 컨텍스트에서 차단합니다.
- Node 전용 모듈은 브라우저 번들에서 사용할 수 없습니다.
- 멀티테넌트 보안 sandbox가 아닙니다.
- 공개 코드 실행 API로 직접 노출하지 마세요.

웹 서비스에는 별도의 직렬화 입력 계약과 강한 프로세스 격리가 필요하므로 v0.1 범위가 아닙니다.

## 개발과 검증

```powershell
npm install
npm test
```

통합 테스트는 다음을 확인합니다.

1. CanvasTexture 예제의 GLB/sidecar/report 생성
2. Khronos validator 오류 0
3. node/mesh/socket/collider/destruction metadata
4. meter 보정과 bounding size
5. 기본 overwrite 거부와 안전한 `--overwrite`
6. ShaderMaterial 차단과 수정 안내
7. factory 후보 안내
8. 구조화된 사용법 오류와 warning
9. `doctor` 브라우저 실행
10. `check`의 측정값, 규칙 판정, 종료 코드
11. `fix`의 수정 결과, 원본 보존, 남은 문제 보고
12. 충돌체가 모델 전체를 감싸는지, 출력 파일이 Unity 패키지 규칙과 맞는지 확인

빌드 성공, GLB 표준 성공, Blender 실제 임포트, Unity 실제 임포트는 서로 다른 증거입니다. 현재 환경의 실제 결과는 [docs/VALIDATION.md](docs/VALIDATION.md)에 따로 기록되어 있습니다.

## 의도적으로 하지 않는 것

- 3D 모델 생성
- FBX 등 모든 포맷 변환
- 자동 retopology, rigging, LOD, UV, shader baking
- CDN, 서버, 계정, 결제
- 출처 불명 코드를 받는 웹 변환 서비스
- Claude/Codex에서만 동작하는 별도 구현

CLI가 제품 본체입니다. 에이전트 skill은 이 CLI를 실행하고 같은 JSON을 해석하는 얇은 래퍼(wrapper)여야 합니다. Unity 패키지도 독립적인 GLB importer가 아니라, glTFast가 만든 시각 계층 위에 sidecar의 명시적 게임 의미만 복원하는 consumer입니다.

## 다음 후보

아래 기능은 실제 반복 수요가 생길 때만 추가합니다.

1. 실제 AI 생성 모델 10개로 시험(3개 완료)
2. 에셋별 Unity CLI 실제 임포트 검증
3. 여러 에셋의 batch/CI report diff
4. 재질 baking, skinning, animation

제품 가설·수요 검증 기준·기술 트레이드오프는 [한국어 제품·기술 계획서](docs/PLAN.ko.md)를 참고하세요.

## 라이선스

Apache-2.0. [LICENSE](LICENSE)를 참고하세요.
