# test-quality-lint (tqlint)

[English](README.md) | 한국어

회귀를 잡지 못하는 테스트를 찾는 CLI.

[![npm](https://img.shields.io/npm/v/test-quality-lint?style=flat&color=black)](https://www.npmjs.com/package/test-quality-lint)
[![downloads](https://img.shields.io/npm/dw/test-quality-lint?style=flat&color=black)](https://www.npmjs.com/package/test-quality-lint)
[![license](https://img.shields.io/badge/license-MIT-black?style=flat)](./LICENSE)

## 왜 필요한가

AI 가 테스트를 대량으로 작성하면서, 아무것도 검증하지 않는 테스트가 늘어난다.

이런 테스트도 CI 에서 매번 돌고, AI 가 매번 읽고 고친다. CI 시간과 AI 비용이 늘고, 유지보수가 힘들어진다.

tqlint 는 이런 테스트를 찾아 CI 에서 막는다.

## 잡는 테스트

| 규칙 | 대상 | 예시 |
| --- | --- | --- |
| `inert-test` | 소스 코드를 실행하지 않는 테스트 | `expect(COLUMNS[0].key).toBe('name')` |
| `vacuous-assertion` | 항상 참인 assertion | `expect(true).toBe(true)` |
| `duplicate-test` | 본문이 같은 테스트 | 제목만 다른 `it` 두 개 |
| `source-text-read` | 소스 파일을 텍스트로 읽는 테스트 | `import src from './a.ts?raw'` |
| `i18n-literal-assertion` | 번역 문장을 그대로 쓴 assertion | `getByText('저장되었습니다')` |
| `real-time-wait` | 실제 시간을 기다리는 테스트 | `await new Promise((r) => setTimeout(r, 500))` |

확실한 경우만 잡는다. 판단할 수 없으면 통과시킨다.

## 설치

Node 22.14 이상.

```sh
npm install -D test-quality-lint
```

## 사용법

```sh
tqlint check          # baseline 에 없는 finding 이 있으면 실패
tqlint write          # 현재 finding 으로 baseline 을 갱신
tqlint scan [경로...] # 모든 finding 출력
tqlint scan --json
```

1. `tqlint write` 로 baseline 을 만들어 커밋한다.
2. CI 에서 `tqlint check` 를 돌린다. 새로 추가된 문제 테스트만 막는다.
3. 기존 finding 을 고치면 `tqlint write` 로 baseline 을 줄인다.

exit code: `0` 통과, `1` 새 finding, `2` 실행 오류.

## 설정

`tqlint.config.json` (선택, 모든 키 생략 가능)

```json
{
  "include": ["src/**/*.test.ts"],
  "exclude": ["**/node_modules"],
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
| `include` | `*.test.*`, `*.spec.*` | 검사할 파일 |
| `exclude` | `node_modules`, `dist`, `build`, `coverage` | 제외할 파일 |
| `baseline` | `tqlint-baseline.json` | baseline 파일 경로 |
| `tsconfig` | `tsconfig.json` | import 경로 해석용 |
| `rules` | 전체 | 켤 규칙 |
| `fixtureModulePattern` | `fixtures`, `mocks` 등 | fixture 모듈 경로 정규식 |
| `globModules` | `fast-glob`, `glob`, `tinyglobby` | 파일 탐색 모듈 |
| `i18n` | 없음 | 번역 파일. 없으면 `i18n-literal-assertion` 꺼짐 |

다른 경로의 설정 파일은 `--config <경로>` 로 지정한다.

## 참고

- vitest, jest 를 지원한다.
- 테스트 러너 전용 alias 는 해석하지 못한다. tsconfig `paths` 에도 적어 두면 더 많이 잡는다.
- 테스트 제목을 바꾸거나 파일을 옮기면 기존 finding 이 새 finding 으로 잡힌다.
- 큰 저장소에서 메모리가 부족하면 `NODE_OPTIONS=--max-old-space-size=8192 tqlint check`.

## 개발

```sh
pnpm install
pnpm check
```

## License

MIT
