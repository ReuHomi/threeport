# threeport Unity Prefab 원클릭 생성 계획서

상태: v0.1 구현 완료 및 Unity `6000.0.40f1` + glTFast `6.12.1` 실증 완료

## 1. 문제

Three.js `GLTFExporter`와 Unity glTFast만으로도 GLB의 Mesh와 Material은 가져올 수 있다. 그러나 GLB는 img2threejs/threeport의 socket, collider, destruction group 같은 게임 의미를 Unity 컴포넌트로 복구하지 않으며, 사용자는 `asset.json`과 `report.json`을 직접 읽어 Prefab을 다시 조립해야 한다.

이 기능의 목적은 또 다른 GLB importer를 만드는 것이 아니라, **threeport 인수인계 세트를 Unity에서 바로 편집 가능한 Prefab으로 완성하는 마지막 한 단계**를 제공하는 것이다.

## 2. 목표

- Unity Project 창에서 threeport GLB를 선택하고 메뉴 한 번으로 Prefab을 생성한다.
- 같은 이름의 `.asset.json`과 `.report.json`을 교차 확인하고 오류 보고서는 거부한다.
- 기존 GLB 계층의 socket Transform을 확인하고 primitive collider를 해당 node에 붙인다.
- 명시된 물리 값만 적용하고 단위나 질량을 추측하지 않는다.
- 결과를 덮어쓰지 않고 새 Prefab 경로를 만들며, 수정이 필요한 항목을 즉시 안내한다.

성공 기준은 기준 에셋에서 Unity CLI 종료 코드 0, Prefab 생성, socket 보존, BoxCollider 생성, 의도한 trigger/크기 적용이다.

## 3. 비목표

- glTFast를 대체하는 GLB importer
- URP/HDRP/Built-in 간 재질 자동 보정
- mesh collider, cylinder collider 근사, convex decomposition
- collider 자동 추론 또는 시각 mesh 기반 물리 생성
- 출처 정보가 없는 질량·길이·크기 추측
- character, SkinnedMesh, animation, destruction 동작 스크립트 생성

이 항목들은 결과를 조용히 바꾸거나 v0.1 정적 소품 범위를 넘어가므로 제외한다.

## 4. 사용자 이야기

- Unity 개발자로서 GLB를 선택해 한 번의 메뉴 실행으로 Prefab과 collider를 얻고 싶다. 그래야 sidecar를 수동 해석하지 않아도 된다.
- 테크니컬 아티스트로서 socket 이름과 계층이 보존됐는지 알고 싶다. 그래야 무기, 이펙트, 손잡이 위치를 다시 찾지 않아도 된다.
- 팀 개발자로서 threeport report가 실패한 에셋의 Prefab 생성을 차단하고 싶다. 그래야 검증되지 않은 결과가 프로젝트에 들어오지 않는다.
- 일반 사용자로서 자동 적용된 크기와 물리 값이 확정값이 아니라는 안내를 받고 싶다. 그래야 Unity Inspector에서 프로젝트 의도에 맞게 수정할 수 있다.

## 5. P0 요구 사항

### 입력

- 선택한 `.glb`와 같은 폴더에, 같은 기본 이름을 가진 `.asset.json`, `.report.json`을 사용한다.
- GLB가 Unity에서 `GameObject`로 임포트되지 않았으면 glTFast 설치/버전 확인 오류를 표시한다.
- report `status`가 `pass` 또는 `warning`일 때만 진행한다.
- report `target`이 `unity`인지 확인하고, GLB 표준 error가 있으면 차단한다.
- sidecar `schemaVersion`이 지원 범위를 벗어나면 차단한다.

### Prefab 생성

- GLB GameObject를 인스턴스화하고 원래 계층과 Material을 보존한다.
- sidecar node path를 먼저 사용하고, 실패하면 유일한 node name만 보조 수단으로 사용한다.
- 기존 socket Transform을 확인한다. 누락된 socket을 좌표 변환으로 추측해 새로 만들지 않는다.
- `box`, `sphere`, `capsule` collider를 지원한다. 지원하지 않는 shape는 경고 후 건너뛴다.
- `offset`, `scale`/`size`, `radius`, `height`, `direction`, `isTrigger`처럼 명시된 값만 적용한다.
- 같은 이름 Prefab이 있으면 덮어쓰지 않고 Unity의 고유 경로 생성 기능을 사용한다.

### 단위와 물리 정책

- glTF는 meter이고 threeport GLB 계층에는 `metersPerSourceUnit` scale이 이미 반영돼 있다.
- collider 수치는 연결된 node의 local space 값으로 적용해 GLB 계층 scale을 이중 적용하지 않는다. center offset만 glTF/Three.js 오른손 좌표계에서 Unity로 옮길 때 X를 부호 반전하며, size/radius/height는 변환하지 않는다.
- Three.js에는 표준 질량 필드가 없으므로 Rigidbody나 mass를 추측하지 않는다.
- 향후 sidecar에 `runtime.physics.massKg`가 명시된 경우에만 Rigidbody `mass`를 kg 단위로 적용한다.
- 생성 완료 안내에 Transform scale, collider size/center, Rigidbody mass, Material, 축 방향을 Unity Inspector에서 검토하라고 표시한다.

## 6. 구조

```text
selected model.glb
  + model.asset.json
  + model.report.json
          │
          ▼
threeport Unity Editor package
  validate report/schema/imported GameObject
  resolve node paths
  attach primitive colliders
  verify sockets
          │
          ▼
model.prefab (기존 파일은 보존)
```

Unity 패키지는 GLB 파싱을 직접 하지 않고 이미 설치된 importer가 만든 `GameObject`를 소비한다. JSON dictionary 처리는 Unity 공식 Newtonsoft JSON 패키지를 사용하며 별도 parser를 만들지 않는다.

## 7. 오류 처리

- sidecar/report 누락: 생성 중단, 필요한 파일명 표시
- report error: 생성 중단, report를 먼저 수정하라고 안내
- 선언된 socket 또는 지원하는 primitive collider의 node 미발견: 불완전한 Prefab을 만들지 않고 생성 중단
- 유일한 이름 fallback 사용: 경고 기록
- 지원하지 않는 collider shape: 경고 후 건너뜀
- 숫자가 유한하지 않거나 크기가 0 이하: 해당 물리 항목 거부
- Prefab 저장 실패: 임시 instance를 제거하고 기존 에셋을 변경하지 않음

## 8. 구현 경계

- `unity/Runtime/ThreeportSocket.cs`는 검증된 socket Transform에 key와 원본 path를 표시하는 최소 marker다.
- `unity/Editor/ThreeportPrefabBuilder.cs`는 Unity glTFast가 만든 GameObject를 소비하며 GLB를 다시 파싱하지 않는다.
- `unity/Runtime`와 `unity/Editor` asmdef로 런타임 marker와 Editor 메뉴/CLI를 분리한다.
- `com.unity.nuget.newtonsoft-json` 3.2.2로 sidecar/report dictionary를 읽고, 별도 JSON parser는 만들지 않는다.
- `Threeport.Editor.ThreeportPrefabBuilder.BuildFromCommandLine`은 `-threeportGlb`를 받아 Unity process exit code를 반환하는 headless 경로다.

## 9. 검증 계획

1. threeport 기준 crate를 `--target unity`로 다시 생성한다.
2. Unity 6000.0.40f1 + 호환 glTFast + 로컬 threeport Unity package 프로젝트를 연다.
3. Editor CLI로 Prefab 생성을 실행하고 프로세스 종료 코드와 `-logFile`을 기록한다.
4. 생성된 Prefab에서 Mesh/Material/socket/BoxCollider/trigger/크기와 node 연결을 검사한다.
5. report 누락, error report, 지원하지 않는 collider를 각각 실패·경고 경로로 확인한다.
6. npm 통합 테스트와 package dry-run으로 기존 CLI 배포가 깨지지 않았는지 확인한다.

빌드, Unity package compile, Prefab 생성, 컴포넌트 검사, 화면상 재질 일치는 서로 다른 증거로 기록한다.

## 10. 이후 판단

실제 사용자 에셋에서 primitive collider와 socket 복구가 반복 사용되면 destruction group component, 명시적 `massKg`, per-asset Unity CLI verify를 확장한다. 한두 에셋만 쓰인다면 자동 collider 추론이나 별도 GUI는 만들지 않는다.
