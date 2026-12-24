# threeport 제품·기술 계획서

작성일: 2026-08-24
상태: v0.1 구현 기준

> ## 방향 전환 (2026-12-24)
>
> 이 문서의 나머지 부분은 2026-08-24에 정한 Three.js 핸드오프 계획입니다. 아래 결정이 나머지 내용보다 우선합니다.
>
> - **새 정의:** threeport는 AI가 만든 GLB를 Unity에 넣기 전에 검사하고 고친다.
> - **입력:** 모든 도구의 GLB를 받는다. Three.js 팩토리는 여러 입력 방식 중 하나다.
> - **이유 1:** 기존 보고서는 삼각형 201만 개짜리 소품을 통과시켰다. 형식 검사만으로는 게임에 쓸 수 있는지 판단할 수 없다.
> - **이유 2:** 검색 결과에 따르면 img2threejs의 로드맵에 Unity 내보내기와 충돌체 생성이 있다. 저장소를 직접 읽어 확인하지는 않았다.
> - **중단 조건:** 실제 AI 모델 10개 중 5개 이상에서 쓸모 있는 문제를 찾지 못하면 이 방향을 중단한다.
> - **현재 결과:** 3개 중 3개에서 문제를 찾았다. 기록은 [VALIDATION.md](VALIDATION.md)에 있다.
> - **배포:** npm 배포는 현재 계획에 없다. 소스에서 빌드해 사용한다.

## 1. 한 문장 정의

> **Three.js에서 잘 보이는 코드 생성형 모델을, 게임 엔진에서 실제로 쓸 수 있고 무엇이 보존됐는지 증명할 수 있는 에셋으로 넘긴다.**

threeport의 본질은 파일 확장자를 바꾸는 변환기가 아니다. 신뢰할 수 있는 로컬 Three.js 팩토리를 실행해 장면을 분석하고, 이식 가능한 시각 데이터는 GLB로, 게임 전용 의미는 JSON sidecar로 분리하며, 손실과 호환성을 기계가 읽을 수 있는 보고서로 남기는 **게임 에셋 핸드오프 도구**다.

네트워크로 에셋을 배포하지 않으므로 “서빙 서비스”라고 부르지 않는다. 정확한 표현은 **export + handoff + validation**이다.

## 2. 왜 필요한가

### 사용자가 실제로 겪는 문제

AI나 절차적 코드로 만든 Three.js 모델은 브라우저에서 잘 보여도 다음 단계가 불명확하다.

- `THREE.Group`과 TypeScript 팩토리는 Unity나 Blender가 직접 읽을 수 없다.
- 공식 `GLTFExporter`는 형상을 내보낼 수 있지만 ShaderMaterial, displacement, 일부 PBR 확장 같은 표현은 그대로 보존되지 않는다.
- `root.userData.sculptRuntime`에 든 socket, collider, destruction group은 순환 참조 때문에 통째로 누락될 수 있다.
- GLB가 생성됐다는 사실만으로 Unity/Blender에서 쓸 수 있다는 뜻은 아니다.
- 무엇이 유지됐고 무엇이 빠졌는지 사람이 매번 소스와 결과를 대조해야 한다.

단순한 “Three.js → GLB 다운로드”는 이미 공식 [GLTFExporter](https://threejs.org/docs/pages/GLTFExporter.html), Three.js editor 및 여러 웹 도구가 해결한다. 따라서 변환 버튼 자체에는 제품 차별성이 거의 없다.

### 첫 고객

첫 고객을 넓게 “3D 작업자”로 잡지 않는다.

1. img2threejs 같은 도구나 코딩 에이전트로 Three.js 에셋을 생성하는 인디 게임 개발자
2. 브라우저 프로토타입을 Unity 또는 Blender 제작 파이프라인으로 옮기는 테크니컬 아티스트
3. 생성형 3D 결과를 CI에서 반복 검증해야 하는 소규모 팀

이들의 구매·사용 동기는 “파일 하나 만들기”가 아니라 **재작업과 눈대중 검수를 줄이는 것**이다.

## 3. 제품 가설

### 가치 제안

한 명령으로 다음 세 가지를 함께 얻는다.

1. **시각 에셋** — 표준 GLB
2. **게임 의미** — socket, collider, destruction group, stable node id를 담은 sidecar JSON
3. **인수인계 증거** — 표준 오류, 잠재 손실, 대상별 경고를 담은 report JSON

Unity 프로젝트에서는 `unity/` Editor consumer가 이 세 파일을 교차 확인해, GLB의 시각 계층을 보존한 편집 가능한 Prefab과 명시된 socket marker·primitive collider를 만든다. 이는 GLB 변환기를 다시 만드는 기능이 아니라 sidecar를 Unity 컴포넌트로 복원하는 마지막 인수인계 단계다.

```text
trusted Three.js factory
          │
          ▼
 compatibility audit ── unsupported feature → fail before writing
          │
          ▼
 GLB export + runtime metadata extraction
          │
          ▼
 Khronos validation ── invalid GLB → fail before writing
          │
          ├── model.glb
          ├── model.asset.json
          └── model.report.json
```

### 차별성

| 선택지 | GLB 생성 | 손실 사전 차단 | 게임 메타데이터 | 기계 판독 보고서 | 엔진 검증 경로 |
|---|---:|---:|---:|---:|---:|
| Three.js GLTFExporter 직접 사용 | O | 직접 구현 | X | X | X |
| 일반 웹 변환기 | O | 제한적 | X | 제한적 | X |
| DCC 수동 작업 | O | 사람 판단 | 수동 재작성 | X | 수동 |
| threeport | O | O | O | O | 단계적 제공 |

핵심 방어선은 독점 포맷이 아니라, 생성 도구별 adapter와 실제 실패 사례가 축적된 호환성 규칙이다. v0.1은 img2threejs 런타임 계약을 첫 adapter로 삼되 Three.js 표준 팩토리도 받는다.

### 수요 검증 기준

코드를 많이 만드는 것으로 수요를 증명하지 않는다. 공개 후 아래 신호를 본다.

- 새 사용자가 문서만 보고 10분 안에 첫 export에 성공한다.
- 실제 사용자 에셋 5개 이상에서 report가 사전에 문제를 찾아낸다.
- 외부 사용자 5명 중 2명 이상이 두 번째 에셋에도 다시 사용한다.
- 최소 2건의 “수동 수정 시간을 줄였다”는 구체적 사례를 얻는다.

10회의 대상 사용자 대화에서도 변환 이후의 손실·메타데이터 문제가 반복되지 않거나, 기존 도구가 같은 문제를 충분히 해결한다면 제품 방향을 재검토한다.

## 4. v0.1 범위

### 반드시 제공

- 신뢰할 수 있는 로컬 `.ts`/`.js` 모듈의 명시된 factory export 실행
- `THREE.Object3D`/`Group` 계층과 정적 Mesh 내보내기
- MeshStandardMaterial/MeshPhysicalMaterial과 브라우저 CanvasTexture 처리
- GLB 바이너리 생성
- img2threejs의 `sculptRuntime`에서 node, socket, collider, destruction group 추출
- 1 Three.js unit이 몇 meter인지 조정하는 `--meters-per-unit`
- ShaderMaterial, skinning, animation 등 v0.1 비지원 기능의 fail-closed audit
- displacement/bump 및 일부 PBR 기능의 손실 가능성 경고
- Khronos glTF Validator 검사
- 결과 파일은 기본적으로 덮어쓰지 않고, `--overwrite`에서만 검증 후 세트 단위 교체
- Blender CLI를 지정했을 때 실제 background import 검사
- `unity/` Editor 패키지에서 GLB + asset sidecar + report를 교차 확인하고, 명시된 socket·primitive collider를 고유 Unity Prefab으로 복원
- 핵심 성공·실패·반복 작업을 고정하는 통합 테스트와 GitHub Actions
- 설치부터 Unity/Blender 사용까지 이어지는 상세 README

### 의도적으로 제외

- 임의 URL이나 출처 불명 코드를 실행하는 웹 서비스
- FBX 변환
- 자동 retopology, rigging, LOD, lightmap UV, texture atlas
- Blender 수정 후 재수출
- GUI, 계정, 서버, 데이터베이스, 결제
- Claude/Codex 전용 구현

FBX는 Unity의 대표적인 제작 교환 형식이지만, GLB를 FBX로 한 번 더 변환하면 재질과 메타데이터가 더 좋아진다는 보장이 없다. Unity 6에서는 공식 [glTFast 패키지](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@6.19/manual/index.html)로 GLB를 직접 가져올 수 있고 Blender는 glTF 2.0 import를 기본 제공한다. 따라서 v0.1의 공통 산출물은 GLB로 고정한다.

## 5. 사용자 흐름

```powershell
npm install
npm run build
node dist/cli.js export .\examples\img2threejs-prop.ts `
  --factory createDemoCrate `
  --target unity `
  --out-dir .\out
```

성공하면 사용자는 다음을 한다.

1. `model.report.json`에서 `status`, `issues`, validator 결과를 확인한다.
2. `model.glb`를 Blender 또는 Unity glTFast로 가져온다.
3. Unity 프로젝트에 `unity/package.json`을 local package로 추가하고, GLB를 선택해 `Assets → threeport → Build Unity Prefab from GLB`를 실행한다.
4. 생성된 Prefab에서 socket marker와 primitive collider를 확인하고, Transform scale·collider 치수·Rigidbody mass·축·Material을 Inspector에서 조정한다.
5. 경고가 있다면 소스 모델을 수정하고 같은 명령을 다시 실행한다.

CLI는 사람뿐 아니라 Codex/Claude, CI가 같은 방식으로 호출할 수 있다. 에이전트 skill은 별도 제품이 아니라 이 CLI를 호출하고 report를 해석하는 얇은 사용 설명이어야 한다.

## 6. 기술 설계

### 스택

- Node.js 22+
- TypeScript
- Three.js 공식 `GLTFExporter`
- esbuild: 사용자 TypeScript와 브라우저 exporter를 한 번만 묶기
- Playwright Core: CanvasTexture와 DOM API가 필요한 코드를 로컬 Chromium 계열 브라우저에서 실행
- Khronos `gltf-validator`: GLB 표준 검사
- Blender Python API: 선택적 실제 import 검사

React, API 서버, DB, 컨테이너는 v0.1 문제를 해결하지 않으므로 쓰지 않는다.

### 구성 요소

```text
src/cli.ts
  argument parsing
  browser launch
  in-memory validation
  optional Blender check
  no-overwrite final write
       │
       └── esbuild virtual entry
               │
               ├── user factory module
               └── src/browser.ts
                     scene audit
                     runtime metadata extraction
                     userData sanitization
                     GLTFExporter

scripts/blender_validate.py
  GLB import and structural counts
```

두 TypeScript 파일로 경계를 유지한다. browser 전용 Three.js 로직과 Node 전용 파일·프로세스 로직만 분리하며, 한 구현뿐인 interface나 plugin framework는 만들지 않는다.

### 입력 계약

```ts
export function createModel(): THREE.Object3D | Promise<THREE.Object3D>
```

- factory 이름은 `--factory`로 명시한다.
- 옵션 없이 재현 가능하게 실행되어야 한다.
- 로컬 파일은 신뢰할 수 있는 코드여야 한다.
- Node 전용 API를 사용하는 factory는 브라우저 번들 단계에서 거부한다.
- 외부 네트워크 리소스에 의존하지 않아야 한다.

### 출력 계약

`<name>.glb`

- glTF 2.0 binary
- 오른손(right-handed), Y-up, meter 기준
- hierarchy와 이름 유지

`<name>.asset.json`

- schema version
- 입력/factory/target provenance
- meter scale
- runtime node 경로
- socket world transform
- collider 원본 의미와 source-unit scale
- destruction group의 node 경로

`<name>.report.json`

- pass/warning 상태
- geometry/material 통계
- blocker와 warning code
- GLB hash/byte size
- Khronos validator 집계
- Blender 검사를 실행했다면 결과와 버전

### 오류 처리

- 비지원 기능이나 validator error가 하나라도 있으면 최종 파일을 쓰지 않는다.
- 출력 세 파일 중 하나라도 이미 있으면 기본적으로 아무것도 덮어쓰지 않는다.
- `--overwrite`에서는 기존 세트를 임시 백업하고 새 세트 확정에 실패하면 복구한다.
- 임시 디렉터리에서 검사한 뒤 같은 디렉터리 rename으로 최종 파일을 확정하며 부분 새 파일을 남기지 않는다.
- 브라우저·Blender stderr를 원인과 함께 반환한다.
- warning은 산출물을 막지 않지만 report와 터미널에 남긴다.

## 7. 대상별 보존 정책

| 데이터 | GLB | sidecar | v0.1 처리 |
|---|---:|---:|---|
| Mesh/Group hierarchy | O | 경로 | 보존 |
| PBR base color/metal/rough/normal | O | X | 보존 |
| CanvasTexture | O | X | 이미지로 포함 |
| socket Object3D | O | O | 노드 + 의미 보존 |
| collider definition | X | O | 원본 의미 보존, Unity consumer가 box/sphere/capsule 복원 |
| destruction group | X | O | node path 집합 보존 |
| ShaderMaterial | 불안정 | X | export 차단 |
| displacementMap | 일반 glTF에 직접 대응 없음 | 경고 | bake 미구현 경고 |
| skin/animation | glTF는 가능 | X | v0.1에서 차단 |

Unity는 내부적으로 좌표계를 변환하므로 sidecar consumer가 전체 계층을 임의로 뒤집지 않는다. GLB importer가 만든 Transform을 기준으로 socket 의미를 연결하며, 명시된 collider center offset만 glTF/Three.js 오른손 좌표계에서 Unity로 옮길 때 X를 부호 반전하고 크기 값은 그대로 적용한다.

## 8. 검증 전략

검증 결과는 층별로 구분한다.

1. **정적 검사** — TypeScript typecheck
2. **빌드** — CLI와 browser module 생성
3. **통합 테스트** — example factory 실행, GLB/sidecar/report 생성, 내용 assertion
4. **표준 검사** — Khronos validator error 0
5. **Blender runtime 검사** — Blender 4.5 background import 후 mesh/object/material 수집
6. **Unity runtime 검사** — Unity 6 LTS + glTFast로 기준 GLB import

1~4의 성공을 5~6의 성공처럼 표현하지 않는다. Unity Prefab package의 compile·생성·컴포넌트 검사는 별도 증거로 다루며, 환경과 결과는 `docs/VALIDATION.md`에 고정한다.

## 9. 출시 단계

### v0.1 — 수요를 시험하는 완제품

- CLI export
- audit + GLB + sidecar + report
- standard validator
- optional Blender import check
- `unity/` Editor package: 검증된 trio에서 고유 Prefab, socket marker, 명시적 primitive collider 생성
- `doctor`, `--overwrite`, `--json`, 구조화 종료 코드와 경고 수정 제안
- 기준 에셋의 Unity CLI 검증
- README와 재현 가능한 example

### v0.2 — 반복 사용 신호가 생긴 뒤

- Unity CLI per-asset verify 명령

### v0.3 — 팀/자동화 수요가 생긴 뒤

- 여러 에셋 batch/CI summary
- report diff와 회귀 budget
- Codex/Claude skill wrapper

### 장기 후보

- 생성기별 adapter SDK
- material bake
- skin/animation
- 팀용 hosted report dashboard

Hosted API와 결제는 팀이 report 이력·공유를 실제로 요구하기 전에는 만들지 않는다. 오픈소스 CLI가 유입과 신뢰 형성의 본체다.

## 10. 성공 조건과 인계 조건

v0.1은 다음이 모두 충족될 때 완료다.

- clean install 후 README 명령이 그대로 동작한다.
- example에서 세 산출물이 생성된다.
- validator error가 0이다.
- sidecar에 socket/collider/destruction group이 남는다.
- Blender 실제 import가 성공한다.
- Unity 6/glTFast 실제 import 결과를 기록한다.
- Unity 6 + glTFast + threeport Editor package로 기준 Prefab을 생성하고 socket/collider 컴포넌트를 확인한다.
- 비지원 예제는 최종 파일 없이 실패한다.
- GitHub Actions가 같은 통합 테스트를 실행한다.
- 저장소에는 비밀·생성 캐시·Unity Library가 없다.
- 커밋, 원격 저장소 생성, push만 사용자 검토 뒤에 남는다.

## 11. 주요 트레이드오프

### 로컬 CLI vs 웹 서비스

로컬 CLI를 선택한다. 입력이 코드이므로 서버에서 실행하면 격리·비용·보안 문제가 제품 본질보다 커진다. 브라우저 UI는 수요가 확인되고 안전한 직렬화 입력 계약이 생긴 뒤 검토한다.

### GLB vs FBX

GLB를 선택한다. Three.js의 공식 경로이고 PBR과 hierarchy를 비교적 직접 보존하며 Blender와 Unity glTFast가 읽는다. FBX는 필요 시 DCC의 마지막 전달 단계로 남긴다.

### 자동 수정 vs 명시적 보고

v0.1은 손실을 몰래 근사하지 않고 차단하거나 경고한다. 자동 baking이나 재질 대체는 결과가 예술적으로 맞는지 판단할 근거가 생긴 뒤 추가한다.

### 범용 importer vs img2threejs 우선

입력은 표준 Object3D factory지만, sidecar adapter는 실제 계약이 존재하는 img2threejs부터 시작한다. 추상 adapter framework는 두 번째 생성기 계약이 확인될 때 만든다.

## 12. 성장 시 다시 볼 항목

- 25MB 이상 에셋이 흔해지면 브라우저→Node base64 전달을 chunk/stream 방식으로 변경
- 병렬 export 요구가 생기면 최종 산출물 manifest swap과 lock 도입
- 실제 Unity 사용자 피드백으로 material extension 허용표를 렌더 파이프라인별 분리
- collider sidecar consumer가 둘 이상 생기면 JSON Schema와 adapter versioning 강화
- 외부 URL texture가 필요해지면 명시적 allowlist와 캐시 정책 설계
