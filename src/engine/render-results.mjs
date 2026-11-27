/**
 * Testing Library 의 `render`, `renderHook` 호출을 알아보고 그 결과를 Present 값으로 만든다.
 *
 * `render` 는 언제나 결과 객체를 돌려주고, 그 `container`, `baseElement` 는 언제나 문서에 붙은 노드다.
 * 그래서 `expect(container).toBeTruthy()` 는 무엇을 렌더하든 참이다. 이것을 증명하려면 호출이 정말
 * 라이브러리의 `render` 에 닿는지 알아야 한다. 직접 import, 별칭, 네임스페이스, 재수출, 그리고
 * `render` 결과를 그대로(또는 펼쳐서) 돌려주는 래퍼 함수(`renderWithTheme` 등)를 따라간다.
 * 따라가지 못하면 null 이고, 평가기는 모른다로 둔다.
 */
import ts from '@typescript/typescript6';

import { FUNCTION, Present } from './static-values.mjs';
import { mockedModulesOf } from './test-runner.mjs';

const LIBRARY_MODULES = new Set(['@testing-library/react', '@testing-library/react/pure']);
const RENDERERS = new Set(['render', 'renderHook']);
const MAX_WRAPPER_DEPTH = 4;
/** 렌더 위치를 바꾸는 옵션. 이것을 넘기면 container 가 문서에 붙어 있다고 말할 수 없다 */
const PLACEMENT_OPTIONS = new Set(['container', 'baseElement']);

const isFunctionLike = (node) =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node);

const unwrap = (expression) => {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

const hasModifier = (node, kind) => Boolean(node.modifiers?.some((modifier) => modifier.kind === kind));

/** 함수가 돌려주는 식들. 안쪽 함수의 return 은 세지 않는다 */
const returnedExpressions = (fn) => {
  if (!ts.isBlock(fn.body)) {
    return [fn.body];
  }
  const found = [];
  const visit = (node) => {
    if (ts.isReturnStatement(node)) {
      found.push(node.expression ?? null);
      return;
    }
    if (!isFunctionLike(node) && !ts.isClassLike(node)) {
      ts.forEachChild(node, visit);
    }
  };
  ts.forEachChild(fn.body, visit);
  return found;
};

/** 두 번째 인자가 렌더 위치를 바꾸지 않는다고 글자로 확인되는가 */
const keepsDefaultPlacement = (options) => {
  if (!options) {
    return true;
  }
  const node = unwrap(options);
  return (
    ts.isObjectLiteralExpression(node) &&
    node.properties.every(
      (property) =>
        !ts.isSpreadAssignment(property) &&
        property.name !== undefined &&
        !ts.isComputedPropertyName(property.name) &&
        !PLACEMENT_OPTIONS.has(property.name.text),
    )
  );
};

const renderResult = (inDocument) =>
  new Present({
    members: {
      container: new Present({ inDocument }),
      baseElement: new Present({ inDocument }),
      rerender: FUNCTION,
      unmount: FUNCTION,
      asFragment: FUNCTION,
      debug: FUNCTION,
    },
  });

const hookResult = () => new Present({ members: { result: new Present(), rerender: FUNCTION, unmount: FUNCTION } });

/**
 * @param {{
 *   host: { resolveModule(importerPath: string, specifier: string): string | null },
 *   getFile(path: string): object | null,
 *   findDeclaration(identifier: ts.Identifier, file: object): object | null,
 *   topLevelDeclaration(file: object, name: string): object | null,
 * }} context
 */
export const createRenderResolver = ({ host, getFile, findDeclaration, topLevelDeclaration }) => {
  const mockedLibrary = new WeakMap();
  /** 테스트가 라이브러리를 목으로 바꿨는가(`vi.mock`, `jest.mock`, `vi.mock(import(...))`) */
  const isLibraryMocked = (file) => {
    if (!mockedLibrary.has(file)) {
      mockedLibrary.set(
        file,
        mockedModulesOf(file.sourceFile).some((specifier) => LIBRARY_MODULES.has(specifier)),
      );
    }
    return mockedLibrary.get(file);
  };
  const mockedTargets = new WeakMap();
  /** 파일이 목으로 바꾼 모듈. 해석되면 경로로, 아니면 specifier 로 둔다 */
  const mockedTargetsOf = (file) => {
    if (!mockedTargets.has(file)) {
      const targets = mockedModulesOf(file.sourceFile).map(
        (specifier) => host.resolveModule(file.path, specifier) ?? specifier,
      );
      mockedTargets.set(file, new Set(targets));
    }
    return mockedTargets.get(file);
  };
  /** 지금 판정하는 호출이 있는 파일의 목. 래퍼를 따라가도 이 파일의 목이 적용된다 */
  let mocked = new Set();

  /** 이름이 가리키는 것: 라이브러리 렌더러({ library }), 함수({ fn, file }), 그 밖(null) */
  const targetOfRecord = (record, file, seen) => {
    if (!record) {
      return null;
    }
    if (record.type === 'import') {
      const targetPath = host.resolveModule(file.path, record.specifier);
      if (record.typeOnly || mocked.has(targetPath ?? record.specifier)) {
        return null;
      }
      if (LIBRARY_MODULES.has(record.specifier)) {
        return RENDERERS.has(record.imported) ? { library: record.imported } : null;
      }
      const target = targetPath && /\.[cm]?[jt]sx?$/u.test(targetPath) ? getFile(targetPath) : null;
      return target && record.imported !== '*' ? exportTarget(target, record.imported, seen) : null;
    }
    if (record.type === 'function' && record.declaration && isFunctionLike(record.declaration)) {
      return { fn: record.declaration, file };
    }
    const initializer = record.type === 'const' && !record.depth ? record.declaration?.initializer : null;
    const fn = initializer ? unwrap(initializer) : null;
    return fn && isFunctionLike(fn) ? { fn, file } : null;
  };

  const exportTarget = (file, name, seen) => {
    const key = `${file.path}#${name}`;
    if (seen.has(key)) {
      return null;
    }
    seen.add(key);
    const stars = [];
    for (const statement of file.sourceFile.statements) {
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
      if (exported && ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
        return { fn: statement, file };
      }
      if (exported && ts.isVariableStatement(statement)) {
        const declaration = statement.declarationList.declarations.find(
          (candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name,
        );
        if (declaration) {
          return targetOfRecord(topLevelDeclaration(file, name), file, seen);
        }
      }
      if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) {
        continue;
      }
      const specifier =
        statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          ? statement.moduleSpecifier.text
          : null;
      if (!statement.exportClause) {
        stars.push(specifier);
        continue;
      }
      if (!ts.isNamedExports(statement.exportClause)) {
        continue;
      }
      const element = statement.exportClause.elements.find(
        (candidate) => candidate.name.text === name && !candidate.isTypeOnly,
      );
      if (!element) {
        continue;
      }
      const original = (element.propertyName ?? element.name).text;
      if (!specifier) {
        return targetOfRecord(topLevelDeclaration(file, original), file, seen);
      }
      return targetOfRecord({ type: 'import', specifier, imported: original }, file, seen);
    }
    for (const specifier of stars) {
      if (!specifier) {
        continue;
      }
      const target = targetOfRecord({ type: 'import', specifier, imported: name }, file, seen);
      if (target) {
        return target;
      }
    }
    return null;
  };

  const targetOfCallee = (callee, file) => {
    const node = unwrap(callee);
    if (ts.isIdentifier(node)) {
      return targetOfRecord(findDeclaration(node, file), file, new Set());
    }
    // `import * as rtl from '@testing-library/react'; rtl.render(...)`
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const record = findDeclaration(node.expression, file);
      const isNamespace = record?.type === 'import' && record.imported === '*' && !record.typeOnly;
      if (isNamespace && LIBRARY_MODULES.has(record.specifier) && RENDERERS.has(node.name.text)) {
        return { library: node.name.text };
      }
    }
    return null;
  };

  /** 래퍼가 돌려주는 값. 모든 return 이 렌더 결과(또는 그것을 펼친 객체)여야 한다 */
  const wrapperResult = (fn, file, depth) => {
    // 본문 없는 선언(오버로드, declare)은 무엇을 돌려줄지 모른다.
    if (!fn.body || hasModifier(fn, ts.SyntaxKind.AsyncKeyword) || fn.asteriskToken) {
      return null;
    }
    const expressions = returnedExpressions(fn);
    if (expressions.length === 0) {
      return null;
    }
    const results = expressions.map((expression) => {
      const node = expression ? unwrap(expression) : null;
      if (node && ts.isCallExpression(node)) {
        return describeCall(node, file, depth + 1);
      }
      if (node && ts.isObjectLiteralExpression(node)) {
        return spreadResult(node, file, depth + 1);
      }
      return null;
    });
    if (results.some((result) => result === null)) {
      return null;
    }
    const [first] = results;
    const sameShape = results.every(
      (result) => Object.keys(result.members).join() === Object.keys(first.members).join(),
    );
    if (!sameShape) {
      return null;
    }
    const inDocument = results.every((result) => result.members.container?.inDocument === true) ? true : null;
    return first.members.container ? withPlacement(first, inDocument) : first;
  };

  const withPlacement = (result, inDocument) =>
    new Present({
      members: {
        ...result.members,
        container: new Present({ inDocument }),
        baseElement: new Present({ inDocument }),
      },
    });

  /** `{ ...render(ui), store }` 처럼 렌더 결과 하나를 펼치고 다른 키를 더한 객체 */
  const spreadResult = (node, file, depth) => {
    const spreads = node.properties.filter(ts.isSpreadAssignment);
    if (spreads.length !== 1 || !ts.isCallExpression(unwrap(spreads[0].expression))) {
      return null;
    }
    const base = describeCall(unwrap(spreads[0].expression), file, depth);
    if (!base) {
      return null;
    }
    const spreadIndex = node.properties.indexOf(spreads[0]);
    const overridden = node.properties.some((property, index) => {
      if (index <= spreadIndex || ts.isSpreadAssignment(property)) {
        return false;
      }
      const key = property.name && !ts.isComputedPropertyName(property.name) ? property.name.text : null;
      return key === null || Object.hasOwn(base.members, key);
    });
    return overridden ? null : base;
  };

  /** 호출이 렌더 결과를 돌려준다고 증명되면 그 Present 를, 아니면 null 을 돌려준다 */
  const describeCall = (call, file, depth = 0) => {
    // 테스트가 라이브러리를 목으로 바꿨으면 render 가 무엇을 돌려줄지 모른다.
    if (depth > MAX_WRAPPER_DEPTH || (depth === 0 && isLibraryMocked(file))) {
      return null;
    }
    if (depth === 0) {
      mocked = mockedTargetsOf(file);
    }
    const target = targetOfCallee(call.expression, file);
    if (!target) {
      return null;
    }
    if (target.library) {
      if (isLibraryMocked(file)) {
        return null;
      }
      return target.library === 'renderHook'
        ? hookResult()
        : renderResult(keepsDefaultPlacement(call.arguments[1]) ? true : null);
    }
    return wrapperResult(target.fn, target.file, depth);
  };

  return { describeCall };
};
