# test-value-guard

회귀를 잡지 못하는 테스트를 찾는 CLI다. 소스가 잘못 바뀌어도 계속 통과하는 테스트(아무것도 실행하지 않는 테스트, 항상 참인 단언, 본문이 같은 중복 테스트, 저장소 파일을 텍스트로 읽는 테스트, 번역 문장을 그대로 단언하는 테스트)를 정적으로 판정하고, 기준선에 없는 진단만 신규로 알린다.

원칙은 "증명하지 못하면 통과"다. 걸린 테스트는 지우거나 고치라고 요구하므로 오탐이 곧 사고다. 그래서 핵심 규칙은 추측하지 않고 계산한다. 테스트가 import 한 값을 소스의 리터럴 선언까지 따라가 실제 값으로 만들고, 그 값만으로 단언이 성립하는지 확인한다. 계산하지 못한 값이 닿은 단언은 판정하지 않는다.

타입 검사기를 쓰지 않고 파싱만 하므로, 테스트 파일 1만 3천 개를 전수로 읽어도 20초 안쪽에 끝난다.

## 실행

작업 디렉터리를 저장소 루트로 본다. 모든 경로는 작업 디렉터리 기준이다.

```sh
test-value-guard check            # 기준선에 없는 진단이 있으면 종료 코드 1
test-value-guard write            # 기준선을 현재 진단으로 다시 쓴다
test-value-guard scan [경로...]   # 경로 아래의 진단을 기준선과 무관하게 모두 보여 준다 (--json)
```

설정 오류나 기준선 누락은 종료 코드 2다. 처음 도입할 때는 `write` 로 기준선을 만들고, 이후 CI 에서 `check` 를 돌린다. 진단을 고치면 `check` 가 해소 건수를 알려 주고, 그때 `write` 로 기준선을 줄인다. 게이트를 통과시키려고 `write` 를 돌리지 않는다.

Node 22.14 이상이 필요하다. 아직 npm 에 배포하지 않았으므로 `node <경로>/src/cli.mjs` 로 실행하거나 `pnpm link` 로 연결한다.

## 설정

작업 디렉터리에 `test-value-guard.config.json` 이 있으면 읽는다. 다른 파일은 `--config <경로>` 로 준다. 모든 키는 생략할 수 있다.

```json
{
  "include": ["src/**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
  "exclude": ["**/node_modules", "**/dist"],
  "baseline": "test-value-baseline.json",
  "tsconfig": "tsconfig.json",
  "rules": ["inert-test", "vacuous-assertion", "duplicate-test", "source-text-read", "i18n-literal-assertion"],
  "fixtureModulePattern": "(?:^|/)(?:__fixtures__|__mocks__|fixtures?|mocks?)/",
  "globModules": ["fast-glob", "glob", "tinyglobby"],
  "i18n": { "file": "locales/ko.json", "locale": "ko", "minLength": 4, "match": "[가-힣]" }
}
```

| 키 | 기본값 | 설명 |
| --- | --- | --- |
| `include` | 모든 `*.test.*`·`*.spec.*` | 검사할 테스트 파일 glob |
| `exclude` | `node_modules`·`dist`·`build`·`coverage`·`.git` | 건너뛸 경로 glob |
| `baseline` | `test-value-baseline.json` | 기준선 파일 |
| `tsconfig` | `tsconfig.json` | import 해석에 쓸 tsconfig. `extends`·`paths`·`baseUrl` 을 따른다. 기본 이름의 파일이 없으면 상대 경로만 푼다 |
| `rules` | 다섯 개 전부 | 켤 규칙 |
| `fixtureModulePattern` | `fixtures`·`mocks`·`test-utils`·`factory` 등 | 테스트 데이터로 볼 모듈 경로(정규식, 대소문자 무시) |
| `globModules` | `fast-glob`·`glob`·`tinyglobby` | 파일을 열거하는 모듈. `source-text-read` 가 본다 |
| `i18n` | 없음 | 문구 카탈로그. 없으면 `i18n-literal-assertion` 이 꺼진다 |

`i18n.file` 은 JSON 이고, 중첩 객체와 배열의 문자열을 모두 문장으로 본다. `locale` 을 주면 그 키 아래만 읽는다. `minLength`(기본 4)보다 짧은 문구와 `match` 정규식에 맞지 않는 문구는 픽스처 값과 우연히 겹치기 쉬워 뺀다. 예를 들어 한국어 카탈로그에 섞인 `Linux`·`Windows` 같은 고유명사는 `"match": "[가-힣]"` 로 거른다.

외부 패키지(node_modules)로 풀리는 import 는 따라가지 않는다. 테스트 러너 설정에만 있는 별칭(vitest `alias` 등)도 풀지 못한다. 풀지 못한 import 는 모른다로 두므로 놓칠 뿐 오탐이 되지는 않는다.

## 규칙

**`inert-test`: 실행하는 코드가 없는 테스트.** 블록이 `expect` 문, 값 선언, 블록에서 만든 `vi.fn()`·`jest.fn()` 의 호출과 설정으로만 이뤄져 있고, 모든 단언이 소스 리터럴만으로 성립할 때 잡는다. 유형은 넷이다. import 한 상수를 테스트에 다시 적어 비교하는 재진술(`expect(COLUMNS[0].key).toBe('name')`), 함수가 정의됐는지만 보는 정의 여부(`expect(fn).toBeDefined()`), 테스트에 적은 값끼리 비교하는 동어반복(`expect(!!0).toBe(false)`), 블록에서 만든 목을 직접 부르고 그 목만 확인하는 직접 만든 목이다.

값에 거는 제약(부정, 대소 비교, 정규식, `'key' in X`), import 한 값끼리의 비교, 타입을 붙인 지역 값과 타입 인자를 준 단언, 블록 밖에서 쓰인 이름, 사용자 정의 매처와 스냅샷은 일부러 잡지 않는다. 소스가 선언 뒤에 값을 바꾸거나 모듈 목이 끼어들어 기대값이 리터럴과 달라지면 계산이 어긋나서 저절로 빠진다.

**`vacuous-assertion`: 항상 참인 단언.** 실행이 있는 블록 안의 단언 하나를 잡는다. 양쪽에 같은 식을 적었거나(`expect(key).toBe(key)`), 이름 없이 적은 값끼리 비교했거나(`expect(true).toBe(true)`), 늘 존재하는 렌더 결과의 존재를 확인한 경우다(`expect(container).toBeInTheDocument()`). 렌더 결과는 `@testing-library/react` 의 `render`·`renderHook` 에 닿는 호출을 직접 import, 별칭, 네임스페이스, 재수출, 그리고 결과를 그대로 또는 펼쳐 돌려주는 래퍼 함수를 네 단계까지 따라가 판정한다. 라이브러리를 목으로 바꾼 파일(`vi.mock`·`vi.doMock`·`jest.mock`, `vi.mock(import(...))` 형태 포함)은 보지 않는다.

**`duplicate-test`: 같은 자리의 본문 중복.** 같은 렉시컬 스코프 안에서 제목을 뺀 나머지(수식어와 `each` 표, 콜백, 제한 시간, 옵션)의 토큰이 같은 두 번째 이후 테스트를 잡는다. 제목이 반복 호출을 말하면(`again`, `twice`, `다시`) 잡지 않는다.

**`source-text-read`: 저장소 파일을 텍스트로 읽는 테스트.** 소스 코드를 `?raw` 로 import 하거나, `fs`·glob 모듈로 파일을 읽기만 하는 테스트를 잡는다. 파일을 쓰는 테스트와 타입만 가져온 경우는 잡지 않는다. CLI·빌드 도구처럼 픽스처 파일을 읽는 것이 정상인 저장소에서는 `rules` 에서 뺀다.

**`i18n-literal-assertion`: 번역 문장을 그대로 단언.** 문구 카탈로그의 문장과 글자까지 같은 문자열을 Testing Library 쿼리나 `toHaveTextContent`·`toHaveAccessibleName`·`toHaveAccessibleDescription` 에 적은 곳을 잡는다. 같은 문장이 파일의 다른 글자나 import 한 픽스처 모듈에 있으면 테스트가 넣은 데이터로 보고 건너뛴다.

테스트 러너는 vitest 와 jest 를 함께 본다. `expect` 는 전역이거나 `vitest`·`@jest/globals` 에서 가져온 것만 단언으로 친다.

## 기준선

지문은 `[파일, 규칙, 대상]` 이고 줄번호를 넣지 않는다. 대상은 테스트 제목 경로(`describe > it`), import 대상, 문구 중 하나다. 같은 지문은 개수까지 비교한다. 테스트 제목을 바꾸거나 파일을 옮기면 기준선에 있던 진단이 신규로 잡힌다.

`inert-test` 는 소스의 선언에 따라 판정이 달라지므로 소스만 고쳐도 걸릴 수 있다. 계산하던 값을 리터럴 상수로 바꾸면 그 값을 확인하던 테스트가 재진술이 된다.

## 구조

| 파일                              | 역할                                               |
| --------------------------------- | -------------------------------------------------- |
| `src/cli.mjs`                     | 명령, 파일 열거, 출력                              |
| `src/config.mjs`                  | 설정 파일과 문구 카탈로그                          |
| `src/resolver.mjs`                | tsconfig 를 따르는 import 해석                     |
| `src/baseline.mjs`                | 지문과 기준선 대조                                 |
| `src/messages.mjs`                | 진단 문구                                          |
| `src/engine/value-rules.mjs`      | 규칙 다섯 개. 진단에는 `rule`·`kind` 코드만 담는다 |
| `src/engine/static-evaluator.mjs` | 식을 실행 없이 실제 값으로 계산한다                |
| `src/engine/static-values.mjs`    | 계산한 값으로 매처가 성립하는지 비교한다           |
| `src/engine/render-results.mjs`   | 렌더 결과 추적                                     |
| `src/engine/test-runner.mjs`      | vitest·jest 를 알아보는 기준                       |

파서로 `@typescript/typescript6` 을 쓴다. TypeScript 7 패키지에는 `createSourceFile`·`resolveModuleName` 같은 JS API 가 없어서, 검사 대상 저장소가 어떤 TypeScript 를 쓰든 이 도구는 6 의 API 를 직접 의존한다.

## 정확도

엔진은 테스트 파일 1만 3천 개 규모의 저장소에서 쓰던 게이트에서 옮겼다. 그 저장소에서 저가치 테스트를 정리하기 전의 트리에 이 CLI 를 돌리면 진단 8,026건이 나오고, 원래 게이트의 결과와 위치, 규칙, 대상까지 모두 같다(`i18n.match` 로 한글 문구만 카탈로그로 쓸 때).

## 개발

```sh
pnpm install
pnpm check   # oxlint, oxfmt, vitest
```
