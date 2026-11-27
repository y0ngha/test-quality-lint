/**
 * 호출이 Testing Library 의 렌더 결과로 계산되는지 고정한다.
 *
 * 렌더 결과로 계산되면 `vacuous-assertion` 이 그 존재 확인을 잡는다. 그래서 결과를 증명할 수 없는
 * 경우(목, 비동기, 모양이 다른 return, 덮어쓴 키, 깊은 래퍼)가 UNKNOWN 인지를 함께 적는다.
 */

import ts from '@typescript/typescript6';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createEvaluator } from '../src/engine/static-evaluator.mjs';
import { Present, UNKNOWN } from '../src/engine/static-values.mjs';

const RTL = "import { render, renderHook } from '@testing-library/react';";
const TARGET = 'src/a.test.tsx';

/** 테스트 파일의 최상위 `const 이름 = 식` 을 계산해 이름별로 돌려준다 */
const computeAll = (body: string, extra: Record<string, string> = {}) => {
  const files: Record<string, string> = { ...extra, [TARGET]: body };
  const evaluator = createEvaluator({
    readFile: (filePath: string) => files[filePath] ?? null,
    resolveModule: (importerPath: string, specifier: string) => {
      if (!specifier.startsWith('.')) {
        return null;
      }
      const base = path.posix.join(path.posix.dirname(importerPath), specifier);
      return [base, `${base}.ts`, `${base}.tsx`].find((candidate) => candidate in files) ?? null;
    },
  });
  const file = evaluator.getFile(TARGET);
  const values: Record<string, unknown> = {};
  for (const statement of file.sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        values[declaration.name.text] = evaluator.compute(declaration.initializer, file);
      }
    }
  }
  return values;
};

const inDocumentOf = (value: unknown) =>
  value instanceof Present && value.members.container instanceof Present ? value.members.container.inDocument : 'no';

describe('라이브러리 렌더러', () => {
  it('render 결과는 문서에 붙은 container 를 가진다', () => {
    const { view } = computeAll(`${RTL}\nconst view = render(<A />);`);
    expect(inDocumentOf(view)).toBe(true);
  });

  it('렌더 위치를 바꾸거나 옵션을 글자로 확인할 수 없으면 문서에 붙어 있다고 하지 않는다', () => {
    const values = computeAll(
      `${RTL}\nconst placed = render(<A />, { container: target });\nconst spread = render(<A />, { ...options });\nconst wrapped = render(<A />, { wrapper: Theme });`,
    );
    expect(inDocumentOf(values.placed)).toBeNull();
    expect(inDocumentOf(values.spread)).toBeNull();
    expect(inDocumentOf(values.wrapped)).toBe(true);
  });

  it('renderHook 결과는 result 를 가지고 container 는 없다', () => {
    const { hook } = computeAll(`${RTL}\nconst hook = renderHook(() => use());`);
    expect(hook).toBeInstanceOf(Present);
    expect((hook as Present).members.result).toBeInstanceOf(Present);
    expect(inDocumentOf(hook)).toBe('no');
  });

  it('네임스페이스, 별칭 import 를 따라간다', () => {
    const values = computeAll(
      "import * as rtl from '@testing-library/react';\nimport { render as draw } from '@testing-library/react';\nconst a = rtl.render(<A />);\nconst b = draw(<A />);",
    );
    expect(inDocumentOf(values.a)).toBe(true);
    expect(inDocumentOf(values.b)).toBe(true);
  });

  it('타입만 가져온 이름과 같은 이름의 지역 함수는 렌더러가 아니다', () => {
    const values = computeAll(
      "import type { render } from '@testing-library/react';\nconst a = render(<A />);\nconst draw = (ui) => ({ container: ui });\nconst b = draw(<A />);",
    );
    expect(values.a).toBe(UNKNOWN);
    expect(values.b).not.toBeInstanceOf(Present);
  });
});

describe('라이브러리 목', () => {
  it.each([
    ["vi.mock('@testing-library/react')"],
    ["jest.mock('@testing-library/react')"],
    ["vi.mock(import('@testing-library/react'))"],
    ["vi.doMock('@testing-library/react/pure')"],
  ])('%s 가 있으면 결과를 모른다', (mock) => {
    const { view } = computeAll(`${RTL}\n${mock};\nconst view = render(<A />);`);
    expect(view).toBe(UNKNOWN);
  });

  it('렌더 래퍼가 든 모듈을 목으로 바꾸면 결과를 모른다', () => {
    const { view } = computeAll(
      "import { renderWithTheme } from './utils';\nvi.mock('./utils', () => ({ renderWithTheme: () => ({ container: null }) }));\nconst view = renderWithTheme(<A />);",
      { 'src/utils.ts': `${RTL}\nexport const renderWithTheme = (ui) => render(ui);` },
    );
    expect(view).toBe(UNKNOWN);
  });

  it('다른 모듈의 목과 주석 속 글자는 라이브러리 목이 아니다', () => {
    const { view } = computeAll(
      `${RTL}\nvi.mock('./api');\n// vi.mock('@testing-library/react')\nconst view = render(<A />);`,
    );
    expect(inDocumentOf(view)).toBe(true);
  });
});

describe('래퍼 함수', () => {
  const chain = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      index === count - 1 ? `const w${index} = (ui) => render(ui);` : `const w${index} = (ui) => w${index + 1}(ui);`,
    ).join('\n');

  it('네 단계까지 따라가고 그보다 깊으면 모른다', () => {
    expect(inDocumentOf(computeAll(`${RTL}\n${chain(4)}\nconst view = w0(<A />);`).view)).toBe(true);
    expect(computeAll(`${RTL}\n${chain(5)}\nconst view = w0(<A />);`).view).toBe(UNKNOWN);
  });

  it('render 결과를 펼치고 새 키만 더한 객체는 렌더 결과다', () => {
    const { view } = computeAll(
      `${RTL}\nfunction setup(ui) { const store = make(); return { ...render(ui), store }; }\nconst view = setup(<A />);`,
    );
    expect(inDocumentOf(view)).toBe(true);
  });

  it.each([
    ['비동기 래퍼', 'const setup = async (ui) => render(ui);'],
    ['제너레이터', 'function* setup(ui) { yield 1; return render(ui); }'],
    ['렌더 결과의 키를 덮는다', 'const setup = (ui) => ({ ...render(ui), container: other });'],
    ['렌더하지 않는 return 이 섞여 있다', 'function setup(ui) { if (ui) { return render(ui); } return {}; }'],
    ['돌려주는 것이 없다', 'function setup(ui) { render(ui); }'],
  ])('%s 이면 결과를 모른다', (_name, setup) => {
    expect(computeAll(`${RTL}\n${setup}\nconst view = setup(<A />);`).view).toBe(UNKNOWN);
  });

  it('return 중 하나라도 렌더 위치를 바꾸면 문서에 붙어 있다고 하지 않는다', () => {
    const { view } = computeAll(
      `${RTL}\nfunction setup(ui, target) { if (target) { return render(ui, { container: target }); } return render(ui); }\nconst view = setup(<A />);`,
    );
    expect(inDocumentOf(view)).toBeNull();
  });

  it('재수출과 export * 를 거친 래퍼를 따라가고, 순환 재수출에서 멈춘다', () => {
    const helpers = `${RTL}\nexport const renderWithTheme = (ui) => render(ui);`;
    const values = computeAll(
      "import { renderWithTheme } from './utils/index';\nimport { missing } from './loop/a';\nconst view = renderWithTheme(<A />);\nconst lost = missing(<A />);",
      {
        'src/utils/helpers.tsx': helpers,
        'src/utils/index.ts': "export * from './helpers';",
        'src/loop/a.ts': "export * from './b';",
        'src/loop/b.ts': "export * from './a';",
      },
    );
    expect(inDocumentOf(values.view)).toBe(true);
    expect(values.lost).toBe(UNKNOWN);
  });
});
