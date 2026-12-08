# test-quality-lint (tqlint)

English | [한국어](README.ko.md)

A CLI that finds tests that cannot catch regressions.

[![npm](https://img.shields.io/npm/v/test-quality-lint?style=flat&color=black)](https://www.npmjs.com/package/test-quality-lint)
[![downloads](https://img.shields.io/npm/dw/test-quality-lint?style=flat&color=black)](https://www.npmjs.com/package/test-quality-lint)
[![license](https://img.shields.io/badge/license-MIT-black?style=flat)](./LICENSE)

## Why

AI writes tests in bulk, and more and more of them verify nothing.

These tests still run on every CI build, and AI still reads and edits them. CI time and AI cost go up, and maintenance gets harder.

tqlint finds these tests and blocks them in CI.

## What it catches

| Rule | Target | Example |
| --- | --- | --- |
| `inert-test` | Tests that never run source code | `expect(COLUMNS[0].key).toBe('name')` |
| `vacuous-assertion` | Assertions that are always true | `expect(true).toBe(true)` |
| `duplicate-test` | Tests with identical bodies | Two `it` blocks that differ only by title |
| `source-text-read` | Tests that read source files as text | `import src from './a.ts?raw'` |
| `i18n-literal-assertion` | Assertions on translated text | `getByText('Saved successfully')` |
| `real-time-wait` | Tests that wait for real time | `await new Promise((r) => setTimeout(r, 500))` |

It only reports what it can prove. When in doubt, the test passes.

## Install

Requires Node 22.14 or later.

```sh
npm install -D test-quality-lint
```

## Usage

```sh
tqlint check          # fail if there are findings not in the baseline
tqlint write          # update the baseline with current findings
tqlint scan [path...] # print all findings
tqlint scan --json
```

1. Run `tqlint write` to create a baseline and commit it.
2. Run `tqlint check` in CI. Only newly added problem tests are blocked.
3. When you fix existing findings, run `tqlint write` to shrink the baseline.

Exit codes: `0` pass, `1` new findings, `2` run error.

## Configuration

`tqlint.config.json` (optional, every key can be omitted)

```json
{
  "include": ["src/**/*.test.ts"],
  "exclude": ["**/node_modules"],
  "baseline": "tqlint-baseline.json",
  "tsconfig": "tsconfig.json",
  "rules": ["inert-test", "vacuous-assertion", "duplicate-test", "source-text-read", "i18n-literal-assertion", "real-time-wait"],
  "fixtureModulePattern": "(?:^|/)(?:__fixtures__|__mocks__|fixtures?|mocks?)/",
  "globModules": ["fast-glob", "glob", "tinyglobby"],
  "i18n": { "file": "locales/en.json", "locale": "en", "minLength": 4 }
}
```

| Key | Default | Description |
| --- | --- | --- |
| `include` | `*.test.*`, `*.spec.*` | Files to check |
| `exclude` | `node_modules`, `dist`, `build`, `coverage` | Files to skip |
| `baseline` | `tqlint-baseline.json` | Baseline file path |
| `tsconfig` | `tsconfig.json` | Used to resolve import paths |
| `rules` | All | Rules to enable |
| `fixtureModulePattern` | `fixtures`, `mocks`, etc. | Regex for fixture module paths |
| `globModules` | `fast-glob`, `glob`, `tinyglobby` | File globbing modules |
| `i18n` | None | Translation file. Without it, `i18n-literal-assertion` is off |

Use `--config <path>` for a config file elsewhere.

## Notes

- Supports vitest and jest.
- Aliases defined only in the test runner config are not resolved. Add them to tsconfig `paths` to catch more.
- Renaming a test or moving a file turns its existing finding into a new one.
- If a large repository runs out of memory, use `NODE_OPTIONS=--max-old-space-size=8192 tqlint check`.

## Development

```sh
pnpm install
pnpm check
```

## License

MIT
