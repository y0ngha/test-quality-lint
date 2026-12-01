/**
 * 규칙마다 "걸린다"와 "안 걸린다"를 짝으로 고정한다.
 *
 * 이 게이트는 걸린 테스트를 지우라고 말하므로 오탐이 곧 사고다. 그래서 안 걸려야 하는 경우를
 * 걸려야 하는 경우만큼 적는다. 안 걸리는 쪽은 두 곳에서 왔다. 실제로 지우면 안 된다고 확인됐던
 * 유형(계산값 확인, 훅이 바꾼 값, 두 원본의 일치 검사, 값에 거는 제약, 타입 검사용 값)과,
 * 규칙을 깨려고 가설 140여 개를 돌려 찾은 반례(다른 곳에서 값을 바꾼다, 펼침이 가린다,
 * vi.mock 이 끼어든다, 클로저가 다르다)다.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createProject, RULES } from '../src/engine/value-rules.mjs';

const SHEET = ['저장하지 않은 변경이 있습니다', '프로젝트를 선택하세요'];

/** 메모리 안의 파일 묶음으로 프로젝트를 만든다 */
const createMemoryProject = (files: Record<string, string>, options: Record<string, unknown> = {}) =>
  createProject(
    {
      readFile: (filePath: string) => files[filePath] ?? null,
      resolveModule: (importerPath: string, specifier: string) => {
        const bare = specifier.replace(/\?.*$/u, '');
        if (!bare.startsWith('.')) {
          return null;
        }
        const base = path.posix.join(path.posix.dirname(importerPath), bare);
        return [base, `${base}.ts`, `${base}.tsx`].find((candidate) => candidate in files) ?? null;
      },
    },
    { i18nMessages: new Set(SHEET), ...options },
  );

/** 메모리 안의 파일 묶음으로 테스트 파일 하나를 분석한다 */
const analyze = (files: Record<string, string>, target = 'src/a.test.ts', options: Record<string, unknown> = {}) =>
  createMemoryProject(files, options)
    .analyzeTestFile(target)
    .map((finding: { rule: string; kind?: string; subject: string }) => ({
      rule: finding.rule,
      kind: finding.kind,
      subject: finding.subject,
    }));

/** 소스 하나와 테스트 본문으로 이뤄진 가장 흔한 모양 */
const analyzeBody = (source: string, body: string, imports = "import { X } from './x';") =>
  analyze({ 'src/x.ts': source, 'src/a.test.ts': `${imports}\n${body}` });

const inert = (kind: string, subject = 't') => [{ rule: 'inert-test', kind, subject }];

describe('inert-test: 상수 재진술', () => {
  it('import 한 리터럴 상수를 적어 둔 값과 비교하면 잡는다', () => {
    const source = "export const X = { a: 1, list: ['p', 'q'] };";
    const body =
      "it('t', () => { expect(X.a).toBe(1); expect(X.list).toHaveLength(2); expect(X.list).toContain('p'); });";
    expect(analyzeBody(source, body)).toEqual(inert('restatement'));
  });

  it('블록 안 별칭과 Object.keys 를 거쳐도 잡는다', () => {
    const source = 'export const X = { widgets: { a: { id: 1 } } };';
    const body =
      "it('t', () => { const w = X.widgets['a']; expect(w.id).toBe(1); expect(Object.keys(X.widgets)).toHaveLength(1); });";
    expect(analyzeBody(source, body)).toEqual(inert('restatement'));
  });

  it('재수출, 네임스페이스, enum, 펼침을 따라간다', () => {
    const files = {
      'src/base.ts': "export const BASE = { a: 'x' };\nexport enum Kind { One = 'one' }",
      'src/x.ts': "import { BASE } from './base';\nexport { Kind } from './base';\nexport const X = { ...BASE, b: 2 };",
      'src/a.test.ts': [
        "import * as all from './x';",
        "import { Kind } from './x';",
        "it('t', () => { expect(all.X.a).toBe('x'); expect(all.X.b).toBe(2); expect(Kind.One).toBe('one'); });",
      ].join('\n'),
    };
    expect(analyze(files)).toEqual(inert('restatement'));
  });

  it('타입만 확인하거나 비어 있지 않다는 것만 봐도 잡는다', () => {
    const body = "it('t', () => { expect(typeof X).toBe('string'); expect(X.length).toBeGreaterThan(0); });";
    expect(analyzeBody("export const X = 'SELECT 1';", body)).toEqual(inert('restatement'));
  });

  it.each([
    ['계산해서 만든 값', 'export const X = build();\nfunction build() { return { a: 1 }; }', 'expect(X.a).toBe(1);'],
    ['리터럴에 없는 키(다른 곳에서 채운다)', 'export const X = { a: 1 };', 'expect(X.b).toBeDefined();'],
    ['적힌 값과 다른 기대값(누군가 바꾼다)', 'export const X = { count: 0 };', 'expect(X.count).toBe(1);'],
    ['getter 가 있는 객체', 'export const X = { get a() { return now(); } };', 'expect(X.a).toBe(1);'],
    ['환경에 따라 달라지는 값', "export const X = process.env.NODE_ENV === 'test';", 'expect(X).toBe(true);'],
    ['let 으로 내보낸 값', 'export let X = 1;', 'expect(X).toBe(1);'],
  ])('%s 은 잡지 않는다', (_name, source, assertion) => {
    expect(analyzeBody(source, `it('t', () => { ${assertion} });`)).toEqual([]);
  });

  it.each([
    ['부정', "expect(X.a).not.toBe('role');"],
    ['대소 비교', 'expect(X.ratio).toBeGreaterThan(0); expect(X.ratio).toBeLessThan(1);'],
    ['정규식', 'expect(X.a).toMatch(/^[a-z]+$/);'],
    ['키가 없어야 한다는 제약', "expect('accessor' in X).toBe(false);"],
    ['두 원본의 일치', 'expect(X.a).toBe(Y.a);'],
    ['사용자 정의 매처', 'expect(X.a).toBeValidId();'],
  ])('값에 거는 제약(%s)은 잡지 않는다', (_name, assertion) => {
    const files = {
      'src/x.ts': "export const X = { a: 'id', ratio: 0.5 };",
      'src/y.ts': "export const Y = { a: 'id' };",
      'src/a.test.ts': `import { X } from './x';\nimport { Y } from './y';\nit('t', () => { ${assertion} });`,
    };
    expect(analyze(files)).toEqual([]);
  });

  it.each([
    [
      '소스가 선언 뒤에 값을 바꾼다',
      "export const X = { list: ['a'] };\nX.list.push('b');",
      "expect(X.list).toEqual(['a', 'b']);",
    ],
    [
      '바꾼 결과의 개수를 본다',
      "export const X = { list: ['a'] };\nX.list.push('b');",
      'expect(X.list).toHaveLength(2);',
    ],
    [
      '펼친 객체의 계산값이 앞 속성을 덮는다',
      'const O = { a: now() };\nexport const X = { a: 1, ...O };',
      'expect(X.a).toBe(1);',
    ],
    [
      '구조 분해로 이름을 바꿔 계산값을 내보낸다',
      'const SRC = { a: 1, b: now() };\nconst { b: a } = SRC;\nexport const X = { a };',
      'expect(X.a).toBe(1);',
    ],
    [
      '객체를 문자열에 끼워 toString 을 돌린다',
      'export const X = { toString() { return run(); } };',
      'expect(`${X}`).toBe("1");',
    ],
    ['프로토타입에서 오는 이름을 읽는다', 'export const X = { a: 1 };', 'expect(X.toString).toBeDefined();'],
    ['리터럴에 없는 키가 없다는 것을 확인한다', 'export const X = { a: 1 };', 'expect(X.b).toBeUndefined();'],
  ])('리터럴만으로 성립을 증명할 수 없으면(%s) 잡지 않는다', (_name, source, assertion) => {
    expect(analyzeBody(source, `it('t', () => { ${assertion} });`)).toEqual([]);
  });

  it('vi.mock 한 의존성이 흘러든 값을 확인하면 잡지 않는다', () => {
    const files = {
      'src/dep.ts': "export const LIST = ['real'];",
      'src/x.ts': "import { LIST } from './dep';\nexport const X = { items: LIST };",
      'src/a.test.ts': [
        "import { X } from './x';",
        "vi.mock('./dep', () => ({ LIST: ['mock'] }));",
        "it('t', () => { expect(X.items).toEqual(['mock']); });",
      ].join('\n'),
    };
    expect(analyze(files)).toEqual([]);
  });

  it('타입 인자나 계산하는 실패 메시지가 붙은 단언은 잡지 않는다', () => {
    const source = 'export const X = { a: 1 };';
    expect(analyzeBody(source, "it('t', () => { expect<Shape>(X).toEqual({ a: 1 }); });")).toEqual([]);
    expect(analyzeBody(source, "it('t', () => { expect(X.a, describeCase(1)).toBe(1); });")).toEqual([]);
    expect(analyzeBody(source, "it('t', () => { expect(X.a, '설명').toBe(1); });")).toEqual(inert('restatement'));
  });

  it('JSON 과 숫자 enum 의 실제 키를 계산한다', () => {
    const files = {
      'src/x.json': '{ "widgets": { "a": { "id": 1 } } }',
      'src/e.ts': 'export enum Level { Low, High }',
      'src/a.test.ts': [
        "import preset from './x.json';",
        "import { Level } from './e';",
        "it('t', () => { expect(preset.widgets.a.id).toBe(1); expect(Object.keys(Level)).toHaveLength(4); });",
        "it('u', () => { expect(Object.keys(Level)).toHaveLength(2); });",
      ].join('\n'),
    };
    expect(analyze(files)).toEqual(inert('restatement'));
  });

  it('훅이나 describe 본문에서 건드린 값은 잡지 않는다', () => {
    const source = 'export const X = { a: 1 };';
    const hook = "beforeEach(() => { apply(X); });\nit('t', () => { expect(X.a).toBe(1); });";
    const each = "describe.each(Object.keys(X))('%s', () => {});\nit('t', () => { expect(X.a).toBe(1); });";
    expect(analyzeBody(source, hook)).toEqual([]);
    expect(analyzeBody(source, each)).toEqual([]);
  });

  it('테스트 대상을 실행하는 문장이 하나라도 있으면 잡지 않는다', () => {
    const source = 'export const X = { a: 1 };\nexport const run = () => 1;';
    const imports = "import { X, run } from './x';";
    expect(analyzeBody(source, "it('t', () => { run(); expect(X.a).toBe(1); });", imports)).toEqual([]);
    expect(analyzeBody(source, "it('t', () => { expect(run()).toBe(1); expect(X.a).toBe(1); });", imports)).toEqual([]);
    expect(analyzeBody(source, "it('t', () => { if (X.a) { expect(X.a).toBe(1); } });", imports)).toEqual([]);
  });

  it('해석하지 못한 import 와 it.each 인자는 잡지 않는다', () => {
    const external = "import { X } from 'some-package';\nit('t', () => { expect(X.a).toBe(1); });";
    const each = "it.each([[1, 1]])('t', (a, b) => { expect(a).toBe(b); });";
    expect(analyze({ 'src/a.test.ts': external })).toEqual([]);
    expect(analyze({ 'src/a.test.ts': each })).toEqual([]);
  });

  it('건너뛴 테스트는 보지 않는다(다른 린트 규칙의 몫이다)', () => {
    const body =
      "it.skip('t', () => { expect(X.a).toBe(1); });\ndescribe.skip('s', () => { it('u', () => { expect(X.a).toBe(1); }); });";
    expect(analyzeBody('export const X = { a: 1 };', body)).toEqual([]);
  });
});

describe('inert-test: 정의 여부', () => {
  const source = 'export function run() { return 1; }\nexport class Box {}\nexport const arrow = () => 1;';
  const imports = "import { run, Box, arrow } from './x';";

  it('함수, 클래스가 정의됐는지만 보면 잡는다', () => {
    const body =
      "it('t', () => { expect(run).toBeDefined(); expect(typeof Box).toBe('function'); expect(arrow).toBeInstanceOf(Function); expect(run).not.toBeUndefined(); });";
    expect(analyzeBody(source, body, imports)).toEqual(inert('existence'));
  });

  it('함수를 부르거나 매처가 부를 수 있으면 잡지 않는다', () => {
    expect(analyzeBody(source, "it('t', () => { expect(run()).toBeDefined(); });", imports)).toEqual([]);
    expect(analyzeBody(source, "it('t', () => { expect(run).not.toThrow(); });", imports)).toEqual([]);
    expect(analyzeBody(source, "it('t', () => { expect(() => run()).toBeDefined(); });", imports)).toEqual([]);
    expect(analyzeBody(source, "it('t', () => { expect(run.length).toBe(0); });", imports)).toEqual([]);
  });
});

describe('inert-test: 동어반복', () => {
  it('테스트에 적은 값끼리 비교하면 잡는다', () => {
    const literal = "it('t', () => { expect(!!0).toBe(false); });";
    const local =
      "it('t', () => { const depth = 0; const type = depth === 0 ? 'MENU' : 'PRESET'; expect(type).toBe('MENU'); });";
    expect(analyze({ 'src/a.test.ts': literal })).toEqual(inert('tautology'));
    expect(analyze({ 'src/a.test.ts': local })).toEqual(inert('tautology'));
  });

  it('타입을 붙인 값은 컴파일 시점 검사라 잡지 않는다', () => {
    const annotated = "it('t', () => { const props: Props = { id: 'a' }; expect(props.id).toBe('a'); });";
    const satisfied = "it('t', () => { const props = { id: 'a' } satisfies Props; expect(props.id).toBe('a'); });";
    const asserted = "it('t', () => { expect(({ id: 'a' } as Props).id).toBe('a'); });";
    for (const body of [annotated, satisfied, asserted]) {
      expect(analyze({ 'src/a.test.ts': `type Props = { id: string };\n${body}` })).toEqual([]);
    }
  });

  it('블록 밖에서 선언한 객체는 공유 상태일 수 있어 잡지 않는다', () => {
    const shared =
      "const state = { count: 1 };\nit('a', () => { state.count += 1; });\nit('t', () => { expect(state.count).toBe(1); });";
    expect(analyze({ 'src/a.test.ts': shared })).toEqual([]);
  });
});

describe('inert-test: 직접 만든 목', () => {
  it('블록에서 만든 목을 직접 부르고 그 목만 확인하면 잡는다', () => {
    const called = "it('t', () => { const fn = vi.fn(); fn('a'); expect(fn).toHaveBeenCalledWith('a'); });";
    const returned =
      "it('t', async () => { const fn = vi.fn().mockResolvedValue(1); await expect(fn()).resolves.toBe(1); });";
    expect(analyze({ 'src/a.test.ts': called })).toEqual(inert('mock'));
    expect(analyze({ 'src/a.test.ts': returned })).toEqual(inert('mock'));
  });

  it('목을 테스트 대상에 넘기거나 목 구현이 무언가를 부르면 잡지 않는다', () => {
    const passed =
      "import { run } from './x';\nit('t', () => { const fn = vi.fn(); run(fn); expect(fn).toHaveBeenCalled(); });";
    const wrapped =
      "import { run } from './x';\nit('t', () => { const fn = vi.fn(() => run()); fn(); expect(fn).toHaveReturnedWith(1); });";
    const files = { 'src/x.ts': 'export const run = (cb?: () => void) => { cb?.(); return 1; };' };
    expect(analyze({ ...files, 'src/a.test.ts': passed })).toEqual([]);
    expect(analyze({ ...files, 'src/a.test.ts': wrapped })).toEqual([]);
  });

  it('블록 밖에서 만든 목은 테스트 대상에 꽂혀 있을 수 있어 잡지 않는다', () => {
    const outer =
      "const fn = vi.fn();\nvi.mock('./x', () => ({ run: fn }));\nit('t', () => { expect(fn).toHaveBeenCalledTimes(0); });";
    expect(analyze({ 'src/a.test.ts': outer })).toEqual([]);
  });

  it('jest.fn 으로 만든 목도 같다', () => {
    const called = "it('t', () => { const fn = jest.fn(); fn('a'); expect(fn).toHaveBeenCalledWith('a'); });";
    expect(analyze({ 'src/a.test.ts': called })).toEqual(inert('mock'));
  });
});

describe('테스트 러너의 expect', () => {
  const body = "it('t', () => { expect(X.a).toBe(1); });";
  const files = (expectImport: string) => ({
    'src/x.ts': 'export const X = { a: 1 };',
    'src/a.test.ts': `${expectImport}\nimport { X } from './x';\n${body}`,
  });

  it.each([
    ['전역', ''],
    ['vitest', "import { expect, it } from 'vitest';"],
    ['@jest/globals', "import { expect, it } from '@jest/globals';"],
  ])('%s expect 를 판정한다', (_name, expectImport) => {
    expect(analyze(files(expectImport))).toEqual(inert('restatement'));
  });

  it('러너가 아닌 모듈의 expect 는 판정하지 않는다', () => {
    expect(analyze(files("import { expect } from 'chai';"))).toEqual([]);
  });
});

describe('duplicate-test', () => {
  const pair = (first: string, second: string) => `it('a', ${first});\nit('b', ${second});`;

  it('같은 describe 안에서 제목만 다르고 본문이 같으면 뒤의 것을 잡는다', () => {
    const body =
      "describe('s', () => { " +
      pair('() => { expect(run(1)).toBe(2); }', '() => { expect(run(1)).toBe(2); }') +
      ' });';
    expect(analyze({ 'src/a.test.ts': body })).toEqual([{ rule: 'duplicate-test', kind: undefined, subject: 's > b' }]);
  });

  it('주석과 줄바꿈만 다르면 같은 본문이다', () => {
    const body = pair('() => { expect(run(1)).toBe(2); }', '() => {\n  // 설명\n  expect(run(1)).toBe(2);\n}');
    expect(analyze({ 'src/a.test.ts': body })).toHaveLength(1);
  });

  it('문자열 안의 공백이 다르면 다른 테스트다', () => {
    const plain = pair("() => { expect(run('a b')).toBe(1); }", "() => { expect(run('a  b')).toBe(1); }");
    const template = pair('() => { expect(run(`${X}{p}`)).toBe(1); }', '() => { expect(run(`${X} {p}`)).toBe(1); }');
    expect(analyze({ 'src/a.test.ts': plain })).toEqual([]);
    expect(analyze({ 'src/a.test.ts': template })).toEqual([]);
  });

  it('서로 다른 변수를 묶는 자리(forEach, 반복문, 헬퍼 함수)의 같은 본문은 다른 테스트다', () => {
    const body = '() => { expect(run(n)).toBe(1); }';
    const loops = `[1].forEach((n) => { it('a', ${body}); });\n[2].forEach((n) => { it('b', ${body}); });`;
    const helpers = `const first = (n) => { it('a', ${body}); };\nconst second = (n) => { it('b', ${body}); };`;
    const statements = `for (const n of [1]) it('a', ${body});\nfor (const n of [2]) it('b', ${body});`;
    for (const text of [loops, helpers, statements]) {
      expect(analyze({ 'src/a.test.ts': `describe('s', () => { ${text} });` })).toEqual([]);
    }
  });

  it('제한 시간이나 옵션 인자가 다르면 다른 테스트다', () => {
    const body = '() => { expect(run(1)).toBe(2); }';
    const timeouts = `it('fast', ${body}, 10);\nit('slow', ${body}, 10000);`;
    const options = `it('plain', ${body});\nit('retried', { retry: 3 }, ${body});`;
    expect(analyze({ 'src/a.test.ts': timeouts })).toEqual([]);
    expect(analyze({ 'src/a.test.ts': options })).toEqual([]);
  });

  it('제목이 반복 호출을 말하면 같은 본문을 일부러 한 번 더 돌리는 것이라 잡지 않는다', () => {
    const body = '() => { expect(once()).toMatch(/first|again/); }';
    expect(
      analyze({ 'src/a.test.ts': `it('값을 돌려준다', ${body});\nit('다시 불러도 값을 돌려준다', ${body});` }),
    ).toEqual([]);
  });

  it('describe 가 다르거나 each 표가 다르면 다른 테스트다', () => {
    const body = '() => { expect(run(1)).toBe(2); }';
    const suites = `describe('s1', () => { it('a', ${body}); });\ndescribe('s2', () => { it('a', ${body}); });`;
    const tables = `it.each([1])('a %s', ${body});\nit.each([2])('b %s', ${body});`;
    expect(analyze({ 'src/a.test.ts': suites })).toEqual([]);
    expect(analyze({ 'src/a.test.ts': tables })).toEqual([]);
  });
});

describe('real-time-wait', () => {
  const waits = (kind: string, subject = 't') => [{ rule: 'real-time-wait', kind, subject }];
  const onlyWaits = (body: string) =>
    analyze({ 'src/a.test.ts': body }, 'src/a.test.ts', { rules: ['real-time-wait'] });

  it('지연을 두고 Promise 를 타이머로 풀면 sleep 으로 잡는다', () => {
    expect(onlyWaits("it('t', async () => { await new Promise((r) => setTimeout(r, 50)); });")).toEqual(waits('sleep'));
  });

  it('0ms 와 setImmediate, 지연 없는 setTimeout 은 tick 으로 잡는다', () => {
    const body = [
      "it('t', async () => {",
      '  await new Promise((resolve) => setTimeout(resolve, 0));',
      '  await new Promise((resolve) => setImmediate(resolve));',
      '  await new Promise<void>((resolve) => { setTimeout(() => resolve()); });',
      '});',
    ].join('\n');
    expect(onlyWaits(body)).toEqual([...waits('tick'), ...waits('tick'), ...waits('tick')]);
  });

  it('지연이 변수면 값을 몰라도 sleep 으로 잡고, 헬퍼는 선언 이름으로 묶는다', () => {
    const body =
      "const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));\nit('t', async () => { await sleep(10); });";
    expect(onlyWaits(body)).toEqual(waits('sleep', 'sleep'));
  });

  it('beforeEach 안의 대기는 훅 이름으로 묶는다', () => {
    expect(onlyWaits('beforeEach(async () => { await new Promise((r) => setTimeout(r, 0)); });')).toEqual(
      waits('tick', 'beforeEach'),
    );
  });

  it('가짜 타이머를 쓰는 파일의 목 응답 지연은 시계가 넘기므로 잡지 않는다', () => {
    const body = [
      'vi.useFakeTimers();',
      'const fetcher = vi.fn(() => new Promise((r) => setTimeout(r, 200)));',
      'fetcher.mockImplementation(() => new Promise((r) => setTimeout(r, 200)));',
      'const options = { queryFn: () => new Promise((r) => setTimeout(r, 200)) };',
      "it('t', () => {});",
    ].join('\n');
    expect(onlyWaits(body)).toEqual([]);
  });

  it('가짜 타이머가 없으면 목 응답 지연도 실제로 기다리므로 잡는다', () => {
    const body = "const options = { queryFn: () => new Promise((r) => setTimeout(r, 200)) };\nit('t', () => {});";
    expect(onlyWaits(body)).toEqual(waits('sleep', 'options'));
  });

  it('가짜 타이머를 쓰는 파일이어도 테스트 본문의 대기는 잡는다', () => {
    const body = "vi.useFakeTimers();\nit('t', async () => { await new Promise((r) => setTimeout(r, 0)); });";
    expect(onlyWaits(body)).toEqual(waits('tick'));
  });

  it('resolve 를 부르지 않는 타이머, 지역에서 정의한 setTimeout, Promise 밖의 타이머는 잡지 않는다', () => {
    const body = [
      "it('a', async () => { await new Promise((resolve) => { setTimeout(() => console.log('x'), 10); resolve(1); }); });",
      "it('b', async () => { const setTimeout = (fn: () => void) => fn(); await new Promise((r) => setTimeout(r)); });",
      "it('c', () => { setTimeout(() => {}, 10); });",
    ].join('\n');
    expect(onlyWaits(body)).toEqual([]);
  });
});

describe('source-text-read', () => {
  const READ = "\nit('t', () => { expect(readFileSync(target, 'utf8')).toContain('x'); });";
  const reads = (subject: string, kind = 'file-read') => [{ rule: 'source-text-read', kind, subject }];

  it.each([
    [`import { readFileSync } from 'node:fs';${READ}`, 'node:fs'],
    [`import fs from 'fs';\nit('t', () => { expect(fs.readFileSync(target, 'utf8')).toContain('x'); });`, 'fs'],
    [`const { readFile } = require('node:fs/promises');`, 'node:fs/promises'],
    [`const glob = await import('fast-glob');`, 'fast-glob'],
  ])('파일을 읽기만 하는 %s 를 잡는다', (text, subject) => {
    expect(analyze({ 'src/a.test.ts': text })).toEqual(reads(subject));
  });

  it('소스 코드를 ?raw 로 들여오면 잡는다', () => {
    const files = { 'src/x.ts': 'export const X = 1;', 'src/a.test.ts': "import source from './x?raw';" };
    expect(analyze(files)).toEqual(reads('./x?raw', 'raw-import'));
  });

  it('파일을 써서 테스트 대상에 먹이는 테스트는 잡지 않는다', () => {
    const body =
      "import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';\nit('t', () => { const dir = mkdtempSync('x'); writeFileSync(dir, 'a'); expect(run(dir)).toBe(readFileSync(dir, 'utf8')); });";
    expect(analyze({ 'src/a.test.ts': body })).toEqual([]);
  });

  it('타입만 가져오거나, fs 를 목으로 바꾸거나, 픽스처를 ?raw 로 들여오면 잡지 않는다', () => {
    const types =
      "import type { Stats } from 'node:fs';\nimport { type Dirent } from 'fs';\nimport path from 'node:path';";
    const mocked = "vi.mock('fs', async () => ({ ...(await vi.importActual('fs')), readFileSync: vi.fn() }));";
    const fixture = "import icon from './icon.svg?raw';\nit('t', () => { expect(parse(icon)).toBe(1); });";
    expect(analyze({ 'src/a.test.ts': types })).toEqual([]);
    expect(analyze({ 'src/a.test.ts': mocked })).toEqual([]);
    expect(analyze({ 'src/icon.svg': '<svg />', 'src/a.test.ts': fixture })).toEqual([]);
  });

  it.each([
    [`import { readFileSync } from 'node:fs';\nvi.mock('node:fs');${READ}`],
    [`vi.mock(import('node:fs'), () => ({ readFileSync: vi.fn() }));${READ}`],
  ])('목으로 바꾼 fs 를 import 해도 잡지 않는다: %s', (text) => {
    expect(analyze({ 'src/a.test.ts': text })).toEqual([]);
  });
});

describe('문구 시트 import', () => {
  it('시트를 읽는 것만으로는 잡지 않는다(id 가 시트에 있는지 확인하는 테스트가 있다)', () => {
    const files = {
      'src/locales/messages.json': '{ "ko": { "A": "프로젝트를 선택하세요" } }',
      'src/a.test.ts':
        "import data from './locales/messages.json';\nit.each(IDS)('%s', (id) => { expect(data.ko[id]).toBeTruthy(); });",
    };
    expect(analyze(files)).toEqual([]);
  });
});

describe('i18n-literal-assertion', () => {
  const copy = (subject: string) => [{ rule: 'i18n-literal-assertion', kind: undefined, subject }];

  it('시트 문장으로 요소를 찾거나 화면 글자를 단언하면 잡는다', () => {
    const query =
      "it('t', () => { render(<Page />); expect(screen.getByText('프로젝트를 선택하세요')).toBeInTheDocument(); });";
    const role = "it('t', () => { render(<Page />); screen.getByRole('button', { name: '프로젝트를 선택하세요' }); });";
    const content = "it('t', () => { render(<Page />); expect(view()).toHaveTextContent('프로젝트를 선택하세요'); });";
    for (const body of [query, role, content]) {
      expect(analyze({ 'src/a.test.tsx': body }, 'src/a.test.tsx')).toEqual(copy('프로젝트를 선택하세요'));
    }
  });

  it('제목에 같은 문장이 있어도 잡는다', () => {
    const body = "it('프로젝트를 선택하세요 안내를 보여 준다', () => { screen.getByText('프로젝트를 선택하세요'); });";
    expect(analyze({ 'src/a.test.tsx': body }, 'src/a.test.tsx')).toEqual(copy('프로젝트를 선택하세요'));
  });

  it('테스트가 넣은 데이터(JSX 글자, props, 픽스처)면 잡지 않는다', () => {
    const jsx =
      "it('t', () => { render(<Box>프로젝트를 선택하세요</Box>); screen.getByText('프로젝트를 선택하세요'); });";
    const prop =
      "it('t', () => { render(<Box title='프로젝트를 선택하세요' />); screen.getByText('프로젝트를 선택하세요'); });";
    const fixture =
      "const row = { memo: '프로젝트를 선택하세요 (메모)' };\nit('t', () => { render(<Row row={row} />); screen.getByText('프로젝트를 선택하세요'); });";
    for (const body of [jsx, prop, fixture]) {
      expect(analyze({ 'src/a.test.tsx': body }, 'src/a.test.tsx')).toEqual([]);
    }
  });

  it('시트에 없는 한국어와 값 비교는 잡지 않는다', () => {
    const unknown = "it('t', () => { screen.getByText('홍길동'); });";
    const value = "it('t', () => { expect(label(row)).toBe('프로젝트를 선택하세요'); });";
    expect(analyze({ 'src/a.test.tsx': unknown }, 'src/a.test.tsx')).toEqual([]);
    expect(analyze({ 'src/a.test.tsx': value }, 'src/a.test.tsx')).toEqual([]);
  });

  it('화면이 공백을 접어 보여 주는 데이터와 조각내 이어 붙인 데이터는 잡지 않는다', () => {
    const multiline =
      "it('t', () => { render(<p>\n  프로젝트를\n  선택하세요\n</p>); screen.getByText('프로젝트를 선택하세요'); });";
    const joined =
      "it('t', () => { render(<Box label={['프로젝트를', '선택하세요'].join(' ')} />); screen.getByText('프로젝트를 선택하세요'); });";
    for (const body of [multiline, joined]) {
      expect(analyze({ 'src/a.test.tsx': body }, 'src/a.test.tsx')).toEqual([]);
    }
  });

  it('import 한 픽스처 모듈에 있는 문장은 잡지 않는다', () => {
    const files = {
      'src/rowFixtures.ts': "export const ROW = { memo: '프로젝트를 선택하세요' };",
      'src/a.test.tsx':
        "import { ROW } from './rowFixtures';\nit('t', () => { render(<Row row={ROW} />); screen.getByText('프로젝트를 선택하세요'); });",
    };
    expect(analyze(files, 'src/a.test.tsx')).toEqual([]);
  });

  it('파일에서 직접 정의한 같은 이름의 함수는 화면 쿼리가 아니다', () => {
    const body =
      "const getByRole = (roles, name) => roles.find((role) => role.name === name);\nit('t', () => { expect(getByRole(load(), '프로젝트를 선택하세요')).toBeDefined(); });";
    expect(analyze({ 'src/a.test.tsx': body }, 'src/a.test.tsx')).toEqual([]);
  });
});

describe('vacuous-assertion', () => {
  const vacuous = [{ rule: 'vacuous-assertion', kind: 'fixed-value', subject: 't' }];

  it('실행이 있는 블록에서도 항상 참인 단언을 잡는다', () => {
    const literal = "it('t', () => { run(); expect(true).toBe(true); });";
    const self = "it('t', () => { const key = build(); expect(key.list).toBe(key.list); });";
    expect(analyze({ 'src/a.test.ts': literal })).toEqual(vacuous);
    expect(analyze({ 'src/a.test.ts': self })).toEqual(vacuous);
  });

  it('@ts-expect-error 로 타입을 확인하는 테스트의 자리 채우기 단언은 잡지 않는다', () => {
    const body = "it('t', () => {\n  // @ts-expect-error 잘못된 인자\n  run('x');\n  expect(true).toBe(true);\n});";
    expect(analyze({ 'src/a.test.ts': body })).toEqual([]);
  });

  it('양쪽이 같은 글자여도 실행하는 식이면 잡지 않는다(두 번 불러 같은지 본다)', () => {
    const twice = "it('t', () => { expect(build()).toEqual(build()); });";
    const negated = "it('t', () => { const a = build(); expect(a).not.toBe(a); });";
    const failing = "it('t', () => { run(); expect(1).toBe(2); });";
    for (const body of [twice, negated, failing]) {
      expect(analyze({ 'src/a.test.ts': body })).toEqual([]);
    }
  });
});

describe('vacuous-assertion: 늘 존재하는 렌더 결과', () => {
  const RTL = "import { render, renderHook } from '@testing-library/react';";
  const flagged = (count: number) =>
    Array.from({ length: count }, () => ({ rule: 'vacuous-assertion', kind: 'render-result', subject: 't' }));
  const analyzeTest = (body: string, extra: Record<string, string> = {}) =>
    analyze({ ...extra, 'src/a.test.tsx': `${RTL}\n${body}` }, 'src/a.test.tsx');

  it('render 결과와 container, baseElement 의 존재 확인을 잡는다', () => {
    const body =
      "it('t', () => { const { container, baseElement } = render(<A />); const view = render(<B />);" +
      ' expect(container).toBeTruthy(); expect(container).toBeInTheDocument(); expect(baseElement).toBeDefined();' +
      ' expect(view).not.toBeNull(); expect(view.container).not.toBeUndefined(); expect(render(<C />).container).toBeTruthy(); });';
    expect(analyzeTest(body)).toEqual(flagged(6));
  });

  it('별칭, 이름 바꾼 구조 분해, 네임스페이스, renderHook 결과도 잡는다', () => {
    const body =
      "import * as rtl from '@testing-library/react';\n" +
      "import { render as draw } from '@testing-library/react';\n" +
      "it('t', () => { const { container: root } = draw(<A />); const { result } = renderHook(() => use());" +
      ' const { baseElement } = rtl.render(<B />);' +
      ' expect(root).toBeTruthy(); expect(result).toBeDefined(); expect(baseElement).toBeInTheDocument(); });';
    expect(analyzeTest(body)).toEqual(flagged(3));
  });

  it('render 결과를 그대로 또는 펼쳐서 돌려주는 래퍼를 파일 안팎에서 따라간다', () => {
    const helpers =
      "import { render } from '@testing-library/react';\n" +
      'export const renderWithTheme = (ui) => render(<Theme>{ui}</Theme>);\n' +
      'export function renderWithStore(ui) { const store = make(); return { ...render(ui), store }; }\n';
    const barrel = "export { renderWithTheme, renderWithStore } from './helpers';\n";
    const body =
      "import { renderWithTheme, renderWithStore } from './utils/index';\n" +
      'const local = (ui) => renderWithTheme(ui);\n' +
      "it('t', () => { const { container } = local(<A />); const { baseElement, store } = renderWithStore(<B />);" +
      ' expect(container).toBeTruthy(); expect(baseElement).toBeDefined(); expect(store).toBeDefined(); });';
    const files = { 'src/utils/helpers.tsx': helpers, 'src/utils/index.ts': barrel };
    expect(analyzeTest(body, files)).toEqual(flagged(2));
  });

  it('container 가 문서 밖일 수 있으면 toBeInTheDocument 는 잡지 않고 존재 확인만 잡는다', () => {
    const body =
      "it('t', () => { const target = document.createElement('div');" +
      ' const { container } = render(<A />, { container: target });' +
      ' const wrap = (ui, options) => render(ui, options); const other = wrap(<B />, { container: target });' +
      ' expect(container).toBeInTheDocument(); expect(other.container).toBeInTheDocument(); expect(container).toBeTruthy(); });';
    expect(analyzeTest(body)).toEqual(flagged(1));
  });

  it('render 결과가 아니거나 결과를 알 수 없으면 잡지 않는다', () => {
    const cases = [
      // 쿼리 결과는 없으면 던지거나 null 이다. 존재 확인이 단언이다.
      "it('t', () => { const { getByText } = render(<A />); const el = getByText('x'); expect(el).toBeInTheDocument(); });",
      // container 의 내용은 렌더 결과에 달렸다.
      "it('t', () => { const { container } = render(<A />); expect(container.firstChild).toBeTruthy(); });",
      "it('t', () => { const { container } = render(<A />); expect(container).not.toBeEmptyDOMElement(); });",
      // 훅이 돌려준 값은 모른다.
      "it('t', () => { const { result } = renderHook(() => use()); expect(result.current).toBeDefined(); });",
      // 부정하면 항상 거짓이라 테스트가 실패한다. 잡을 대상이 아니다.
      "it('t', () => { const { container } = render(<A />); expect(container).not.toBeInTheDocument(); });",
      // 블록 밖에서 만든 결과는 훅이 바꿨을 수 있다.
      "let view; beforeEach(() => { view = render(<A />); }); it('t', () => { expect(view.container).toBeTruthy(); });",
      // 비동기 래퍼는 Promise 를 돌려준다.
      "const setup = async () => render(<A />); it('t', async () => { const { container } = await setup(); expect(container).toBeTruthy(); });",
      // 이름만 같은 지역 함수.
      "const draw = (ui) => ({ container: maybe(ui) }); it('t', () => { const { container } = draw(<A />); expect(container).toBeTruthy(); });",
    ];
    for (const body of cases) {
      expect(analyzeTest(body)).toEqual([]);
    }
  });

  it('render 를 import 하지 않았거나 라이브러리를 목으로 바꿨으면 잡지 않는다', () => {
    const local = "it('t', () => { const { container } = render(<A />); expect(container).toBeTruthy(); });";
    expect(analyze({ 'src/a.test.tsx': local }, 'src/a.test.tsx')).toEqual([]);
    const mocked = `vi.mock('@testing-library/react', () => ({ render: () => ({}) }));\n${local}`;
    expect(analyzeTest(mocked)).toEqual([]);
  });

  it.each([
    ['jest.mock', "jest.mock('@testing-library/react', () => ({ render: () => ({}) }));"],
    ['vi.mock(import(...))', "vi.mock(import('@testing-library/react'), () => ({ render: () => ({}) }));"],
    ['vi.doMock', "vi.doMock('@testing-library/react/pure', () => ({ render: () => ({}) }));"],
  ])('%s 로 라이브러리를 목으로 바꿔도 잡지 않는다', (_name, mock) => {
    const body = "it('t', () => { const { container } = render(<A />); expect(container).toBeTruthy(); });";
    expect(analyzeTest(`${mock}\n${body}`)).toEqual([]);
  });

  it('다른 모듈을 목으로 바꾼 것은 라이브러리 목이 아니다', () => {
    const body =
      "vi.mock('./api', () => ({}));\n// vi.mock('@testing-library/react')\nit('t', () => { const { container } = render(<A />); expect(container).toBeTruthy(); });";
    expect(analyzeTest(body)).toEqual(flagged(1));
  });

  it('렌더만 하고 존재를 확인하는 블록은 inert-test 로 지우라고 하지 않는다', () => {
    const body =
      "it('t', () => { const view = render(<A />); expect(view).toBeTruthy(); });\n" +
      "it('u', () => { expect(render(<A />).container).toBeInTheDocument(); });";
    expect(analyzeTest(body).map((finding) => finding.rule)).toEqual(['vacuous-assertion', 'vacuous-assertion']);
  });
});

describe('진단의 모양', () => {
  it('사람이 읽는 문구 없이 코드만 담고, 중복은 앞의 테스트를 가리킨다', () => {
    const text = "it('a', () => { expect(run(1)).toBe(2); });\nit('b', () => { expect(run(1)).toBe(2); });";
    const [finding] = createMemoryProject({ 'src/a.test.ts': text }).analyzeTestFile('src/a.test.ts');
    expect(finding).toEqual({
      rule: 'duplicate-test',
      line: 2,
      column: 1,
      subject: 'b',
      duplicateOf: { line: 1, title: 'a' },
    });
  });
});

describe('옵션', () => {
  const files = {
    'src/x.ts': 'export const X = { a: 1 };',
    'src/a.test.ts': [
      "import { readFileSync } from 'node:fs';",
      "import { X } from './x';",
      "it('t', () => { expect(X.a).toBe(1); });",
      "it('u', () => { expect(readFileSync(target, 'utf8')).toContain('x'); });",
    ].join('\n'),
  };

  it('기본은 모든 규칙을 켠다', () => {
    expect(analyze(files).map((finding) => finding.rule)).toEqual(['source-text-read', 'inert-test']);
    expect(RULES).toHaveLength(6);
  });

  it('rules 에 적은 규칙만 판정한다', () => {
    expect(analyze(files, 'src/a.test.ts', { rules: ['inert-test'] }).map((finding) => finding.rule)).toEqual([
      'inert-test',
    ]);
    expect(analyze(files, 'src/a.test.ts', { rules: ['source-text-read'] }).map((finding) => finding.rule)).toEqual([
      'source-text-read',
    ]);
  });

  it('inert-test 를 꺼도 그 블록을 vacuous-assertion 으로 넘기지 않는다', () => {
    const inert = { 'src/a.test.ts': "it('t', () => { expect(true).toBe(true); });" };
    expect(analyze(inert, 'src/a.test.ts', { rules: ['vacuous-assertion'] })).toEqual([]);
  });

  it('i18nMessages 는 배열도 받는다', () => {
    const query = { 'src/a.test.tsx': "it('t', () => { screen.getByText('프로젝트를 선택하세요'); });" };
    expect(analyze(query, 'src/a.test.tsx', { i18nMessages: SHEET })).toHaveLength(1);
  });

  it('fixtureModulePattern 의 g 플래그가 파일마다 판정을 바꾸지 않는다', () => {
    const body =
      "import { ROW } from './seed';\nit('t', () => { render(<Row row={ROW} />); screen.getByText('프로젝트를 선택하세요'); });";
    const project = createMemoryProject(
      {
        'src/seed.ts': "export const ROW = { memo: '프로젝트를 선택하세요' };",
        'src/a.test.tsx': body,
        'src/b.test.tsx': body,
      },
      { fixtureModulePattern: /seed\.ts$/gu },
    );
    expect(project.analyzeTestFile('src/a.test.tsx')).toEqual([]);
    expect(project.analyzeTestFile('src/b.test.tsx')).toEqual([]);
  });

  it('알 수 없는 규칙 이름은 받지 않는다', () => {
    expect(() => createMemoryProject({}, { rules: ['sheet-copy-assertion'] })).toThrow('sheet-copy-assertion');
  });

  it('i18nMessages 가 비어 있으면 i18n-literal-assertion 이 꺼진다', () => {
    const query = { 'src/a.test.tsx': "it('t', () => { screen.getByText('프로젝트를 선택하세요'); });" };
    expect(analyze(query, 'src/a.test.tsx', { i18nMessages: new Set() })).toEqual([]);
  });

  it('fixtureModulePattern 에 맞는 모듈의 문장은 테스트 데이터로 본다', () => {
    const seeded = {
      'src/seed.ts': "export const ROW = { memo: '프로젝트를 선택하세요' };",
      'src/a.test.tsx':
        "import { ROW } from './seed';\nit('t', () => { render(<Row row={ROW} />); screen.getByText('프로젝트를 선택하세요'); });",
    };
    expect(analyze(seeded, 'src/a.test.tsx')).toHaveLength(1);
    expect(analyze(seeded, 'src/a.test.tsx', { fixtureModulePattern: /\/seed\.ts$/u })).toEqual([]);
  });

  it('globModules 로 파일을 열거하는 모듈을 바꾼다', () => {
    const globbed = { 'src/a.test.ts': "import { scan } from 'my-glob';" };
    expect(analyze(globbed)).toEqual([]);
    expect(analyze(globbed, 'src/a.test.ts', { globModules: ['my-glob'] })).toEqual([
      { rule: 'source-text-read', kind: 'file-read', subject: 'my-glob' },
    ]);
  });
});
