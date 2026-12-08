# test-quality-lint (tqlint)

회귀를 잡지 못하는 테스트를 찾는 CLI다. 소스가 잘못 바뀌어도 계속 통과하는 테스트를 정적으로 판정하고, 기준선에 없는 진단만 신규로 알린다. 판정 대상은 아무것도 실행하지 않는 테스트, 항상 참인 단언, 본문이 같은 중복 테스트, 저장소 파일을 텍스트로 읽는 테스트, 번역 문장을 그대로 단언하는 테스트, 타이머로 실제 시간을 기다리는 테스트 여섯 가지다.

원칙은 "증명하지 못하면 통과"다. 걸린 테스트는 지우거나 고치라고 요구하므로 오탐이 곧 사고다. 그래서 핵심 규칙은 추측하지 않고 계산한다. 테스트가 import 한 값을 소스의 리터럴 선언까지 따라가 실제 값으로 만들고, 그 값만으로 단언이 성립하는지 확인한다. 계산하지 못한 값이 닿은 단언은 판정하지 않는다.

타입 검사기를 쓰지 않고 파싱만 한다. 테스트 파일 1만 3천 개 규모의 저장소를 전수로 읽는 데 20초 안팎이 걸린다.

## 설치와 실행

Node 22.14 이상이 필요하다. 검사할 저장소에 개발 의존성으로 설치한다.

```sh
npm install -D test-quality-lint
```

명령 이름은 `tqlint` 이고, 같은 명령을 `test-quality-lint` 로도 부를 수 있다. 작업 디렉터리를 검사할 저장소의 루트로 본다. 설정과 출력의 모든 경로는 작업 디렉터리 기준이다.

```sh
tqlint check             # 기준선에 없는 진단이 있으면 종료 코드 1
tqlint write             # 기준선을 현재 진단으로 다시 쓴다
tqlint scan [경로...]    # 경로 아래의 진단을 기준선과 무관하게 모두 보여 준다
tqlint scan --json       # 진단을 JSON 배열로 낸다
tqlint --help
```

종료 코드는 세 가지다. 0 은 통과, 1 은 `check` 에서 신규 진단이 나온 경우, 2 는 설정 오류나 기준선 누락처럼 실행 자체가 잘못된 경우다.

처음 도입할 때는 `write` 로 기준선을 만들어 커밋하고, 이후 CI 에서 `check` 를 돌린다. 진단을 고치면 `check` 가 해소된 건수를 알려 주므로 그때 `write` 로 기준선을 줄인다. 게이트를 통과시키려고 `write` 를 돌리면 이 도구를 쓰는 의미가 없어진다.

## 설정

작업 디렉터리에 `tqlint.config.json` 이 있으면 읽는다. 다른 위치의 파일은 `--config <경로>` 로 준다. 명시한 파일이 없으면 종료 코드 2 로 끝난다. 모든 키는 생략할 수 있고, 모르는 키가 있으면 오타로 보고 거부한다.

```json
{
  "include": ["src/**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
  "exclude": ["**/node_modules", "**/dist"],
  "baseline": "tqlint-baseline.json",
  "tsconfig": "tsconfig.json",
  "rules": ["inert-test", "vacuous-assertion", "duplicate-test", "source-text-read", "i18n-literal-assertion", "real-time-wait"],
  "fixtureModulePattern": "(?:^|/)(?:__fixtures__|__mocks__|fixtures?|mocks?)/",
  "globModules": ["fast-glob", "glob", "tinyglobby"],
  "i18n": { "file": "locales/ko.json", "locale": "ko", "minLength": 4, "match": "[가-힣]" }
}
```

| 키 | 기본값 | 설명 |
| --- | --- | --- |
| `include` | 모든 `*.test.*`, `*.spec.*` | 검사할 테스트 파일 glob |
| `exclude` | `node_modules`, `dist`, `build`, `coverage`, `.git` | 건너뛸 경로 glob |
| `baseline` | `tqlint-baseline.json` | 기준선 파일 |
| `tsconfig` | `tsconfig.json` | import 해석에 쓸 tsconfig |
| `rules` | 여섯 개 전부 | 켤 규칙 |
| `fixtureModulePattern` | `fixtures`, `mocks`, `test-utils`, `factory` 등 | 테스트 데이터로 볼 모듈 경로의 정규식 |
| `globModules` | `fast-glob`, `glob`, `tinyglobby` | 파일을 열거하는 모듈 |
| `i18n` | 없음 | 문구 카탈로그. 없으면 `i18n-literal-assertion` 이 꺼진다 |

### import 해석

`tsconfig` 를 TypeScript 의 모듈 해석에 그대로 넘기므로 `extends`, `paths`, `baseUrl` 을 따른다. `moduleResolution` 이 없으면 `Bundler` 로 해석한다. 기본 이름의 `tsconfig.json` 이 없으면 상대 경로만 풀고, 설정에 직접 적은 tsconfig 가 없으면 오류로 끝난다.

외부 패키지(node_modules)로 풀리는 import 는 따라가지 않는다. 테스트 러너 설정에만 있는 별칭(vitest 의 `alias` 등)도 풀지 못한다. 풀지 못한 import 는 모르는 값으로 두므로 진단을 놓칠 뿐 오탐이 되지는 않는다. 별칭을 tsconfig 의 `paths` 에도 적어 두면 그만큼 더 많이 판정한다.

### 규칙 끄기

`rules` 에 적지 않은 규칙은 판정하지 않는다. `inert-test` 를 꺼도 그 규칙에 걸리는 블록은 `vacuous-assertion` 으로 넘어가지 않는다. 그 블록은 고칠 테스트가 아니라 지울 테스트이기 때문이다. 모르는 규칙 이름을 적으면 종료 코드 2 로 끝난다.

CLI 나 빌드 도구처럼 픽스처 파일을 직접 읽는 것이 정상인 저장소에서는 `source-text-read` 를 뺀다.

### 픽스처 경로

`fixtureModulePattern` 은 정규식 문자열이고 대소문자를 구분하지 않는다. 여기에 맞는 모듈을 테스트가 import 하면, 그 모듈에 들어 있는 문장은 테스트가 넣은 데이터로 본다. `i18n-literal-assertion` 이 이 정보를 쓴다.

### 문구 카탈로그

`i18n.file` 은 JSON 파일이고, 중첩 객체와 배열 안의 문자열을 모두 문장으로 본다. `locale` 을 주면 그 키 아래만 읽고, 그 키가 없으면 오류로 끝난다. `minLength`(기본 4)보다 짧은 문구와 `match` 정규식에 맞지 않는 문구는 뺀다. 짧은 낱말이나 고유명사는 테스트 픽스처 값과 우연히 겹치기 쉽기 때문이다. 예를 들어 한국어 카탈로그에 섞인 `Linux`, `Windows` 같은 낱말은 `"match": "[가-힣]"` 으로 거른다.

## 규칙

### inert-test: 실행하는 코드가 없는 테스트

두 조건을 모두 증명해야 잡는다. 첫째, 블록이 `expect` 문, 값 선언, 블록에서 만든 `vi.fn()` 이나 `jest.fn()` 의 호출과 설정으로만 이뤄져 있다. 다른 문장이 하나라도 있으면 잡지 않는다. 둘째, 모든 단언이 소스 리터럴만으로 성립한다. 평가기가 단언 대상을 실제 값으로 계산하고 그 값으로 매처를 직접 따져 참인 것을 확인한다.

평가기는 import 를 재수출, 네임스페이스, enum, 펼침, JSON 까지 따라가 리터럴 선언이면 값을 만든다. 호출, getter, 환경값, 리터럴에 없는 키는 모르는 값으로 둔다. 그래서 값을 다른 곳에서 바꾸는 경우를 따로 추적하지 않아도 된다. 소스가 선언 뒤에 `push` 하거나 모듈 목이 끼어들어 테스트의 기대값이 리터럴과 달라지면 계산이 어긋나서 증명에 실패한다.

유형은 네 가지다.

- 재진술: import 한 리터럴 상수를 테스트에 다시 적은 값과 비교한다. `expect(COLUMNS[0].key).toBe('name')`, `expect(Object.keys(MAP)).toHaveLength(5)`
- 정의 여부: 함수나 클래스가 정의됐는지만 본다. `expect(fn).toBeDefined()`
- 동어반복: 테스트에 적은 값끼리 비교한다. `expect(!!0).toBe(false)`
- 직접 만든 목: 블록에서 만든 목을 직접 부르고 그 목만 확인한다.

일부러 잡지 않는 것도 있다. 부정(`not.toBe`), 대소 비교, 정규식, `'key' in X` 처럼 값에 거는 제약은 상수가 금지된 값이 되는 것을 막는 가드일 수 있다. import 한 값끼리의 비교는 두 원본이 어긋나지 않는지 보는 검사다. 테스트 안에서 타입을 붙인 지역 값과 타입 인자를 준 단언은 컴파일 시점 검사다. 블록 밖에서 쓰인 이름은 훅이 바꿨을 수 있다. 사용자 정의 매처와 스냅샷도 보지 않는다.

### vacuous-assertion: 항상 참인 단언

실행이 있는 블록 안의 단언 하나를 잡는다. 테스트는 두고 그 단언만 고치라는 진단이다. 세 경우가 있다.

- 양쪽에 같은 식을 적었다. `expect(key).toBe(key)`
- 이름 없이 적은 값끼리 비교했다. `expect(true).toBe(true)`
- 늘 존재하는 렌더 결과의 존재를 확인했다. `expect(container).toBeInTheDocument()`

식에 호출이 있으면 잡지 않는다. 두 번 불러 결과가 같은지 보는 테스트일 수 있기 때문이다. `@ts-expect-error` 로 타입을 확인하는 블록의 자리 채우기 단언도 잡지 않는다.

렌더 결과는 호출이 `@testing-library/react` 의 `render` 나 `renderHook` 에 닿을 때만 인정한다. 직접 import, 이름을 바꾼 import, 네임스페이스(`rtl.render`), 재수출과 `export *`, 그리고 렌더 결과를 그대로 또는 펼쳐서 돌려주는 래퍼 함수를 네 단계까지 따라간다. 렌더 위치를 바꾸는 옵션(`container`, `baseElement`)을 넘기거나 옵션을 글자로 확인할 수 없으면 `toBeInTheDocument` 는 판정하지 않는다.

다음 경우는 렌더 결과를 모르는 값으로 둔다. 라이브러리를 목으로 바꾼 파일(`vi.mock`, `vi.doMock`, `jest.mock`, `vi.mock(import(...))` 형태 포함), 렌더 래퍼가 들어 있는 모듈을 목으로 바꾼 파일, 비동기 래퍼, 렌더 결과의 키를 덮어쓰는 래퍼, 렌더하지 않는 return 이 섞인 래퍼다.

### duplicate-test: 같은 자리의 본문 중복

같은 렉시컬 스코프 안에서 제목을 뺀 나머지의 토큰이 같은 두 번째 이후 테스트를 잡는다. 비교 대상에는 수식어와 `each` 표, 콜백, 제한 시간, 옵션 인자가 모두 들어간다. 주석과 줄바꿈 차이는 무시하고 문자열 안의 공백은 구분한다. `forEach` 콜백, 반복문, 헬퍼 함수 안의 테스트는 서로 다른 변수를 묶으므로 다른 자리로 본다. 제목이 반복 호출을 말하면(`again`, `twice`, `다시`, `두 번`) 잡지 않는다.

### source-text-read: 저장소 파일을 텍스트로 읽는 테스트

소스 코드 파일을 `?raw` 로 import 하는 테스트와, `fs` 나 glob 모듈을 import 해 파일을 읽기만 하는 테스트를 잡는다. 파일을 쓰는 테스트(임시 파일을 만들어 테스트 대상에 넘긴다), 타입만 가져온 경우, 목으로 바꾼 `fs` 모듈, 픽스처(`.svg`, `.md` 등)의 `?raw` 는 잡지 않는다.

### i18n-literal-assertion: 번역 문장을 그대로 단언

문구 카탈로그의 문장과 글자까지 같은 문자열을 Testing Library 쿼리나 `toHaveTextContent`, `toHaveAccessibleName`, `toHaveAccessibleDescription` 에 적은 곳을 잡는다. 문구가 바뀌면 깨지는 테스트이고, 문구 id 로 단언하면 그 문제가 없다.

테스트가 넣은 데이터는 잡지 않는다. 같은 문장이 파일의 다른 문자열, JSX 글자, 템플릿에 있거나, 낱말을 조각내 이어 붙인 형태로 있거나, `fixtureModulePattern` 에 맞는 모듈에 있으면 데이터로 본다. `toBe` 같은 값 비교와 파일에서 직접 정의한 같은 이름의 함수도 보지 않는다.

### real-time-wait: 타이머로 실제 시간을 기다리는 테스트

`new Promise((resolve) => setTimeout(resolve, N))` 처럼 타이머 콜백이 `resolve` 를 넘기거나 부르기만 하는 Promise 를 잡는다. 테스트 본문, 훅, 헬퍼(`const sleep = (ms) => ...`) 어디에 있든 그 Promise 를 만든 자리에서 잡는다. 테스트 밖에 있으면 둘러싼 선언 이름이나 훅 이름(`beforeEach`)을 대상으로 쓴다.

- `sleep`: 지연이 0 보다 크거나 변수다. 그만큼 테스트가 느려지고 부하에 따라 결과가 흔들린다. 기다리는 결과를 `findBy`, `waitFor(조건)` 으로 기다리거나, 가짜 타이머를 켜고 흘린다.
- `tick`: 0ms, 지연 없는 `setTimeout`, `setImmediate` 로 한 차례 흘린다. 실제 대기는 짧지만 "한 차례면 끝나겠지" 라는 구현 순서에 기대어, 소스의 비동기 단계가 하나 늘면 조용히 깨진다. 기다리는 결과를 직접 기다린다.

가짜 타이머(`useFakeTimers`)를 쓰는 파일에서 목 구현(`vi.fn`, `jest.fn`, `mockImplementation`)이나 `queryFn`, `mutationFn` 안에서 응답을 늦추는 Promise 는 잡지 않는다. 가짜 시계가 그 지연을 넘기므로 실제로 기다리지 않는다. 가짜 타이머가 없는 파일이면 그 지연도 실제로 기다리므로 잡는다. `resolve` 를 부르지 않는 타이머, 파일에서 직접 정의한 `setTimeout`, Promise 밖의 타이머도 잡지 않는다.

이 규칙은 테스트가 직접 거는 타이머만 본다. 소스의 디바운스나 라이브러리 지연을 `findBy`, `waitFor` 가 실제 시간으로 기다리는 경우는 코드 모양으로 알 수 없어 잡지 못한다.

### 테스트 러너

vitest 와 jest 를 함께 본다. `expect` 는 전역이거나 `vitest`, `@jest/globals` 에서 가져온 것만 단언으로 친다. 목 함수는 `vi.fn` 과 `jest.fn` 을 알아본다. 모듈 목은 `vi` 나 `jest` 의 `mock`, `doMock`, `unstable_mockModule` 호출을 알아보고, 첫 인자가 문자열이거나 `import('...')` 일 때만 대상 모듈을 안다.

## 기준선

지문은 `[파일, 규칙, 대상]` 이고 줄번호를 넣지 않는다. 대상은 테스트 제목 경로(`describe > it`), import 대상, 문구 중 하나다. 같은 지문은 개수까지 비교한다. 그래서 위에 줄이 추가되어도 기준선이 흔들리지 않는다. 대신 테스트 제목을 바꾸거나 파일을 옮기면 기준선에 있던 진단이 신규로 잡힌다. 그 테스트는 원래 고칠 대상이므로 그때 고치면 된다.

`inert-test` 는 소스의 선언에 따라 판정이 달라지므로 테스트를 건드리지 않고 소스만 고쳐도 걸릴 수 있다. 계산하던 값을 리터럴 상수로 바꾸면 그 값을 확인하던 테스트가 재진술이 된다. 이 경우에도 테스트를 지우는 것이 맞다.

## 대형 저장소

엔진은 파싱한 파일을 끝까지 캐시한다. 테스트 파일 1만 3천 개 규모에서 최대 메모리가 4.3GB 안팎으로, Node 의 기본 힙 한도에 가깝다. 그보다 큰 저장소에서 `JavaScript heap out of memory` 가 나면 힙을 늘려 실행한다.

```sh
NODE_OPTIONS=--max-old-space-size=8192 tqlint check
```

## 구조

| 파일                              | 역할                                                     |
| --------------------------------- | -------------------------------------------------------- |
| `src/cli.mjs`                     | 명령, 파일 열거, 출력                                    |
| `src/config.mjs`                  | 설정 파일과 문구 카탈로그 읽기                           |
| `src/resolver.mjs`                | tsconfig 를 따르는 import 해석                           |
| `src/baseline.mjs`                | 지문과 기준선 대조                                       |
| `src/messages.mjs`                | 진단 문구                                                |
| `src/engine/value-rules.mjs`      | 규칙 여섯 개. 진단에는 `rule`, `kind` 같은 코드만 담는다 |
| `src/engine/static-evaluator.mjs` | 식을 실행 없이 실제 값으로 계산한다                      |
| `src/engine/static-values.mjs`    | 계산한 값으로 매처가 성립하는지 비교한다                 |
| `src/engine/render-results.mjs`   | 렌더 결과 추적                                           |
| `src/engine/test-runner.mjs`      | vitest 와 jest 를 알아보는 기준                          |

엔진(`src/engine`)은 저장소 경로를 모른다. 파일 읽기와 import 해석은 `createProject(host, options)` 의 `host` 로 받고, 진단 문구는 `src/messages.mjs` 가 붙인다.

파서로 `@typescript/typescript6` 을 쓴다. TypeScript 7 패키지에는 `createSourceFile`, `resolveModuleName` 같은 JS API 가 없다. 그래서 검사 대상 저장소가 어떤 TypeScript 를 쓰든 이 도구는 6 의 API 를 직접 의존한다.

## 정확도

엔진은 테스트 파일 1만 3천 개 규모의 저장소에서 쓰던 게이트에서 옮겼다. 그 저장소에서 저가치 테스트를 정리하기 전의 트리에 이 CLI 를 돌리면 진단 8,026건이 나오고, 원래 게이트의 결과와 위치, 규칙, 대상까지 모두 같다(`i18n.match` 로 한글 문구만 카탈로그로 쓸 때).

판정이 바뀌면 안 되는 변경을 할 때도 같은 방법으로 확인한다. 변경 전후로 같은 트리를 `scan --json` 해서 결과가 같은지 비교한다.

## 개발

```sh
pnpm install
pnpm check   # oxlint, oxfmt 검사, vitest
```

`test/` 는 규칙마다 걸리는 경우와 걸리지 않는 경우를 짝으로 고정한다. 걸리지 않아야 하는 경우를 걸려야 하는 경우만큼 적는 것이 이 도구의 테스트 원칙이다.
