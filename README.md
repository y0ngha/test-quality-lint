# test-quality-lint (tqlint)

회귀를 잡지 못하는 테스트를 찾는 CLI다.

## 왜 만들었나

AI 가 테스트 코드를 무분별하게 작성하면서 테스트가 비대해지고, 쓸모없는 테스트가 늘어난다.

쓸모없는 테스트도 CI 에서 매번 돈다. CI 시간이 늘고, 그 테스트를 읽고 고치는 데 AI 자원과 시간이 든다.

결국 코드베이스가 무거워지고 CI 유지보수가 힘들어진다.

tqlint 는 소스가 잘못 바뀌어도 계속 통과하는 테스트를 찾아낸다. 지우거나 고칠 테스트를 CI 에서 막고, 새로 들어오는 것을 막는 것이 목표다.

## 무엇을 잡나

| 규칙 | 대상 |
| --- | --- |
| `inert-test` | 실제 코드를 실행하지 않는 테스트 |
| `vacuous-assertion` | 항상 참인 assertion |
| `duplicate-test` | 본문이 같은 중복 테스트 |
| `source-text-read` | 저장소 파일을 텍스트로 읽는 테스트 |
| `i18n-literal-assertion` | 번역 문장을 그대로 assertion 하는 테스트 |
| `real-time-wait` | 타이머로 실제 시간을 기다리는 테스트 |

원칙은 "증명하지 못하면 통과"다. 걸린 테스트는 지우거나 고쳐야 하므로 false positive 가 없어야 한다.

그래서 추측하지 않고 계산한다. 테스트가 import 한 값을 소스의 리터럴 선언까지 따라가 실제 값을 만들고, 그 값만으로 assertion 이 성립하는지 확인한다. 계산하지 못한 값이 섞인 assertion 은 판정하지 않는다.

타입 검사 없이 파싱만 한다. 테스트 파일 1만 3천 개 저장소를 20초 안팎에 검사한다.

## 설치와 실행

Node 22.14 이상이 필요하다.

```sh
npm install -D test-quality-lint
```

명령 이름은 `tqlint` 이고, `test-quality-lint` 로도 실행할 수 있다. 작업 디렉터리를 저장소 루트로 보고, 모든 경로를 그 기준으로 해석한다.

```sh
tqlint check             # baseline 에 없는 finding 이 있으면 exit 1
tqlint write             # baseline 을 현재 finding 으로 다시 쓴다
tqlint scan [경로...]    # baseline 과 무관하게 모든 finding 을 보여 준다
tqlint scan --json       # finding 을 JSON 배열로 출력한다
tqlint --help
```

exit code 는 0(통과), 1(`check` 에서 새 finding 발견), 2(설정 오류, baseline 누락 등 실행 오류)다.

도입할 때는 `write` 로 baseline 을 만들어 커밋하고, CI 에서 `check` 를 돌린다.

finding 을 고치면 `check` 가 해소된 건수를 알려 준다. 그때 `write` 로 baseline 을 줄인다.

CI 를 통과시키려고 `write` 를 돌리면 안 된다.

## 설정

작업 디렉터리의 `tqlint.config.json` 을 읽는다. 다른 위치의 파일은 `--config <경로>` 로 지정하고, 지정한 파일이 없으면 exit 2 로 끝난다.

모든 키는 생략할 수 있다. 모르는 키는 오타로 보고 거부한다.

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
| `exclude` | `node_modules`, `dist`, `build`, `coverage`, `.git` | 제외할 경로 glob |
| `baseline` | `tqlint-baseline.json` | baseline 파일 |
| `tsconfig` | `tsconfig.json` | import 해석에 쓸 tsconfig |
| `rules` | 전체 | 켤 규칙 |
| `fixtureModulePattern` | `fixtures`, `mocks`, `test-utils`, `factory` 등 | fixture 모듈 경로 정규식 |
| `globModules` | `fast-glob`, `glob`, `tinyglobby` | 파일을 열거하는 모듈 |
| `i18n` | 없음 | i18n 메시지 파일. 없으면 `i18n-literal-assertion` 이 꺼진다 |

### import 해석

TypeScript 의 모듈 해석을 그대로 쓰므로 `extends`, `paths`, `baseUrl` 을 따른다. `moduleResolution` 이 없으면 `Bundler` 로 해석한다.

`tsconfig.json` 이 없으면 상대 경로만 해석한다. 설정에 직접 지정한 tsconfig 가 없으면 오류다.

node_modules 패키지와 테스트 러너 전용 alias(vitest 의 `alias` 등)는 해석하지 않는다. 해석하지 못한 import 는 알 수 없는 값으로 두므로, finding 을 놓칠 뿐 false positive 는 생기지 않는다.

alias 를 tsconfig 의 `paths` 에도 적으면 더 많이 판정한다.

### 규칙 끄기

`rules` 에 없는 규칙은 판정하지 않는다. 모르는 규칙 이름은 exit 2 로 끝난다.

`inert-test` 를 꺼도 그 블록은 `vacuous-assertion` 으로 넘어가지 않는다. 고칠 테스트가 아니라 지울 테스트이기 때문이다.

CLI, 빌드 도구처럼 fixture 파일을 직접 읽는 게 정상인 저장소에서는 `source-text-read` 를 끈다.

### fixture 경로

`fixtureModulePattern` 은 대소문자를 구분하지 않는 정규식이다. 테스트가 여기에 맞는 모듈을 import 하면, 그 모듈의 문자열은 테스트 데이터로 본다. `i18n-literal-assertion` 이 이 정보를 쓴다.

### i18n 메시지 파일

`i18n.file` 은 JSON 이고, 중첩 객체와 배열 안의 문자열을 모두 메시지로 본다. `locale` 을 주면 그 키 아래만 읽고, 키가 없으면 오류다.

`minLength`(기본 4)보다 짧거나 `match` 정규식에 맞지 않는 메시지는 뺀다. 짧은 단어와 고유명사는 fixture 값과 우연히 겹치기 쉽다. 한국어 메시지에 섞인 `Linux` 같은 단어는 `"match": "[가-힣]"` 으로 거른다.

## 규칙

### inert-test: 실제 코드를 실행하지 않는 테스트

두 조건을 모두 증명해야 잡는다.

1. 블록이 `expect` 문, 값 선언, 블록에서 만든 `vi.fn()`/`jest.fn()` 의 호출과 설정으로만 이뤄져 있다.
2. 모든 assertion 이 소스 리터럴만으로 성립한다.

import 는 re-export, namespace, enum, spread, JSON 까지 따라가 리터럴이면 값을 만든다. 함수 호출, getter, 환경 변수, 리터럴에 없는 키는 알 수 없는 값으로 둔다.

그래서 소스가 선언 뒤에 값을 `push` 하거나 module mock 이 끼어들면 계산이 어긋나 판정하지 않는다.

잡는 유형은 네 가지다.

- 재진술: import 한 상수를 테스트에 다시 적어 비교한다. `expect(COLUMNS[0].key).toBe('name')`
- 정의 확인: 정의됐는지만 본다. `expect(fn).toBeDefined()`
- 동어반복: 테스트에 적은 값끼리 비교한다. `expect(!!0).toBe(false)`
- 자기 mock: 블록에서 만든 mock 을 직접 부르고 그 mock 만 확인한다.

잡지 않는 것:

- `not.toBe`, 대소 비교, 정규식, `'key' in X` 같은 제약. 상수가 금지된 값이 되는 걸 막는 가드일 수 있다.
- import 한 값끼리의 비교. 두 소스가 어긋나지 않는지 보는 검사다.
- 타입을 붙인 지역 값, 타입 인자를 준 assertion. 컴파일 타임 검사다.
- 블록 밖에서 선언한 이름. 훅이 바꿨을 수 있다.
- 커스텀 matcher, 스냅샷.

### vacuous-assertion: 항상 참인 assertion

코드를 실행하는 블록 안에서 assertion 하나를 잡는다. 테스트는 두고 그 assertion 만 고치면 된다.

- 양쪽이 같은 식: `expect(key).toBe(key)`
- 리터럴끼리 비교: `expect(true).toBe(true)`
- 항상 존재하는 render 결과 확인: `expect(container).toBeInTheDocument()`

식에 함수 호출이 있으면 잡지 않는다. 두 번 호출한 결과가 같은지 보는 테스트일 수 있다. `@ts-expect-error` 로 타입을 확인하는 블록의 자리 채우기 assertion 도 잡지 않는다.

render 결과는 `@testing-library/react` 의 `render`/`renderHook` 에서 온 것만 인정한다. 이름을 바꾼 import, namespace(`rtl.render`), re-export, 결과를 그대로 반환하는 wrapper 함수를 4단계까지 따라간다.

`container`, `baseElement` 옵션을 넘기거나 옵션을 정적으로 알 수 없으면 판정하지 않는다.

다음 경우도 판정하지 않는다.

- 라이브러리나 render wrapper 모듈을 mock 한 파일(`vi.mock`, `vi.doMock`, `jest.mock`)
- async wrapper
- render 결과의 키를 덮어쓰는 wrapper
- render 하지 않는 return 이 섞인 wrapper

### duplicate-test: 같은 scope 의 본문 중복

같은 lexical scope 에서 제목을 뺀 토큰이 같은 테스트를 두 번째부터 잡는다. modifier, `each` 테이블, 콜백, timeout, 옵션 인자까지 비교한다.

주석과 줄바꿈은 무시하고, 문자열 안의 공백은 구분한다.

`forEach` 콜백, 반복문, 헬퍼 함수 안의 테스트는 서로 다른 값을 쓰므로 다른 scope 로 본다. 제목에 반복 호출을 뜻하는 말(`again`, `twice`, `다시`, `두 번`)이 있으면 잡지 않는다.

### source-text-read: 저장소 파일을 텍스트로 읽는 테스트

소스 파일을 `?raw` 로 import 하거나, `fs`/glob 모듈로 파일을 읽기만 하는 테스트를 잡는다.

파일을 쓰는 테스트, type-only import, mock 한 `fs`, fixture(`.svg`, `.md` 등)의 `?raw` 는 잡지 않는다.

### i18n-literal-assertion: 번역 문장을 그대로 assertion

i18n 메시지와 똑같은 문자열을 Testing Library 쿼리나 `toHaveTextContent`, `toHaveAccessibleName`, `toHaveAccessibleDescription` 에 쓴 곳을 잡는다. 문구가 바뀌면 깨지는 테스트다. 메시지 id 로 assertion 하면 된다.

테스트가 넣은 데이터는 잡지 않는다. 같은 문장이 파일의 다른 문자열, JSX 텍스트, 템플릿, 쪼개서 이어 붙인 형태, `fixtureModulePattern` 모듈에 있으면 데이터로 본다.

`toBe` 같은 값 비교와, 파일에서 직접 정의한 같은 이름의 함수는 보지 않는다.

### real-time-wait: 타이머로 실제 시간을 기다리는 테스트

`new Promise((resolve) => setTimeout(resolve, N))` 처럼 타이머로 resolve 하는 Promise 를 잡는다. 테스트 본문, 훅, 헬퍼(`const sleep = (ms) => ...`) 어디서든 Promise 를 만든 위치에서 잡는다.

- `sleep`: 지연이 0보다 크거나 변수다. 테스트가 느려지고 부하에 따라 flaky 해진다. `findBy`, `waitFor(조건)` 으로 결과를 기다리거나 fake timer 를 쓴다.
- `tick`: 0ms `setTimeout`, `setImmediate` 로 한 tick 넘긴다. 구현 순서에 기대므로 소스에 비동기 단계가 하나 늘면 깨진다. 결과를 직접 기다린다.

`useFakeTimers` 를 쓰는 파일에서 mock 구현(`vi.fn`, `jest.fn`, `mockImplementation`)이나 `queryFn`, `mutationFn` 안의 지연은 잡지 않는다. fake timer 가 넘기므로 실제로 기다리지 않는다.

`resolve` 를 부르지 않는 타이머, 파일에서 직접 정의한 `setTimeout`, Promise 밖의 타이머도 잡지 않는다.

소스의 debounce 나 라이브러리 지연을 `findBy`, `waitFor` 가 실제 시간으로 기다리는 경우는 잡지 못한다.

### 테스트 러너

vitest 와 jest 를 지원한다.

`expect` 는 전역이거나 `vitest`, `@jest/globals` 에서 import 한 것만 assertion 으로 본다. mock 함수는 `vi.fn`, `jest.fn` 을 인식한다.

module mock 은 `vi`/`jest` 의 `mock`, `doMock`, `unstable_mockModule` 을 인식하고, 첫 인자가 문자열이나 `import('...')` 일 때만 대상 모듈을 안다.

## baseline

fingerprint 는 `[파일, 규칙, 대상]` 이고 줄번호는 넣지 않는다. 대상은 테스트 제목 경로(`describe > it`), import 대상, 메시지 중 하나다. 같은 fingerprint 는 개수까지 비교한다.

그래서 위에 줄이 추가돼도 baseline 이 흔들리지 않는다. 대신 테스트 제목을 바꾸거나 파일을 옮기면 새 finding 으로 잡힌다. 어차피 고칠 테스트이므로 그때 고치면 된다.

`inert-test` 는 소스 선언에 따라 판정이 달라진다. 계산하던 값을 리터럴 상수로 바꾸면 그 값을 확인하던 테스트가 재진술이 된다. 이때도 테스트를 지우면 된다.

## 대형 저장소

파싱한 파일을 끝까지 캐시한다. 테스트 파일 1만 3천 개 기준 최대 메모리가 4.3GB 안팎으로, Node 기본 힙 한도에 가깝다.

`JavaScript heap out of memory` 가 나면 힙을 늘린다.

```sh
NODE_OPTIONS=--max-old-space-size=8192 tqlint check
```

## 구조

| 파일 | 역할 |
| --- | --- |
| `src/cli.mjs` | 명령, 파일 열거, 출력 |
| `src/config.mjs` | 설정 파일, i18n 메시지 파일 읽기 |
| `src/resolver.mjs` | tsconfig 기반 import 해석 |
| `src/baseline.mjs` | fingerprint, baseline 비교 |
| `src/messages.mjs` | finding 메시지 |
| `src/engine/value-rules.mjs` | 규칙 여섯 개. finding 에는 `rule`, `kind` 같은 코드만 담는다 |
| `src/engine/static-evaluator.mjs` | 식을 실행하지 않고 값을 계산한다 |
| `src/engine/static-values.mjs` | 계산한 값으로 matcher 가 성립하는지 비교한다 |
| `src/engine/render-results.mjs` | render 결과 추적 |
| `src/engine/test-runner.mjs` | vitest, jest 인식 |

엔진(`src/engine`)은 저장소 경로를 모른다. 파일 읽기와 import 해석은 `createProject(host, options)` 의 `host` 로 받고, finding 메시지는 `src/messages.mjs` 가 붙인다.

파서는 `@typescript/typescript6` 을 쓴다. TypeScript 7 에는 `createSourceFile`, `resolveModuleName` 같은 JS API 가 없기 때문이다. 검사 대상 저장소의 TypeScript 버전과는 무관하다.

## 개발

```sh
pnpm install
pnpm check   # oxlint, oxfmt 검사, vitest
```

`test/` 는 규칙마다 걸리는 경우와 걸리지 않는 경우를 짝으로 둔다. 걸리지 않아야 하는 경우를 걸려야 하는 경우만큼 적는다.

판정이 바뀌면 안 되는 변경은 변경 전후로 같은 트리를 `scan --json` 해서 결과를 비교한다.
