/**
 * 회귀를 잡지 못하는 테스트를 AST 로 판정하는 규칙 모음. CLI(`src/cli.mjs`)가 쓴다.
 *
 * 원칙은 "증명하지 못하면 통과"다. 걸린 테스트는 지우라고 요구하므로 오탐이 곧 사고다.
 * 그래서 핵심 규칙(`inert-test`)은 추측하지 않고 계산한다. 테스트가 import 한 값을 소스의
 * 리터럴 선언까지 따라가 실제 값으로 만들고, 그 값만으로 단언이 성립하는지 확인한다.
 * 블록의 모든 단언이 그렇게 성립하고 블록이 다른 코드를 실행하지 않으면, 그 테스트의 통과 여부는
 * 소스 리터럴만으로 정해진다. 다른 곳에서 값을 바꾸거나 `vi.mock` 이 끼어들어 기대값이 리터럴과
 * 달라지면 계산이 어긋나서 저절로 빠진다.
 *
 * 타입 검사기는 쓰지 않는다(전수 스캔이 느려진다). 계산하지 못하는 식은 "모른다"로 두고,
 * 모르는 값이 닿은 단언은 잡지 않는다.
 *
 * 규칙별 판정 조건과 일부러 잡지 않는 경우는 `README.md` 의 "규칙" 절에 있다.
 */
import ts from '@typescript/typescript6';

import { ASYMMETRIC_TYPES, createEvaluator, GLOBAL_VALUES, isFunctionLike } from './static-evaluator.mjs';
import { containsPresent, containsUnknown, FUNCTION, holds, Present, UNKNOWN } from './static-values.mjs';
import { isMockFunctionFactory, mockedModulesOf } from './test-runner.mjs';

/**
 * 규칙 이름. 진단은 사람이 읽는 문구 없이 `rule`, `kind` 같은 코드만 담고, 문구는 소비자가 고른다.
 *
 * - `inert-test` kind: `restatement`, `existence`, `tautology`, `mock`
 * - `vacuous-assertion` kind: `fixed-value`, `render-result`
 * - `duplicate-test`: `duplicateOf: { line, title }`
 * - `source-text-read` kind: `raw-import`, `file-read`
 * - `i18n-literal-assertion`: 없음
 * - `real-time-wait` kind: `sleep`(지연을 두고 기다림), `tick`(0ms, setImmediate 로 한 차례 흘림)
 */
export const RULES = Object.freeze([
  'inert-test',
  'vacuous-assertion',
  'duplicate-test',
  'source-text-read',
  'i18n-literal-assertion',
  'real-time-wait',
]);

const TEST_BASES = new Set(['it', 'test']);
const SUITE_BASES = new Set(['describe', 'suite']);
const SKIPPING_MODIFIERS = new Set(['skip', 'todo']);

const MOCK_MATCHERS = new Set([
  'toHaveBeenCalled',
  'toHaveBeenCalledTimes',
  'toHaveBeenCalledWith',
  'toHaveBeenLastCalledWith',
  'toHaveBeenNthCalledWith',
  'toHaveBeenCalledOnce',
  'toHaveBeenCalledExactlyOnceWith',
  'toHaveReturned',
  'toHaveReturnedTimes',
  'toHaveReturnedWith',
  'toHaveLastReturnedWith',
  'toHaveNthReturnedWith',
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toBeDefined',
  'toBeUndefined',
  'toHaveLength',
]);
/** 돌려줄 값만 정하는 목 설정. 구현 함수를 받는 것(mockImplementation)은 따로 본다 */
const MOCK_VALUE_SETTERS = new Set([
  'mockReturnValue',
  'mockReturnValueOnce',
  'mockResolvedValue',
  'mockResolvedValueOnce',
  'mockRejectedValue',
  'mockRejectedValueOnce',
  'mockName',
  'mockReturnThis',
]);
const MOCK_IMPLEMENTATION_SETTERS = new Set(['mockImplementation', 'mockImplementationOnce']);
const REPEATED_CALL_PATTERN = /again|twice|second|repeat|idempot|두 번|두번|다시|반복|연속|재호출|재실행|한 번 더/iu;
const SELF_COMPARISON_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual']);
const FILE_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
const TIMER_FUNCTIONS = new Set(['setTimeout', 'setImmediate']);
/** 목 응답을 늦추는 자리. 가짜 타이머를 쓰는 파일에서는 시계가 이 지연을 넘기므로 실제로 기다리지 않는다 */
const SIMULATED_LATENCY_PROPERTIES = new Set(['queryFn', 'mutationFn']);
const FAKE_TIMERS_PATTERN = /\buseFakeTimers\s*\(/u;
export const DEFAULT_GLOB_MODULES = Object.freeze(['fast-glob', 'glob', 'tinyglobby']);
const FILE_READ_PATTERN = /\b(?:readFileSync|readFile|readdirSync|readdir|opendirSync|createReadStream)\b/u;
/** 파일을 쓰는 테스트는 자기가 만든 파일을 테스트 대상에 먹이는 것이다. 저장소를 읽는 것이 아니다 */
const FILE_WRITE_PATTERN =
  /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|mkdtempSync|mkdtemp|mkdirSync|mkdir|createWriteStream|tmpdir)\b/u;
const SOURCE_CODE_PATTERN = /\.(?:[cm]?[jt]sx?|css|scss|less)$/u;
/** 화면에서 문구로 요소를 찾는 Testing Library 쿼리 */
const COPY_QUERY_PATTERN =
  /^(?:get|query|find)(?:All)?By(?:Text|LabelText|PlaceholderText|Title|AltText|DisplayValue|Role)$/u;
/** 화면에 그려진 글자를 보는 매처. toBe, toEqual 같은 값 비교는 데이터 비교와 구분할 수 없어 보지 않는다 */
const COPY_MATCHERS = new Set(['toHaveTextContent', 'toHaveAccessibleName', 'toHaveAccessibleDescription']);
/** 테스트가 쓰는 픽스처, 목 모듈의 경로. 여기서 온 문장은 테스트가 넣은 데이터다 */
export const DEFAULT_FIXTURE_MODULE_PATTERN =
  /(?:^|\/)(?:__fixtures__|__mocks__|__tests__|fixtures?|mocks?|tests?|test-utils|testUtils)\/|(?:fixtures?|mocks?|stubs?|factory|factories|test-utils|testUtils)\.[cm]?[jt]sx?$/iu;

const collapseSpaces = (text) => text.replace(/\s+/gu, ' ').trim();

/** `it`, `it.only`, `it.each(table)`, `describe.skipIf(x)` 를 풀어 기본 이름과 수식어를 돌려준다 */
const readTestCallee = (expression) => {
  const modifiers = [];
  let current = expression;
  for (;;) {
    if (ts.isCallExpression(current)) {
      current = current.expression;
    } else if (ts.isPropertyAccessExpression(current)) {
      modifiers.push(current.name.text);
      current = current.expression;
    } else if (ts.isTaggedTemplateExpression(current)) {
      current = current.tag;
    } else {
      break;
    }
  }
  return ts.isIdentifier(current) ? { base: current.text, modifiers } : null;
};

const titleOf = (node, sourceFile) => {
  const [first] = node.arguments;
  if (!first) {
    return '';
  }
  return ts.isStringLiteralLike(first) ? first.text : first.getText(sourceFile);
};

/**
 * 주석, 공백을 뺀 토큰열. 스캐너를 따로 돌리지 않고 파싱된 트리의 잎을 읽는다.
 * 스캐너는 문맥 없이 템플릿 리터럴의 `}` 뒤를 코드로 읽어, 문자열 안의 공백만 다른 두 본문을 같다고 본다.
 */
const tokenKey = (node, sourceFile) => {
  const tokens = [];
  const visit = (child) => {
    const children = child.getChildren(sourceFile);
    if (children.length === 0) {
      tokens.push(child.getText(sourceFile));
      return;
    }
    children.forEach(visit);
  };
  visit(node);
  return tokens.join('\u0000');
};

const unwrap = (expression) => {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

/** 식 안에 실행(호출, 생성, 대입, 증감, await, JSX, 함수)이 있는가 */
const hasExecution = (expression) => {
  let found = false;
  const visit = (node) => {
    if (found) {
      return;
    }
    const isUpdate =
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken);
    const isAssignment =
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    if (
      isUpdate ||
      isAssignment ||
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isYieldExpression(node) ||
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node) ||
      ts.isFunctionLike(node)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(expression);
  return found;
};

/**
 * 파일을 읽고 import 를 풀어 주는 프로젝트. 테스트 하나의 판정이 그 테스트가 import 한 소스의
 * 선언에 달려 있어서(리터럴인가, 계산값인가) 파일 경계를 넘어 따라간다.
 *
 * @param {{
 *   readFile(path: string): string | null,
 *   resolveModule(importerPath: string, specifier: string): string | null,
 * }} host 경로는 host 가 정한 한 가지 기준(CLI 는 작업 디렉터리 기준)을 그대로 쓴다
 * @param {{
 *   rules?: Iterable<string>,
 *   i18nMessages?: Iterable<string>,
 *   fixtureModulePattern?: RegExp,
 *   globModules?: Iterable<string>,
 * }} [options]
 *   `rules` 는 켤 규칙(기본은 전부). `i18nMessages` 는 문구 카탈로그의 문장 집합으로, 비어 있으면
 *   `i18n-literal-assertion` 이 꺼진다. `fixtureModulePattern` 은 테스트 데이터로 볼 모듈 경로,
 *   `globModules` 는 파일을 열거하는 모듈이다.
 */
export const createProject = (host, options = {}) => {
  const enabled = new Set(options.rules ?? RULES);
  const unknownRules = [...enabled].filter((rule) => !RULES.includes(rule));
  if (unknownRules.length > 0) {
    throw new Error(`Unknown rule: ${unknownRules.join(', ')}`);
  }
  const i18nMessages = new Set(options.i18nMessages ?? []);
  const fixtureModulePattern = options.fixtureModulePattern ?? DEFAULT_FIXTURE_MODULE_PATTERN;
  // `g`, `y` 플래그는 `.test()` 사이에 lastIndex 를 남겨 같은 경로의 판정이 번갈아 바뀐다.
  const fixturePattern = new RegExp(fixtureModulePattern.source, fixtureModulePattern.flags.replace(/[gy]/gu, ''));
  const globModules = new Set(options.globModules ?? DEFAULT_GLOB_MODULES);
  const { compute, computeIdentifier, findDeclaration, getFile, isGlobal, isRunnerExpect, markTestFile } =
    createEvaluator(host);

  // --- 테스트 파일 분석 --------------------------------------------------------

  /** 같은 변수를 보는 자리. describe 콜백뿐 아니라 forEach 콜백, 헬퍼 함수, 반복문도 서로 다른 자리다 */
  const lexicalScopeOf = (node) => {
    let current = node.parent;
    while (
      current &&
      !ts.isSourceFile(current) &&
      !ts.isFunctionLike(current) &&
      !ts.isBlock(current) &&
      !ts.isIterationStatement(current, false)
    ) {
      current = current.parent;
    }
    return current;
  };

  /** 테스트 블록과 그 블록이 속한 describe 를 모은다 */
  const collectBlocks = (file) => {
    const { sourceFile } = file;
    const blocks = [];
    const visit = (node, suites, skipped) => {
      if (ts.isCallExpression(node)) {
        const callee = readTestCallee(node.expression);
        const callback = node.arguments.slice(1).find(isFunctionLike);
        if (callee && SUITE_BASES.has(callee.base) && callback) {
          const isSkipped = skipped || callee.modifiers.some((modifier) => SKIPPING_MODIFIERS.has(modifier));
          ts.forEachChild(callback.body, (child) => visit(child, [...suites, titleOf(node, sourceFile)], isSkipped));
          return;
        }
        if (callee && TEST_BASES.has(callee.base) && node.arguments.length > 0) {
          blocks.push({
            node,
            callback,
            title: titleOf(node, sourceFile),
            titlePath: [...suites, titleOf(node, sourceFile)].join(' > '),
            skipped: skipped || !callback || callee.modifiers.some((modifier) => SKIPPING_MODIFIERS.has(modifier)),
          });
          return;
        }
      }
      ts.forEachChild(node, (child) => visit(child, suites, skipped));
    };
    visit(sourceFile, [], false);
    return blocks;
  };

  /**
   * 테스트 블록 밖(훅, describe 본문, 모듈 최상위)에서 쓰인 이름을 모은다.
   * 블록 밖에서 건드린 값은 훅이 바꿔 놓았을 수 있어 "정해진 값"으로 믿지 않는다.
   */
  const collectTaint = (file, blocks) => {
    const blockRanges = blocks
      .filter((block) => block.callback)
      .map((block) => [block.callback.pos, block.callback.end]);
    const isInsideBlock = (node) => blockRanges.some(([start, end]) => node.pos >= start && node.end <= end);
    const tainted = new Set();
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) {
        return;
      }
      if (ts.isIdentifier(node) && !isInsideBlock(node)) {
        const { parent } = node;
        const isDeclarationName =
          (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isParameter(parent)) &&
          parent.name === node;
        const isMemberName = ts.isPropertyAccessExpression(parent) && parent.name === node;
        const isPropertyKey =
          (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node;
        if (!isDeclarationName && !isMemberName && !isPropertyKey) {
          const record = findDeclaration(node, file);
          if (record) {
            tainted.add(record.bindingName ?? node.text);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file.sourceFile);
    return { tainted, blockRanges };
  };

  /** `expect(subject)[.not].matcher(args)` 를 푼다. 그 모양이 아니면 null */
  const readExpectation = (expression, file) => {
    const call = ts.isAwaitExpression(expression) ? expression.expression : expression;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) {
      return null;
    }
    const matcher = call.expression.name.text;
    let target = call.expression.expression;
    let negated = false;
    let settled = false;
    while (ts.isPropertyAccessExpression(target)) {
      if (target.name.text === 'not') {
        negated = !negated;
      } else if (target.name.text === 'resolves' || target.name.text === 'rejects') {
        settled = true;
      } else {
        break;
      }
      target = target.expression;
    }
    if (!ts.isCallExpression(target) || target.arguments.length === 0) {
      return null;
    }
    const callee = target.expression;
    const isSoft =
      ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.name.text === 'soft';
    const root = isSoft ? callee.expression : callee;
    if (!ts.isIdentifier(root) || !isRunnerExpect(root, file)) {
      return null;
    }
    // 타입 인자(`expect<Shape>(x)`)는 컴파일 시점 검사다. 두 번째 인자(실패 메시지)는 글자일 때만 무해하다.
    const [subject, message] = target.arguments;
    const isPlain = !target.typeArguments && !call.typeArguments && (!message || ts.isStringLiteralLike(message));
    const bare = unwrap(subject);
    const readsLength = ts.isPropertyAccessExpression(bare) && bare.name.text === 'length';
    return { node: call, matcher, negated, settled, subject, args: [...call.arguments], isPlain, readsLength };
  };

  const isLocalTo = (declaration, block) =>
    declaration.pos >= block.callback.pos && declaration.end <= block.callback.end;

  /** 매처 인자가 테스트에 직접 적은 리터럴인가. import 한 값을 가리키면 두 원본의 일치 검사일 수 있다 */
  const isWrittenLiteral = (expression, file, block) => {
    const node = unwrap(expression);
    if (
      ts.isStringLiteralLike(node) ||
      ts.isNumericLiteral(node) ||
      ts.isRegularExpressionLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    ) {
      return true;
    }
    if (ts.isPrefixUnaryExpression(node)) {
      return isWrittenLiteral(node.operand, file, block);
    }
    if (ts.isTemplateExpression(node)) {
      return node.templateSpans.every((span) => isWrittenLiteral(span.expression, file, block));
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.every((element) => !ts.isSpreadElement(element) && isWrittenLiteral(element, file, block));
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.every(
        (property) =>
          ts.isPropertyAssignment(property) &&
          !ts.isComputedPropertyName(property.name) &&
          isWrittenLiteral(property.initializer, file, block),
      );
    }
    if (ts.isIdentifier(node)) {
      const record = findDeclaration(node, file);
      if (!record) {
        return GLOBAL_VALUES.has(node.text);
      }
      // 블록 안에서 선언한 상수만 따라간다. 블록 밖 값은 다른 테스트와 공유하는 픽스처다.
      const isLocal = record.type === 'const' && !record.depth && isLocalTo(record.declaration, block);
      return Boolean(isLocal && isWrittenLiteral(record.declaration.initializer, file, block));
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const owner = node.expression.expression;
      const method = node.expression.name.text;
      const isAsymmetric = ts.isIdentifier(owner) && isRunnerExpect(owner, file) && ASYMMETRIC_TYPES.has(method);
      return (
        isAsymmetric &&
        (method === 'any' || node.arguments.every((argument) => isWrittenLiteral(argument, file, block)))
      );
    }
    return false;
  };

  /** 식이 import 한 값에서 출발하는가. 블록 안 상수는 초기값까지 따라간다 */
  const readsImport = (expression, file, seen = new Set()) => {
    let found = false;
    const visit = (node) => {
      if (found) {
        return;
      }
      if (ts.isIdentifier(node)) {
        const record = findDeclaration(node, file);
        if (record?.type === 'import') {
          found = true;
        } else if (record?.type === 'const' && !seen.has(record.declaration)) {
          seen.add(record.declaration);
          visit(record.declaration.initializer);
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(expression);
    return found;
  };

  // --- 직접 만든 목 -----------------------------------------------------------

  const isInertFunction = (node) => isFunctionLike(node) && !hasExecution(node.body);

  /** `vi.fn()` 과 값만 정하는 설정 체인인가. 구현 함수를 받으면 그 함수가 아무것도 부르지 않아야 한다 */
  const isMockCreation = (expression, file) => {
    let current = unwrap(expression);
    while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
      const method = current.expression.name.text;
      const receiver = current.expression.expression;
      if (isMockFunctionFactory(receiver, method)) {
        return current.arguments.every(isInertFunction);
      }
      const takesValues =
        MOCK_VALUE_SETTERS.has(method) && current.arguments.every((argument) => isSettled(argument, file));
      const takesInertFunction = MOCK_IMPLEMENTATION_SETTERS.has(method) && current.arguments.every(isInertFunction);
      if (!takesValues && !takesInertFunction) {
        return false;
      }
      current = unwrap(receiver);
    }
    return false;
  };

  /** 이름이 `vi.fn()` 으로 만든 상수를 가리키면 그 선언을 돌려준다 */
  const mockDeclarationOf = (identifier, file) => {
    const record = findDeclaration(identifier, file);
    const isMock = record?.type === 'const' && !record.depth && isMockCreation(record.declaration.initializer, file);
    return isMock ? record.declaration : null;
  };

  /** 인자가 실행 없이 정해진 값이거나 직접 만든 목인가 */
  const isSettled = (argument, file) => {
    const expression = unwrap(ts.isSpreadElement(argument) ? argument.expression : argument);
    if (ts.isIdentifier(expression) && mockDeclarationOf(expression, file)) {
      return true;
    }
    return !isFunctionLike(expression) && !containsUnknown(compute(expression, file));
  };

  /** 식이 목 자신, 목의 기록(`fn.mock.calls`), 목을 직접 부른 결과이면 그 목의 선언을 돌려준다 */
  const mockRootOf = (expression, file) => {
    let current = unwrap(expression);
    for (;;) {
      if (ts.isAwaitExpression(current) || ts.isPropertyAccessExpression(current)) {
        current = unwrap(current.expression);
      } else if (ts.isElementAccessExpression(current) && isSettled(current.argumentExpression, file)) {
        current = unwrap(current.expression);
      } else if (ts.isCallExpression(current) && current.arguments.every((argument) => isSettled(argument, file))) {
        current = unwrap(current.expression);
      } else {
        break;
      }
    }
    return ts.isIdentifier(current) ? mockDeclarationOf(current, file) : null;
  };

  // --- inert-test ------------------------------------------------------------

  const holdsInstanceOf = (actual, args, negated) => {
    if (negated || args.length !== 1 || actual === UNKNOWN) {
      return null;
    }
    const isObject = typeof actual === 'object' && actual !== null;
    const checks = {
      Function: actual === FUNCTION,
      Array: Array.isArray(actual),
      Object: isObject || actual === FUNCTION,
    };
    return checks[args[0].text] ?? null;
  };

  /** 단언 하나가 "실행 없이 정해진 값을 다시 적은 것"으로 증명되면 그 유형을, 아니면 null 을 돌려준다 */
  const classifyExpectation = (expectation, file, block) => {
    const { matcher, settled, subject, args, isPlain } = expectation;
    if (!isPlain) {
      return null;
    }
    const mock = mockRootOf(subject, file);
    if (mock) {
      // 블록 밖 목은 vi.mock 으로 테스트 대상에 꽂혀 있을 수 있다.
      const isOwn =
        isLocalTo(mock, block) && MOCK_MATCHERS.has(matcher) && args.every((argument) => isSettled(argument, file));
      return isOwn ? 'mock' : null;
    }
    const bare = unwrap(subject);
    // 그 자리에 적은 함수는 매처가 부를 수 있다(toThrow). 선언을 가리키는 이름만 본다.
    if (settled || isFunctionLike(bare)) {
      return null;
    }
    const isInstanceCheck = matcher === 'toBeInstanceOf';
    const isAccepted = (argument) =>
      isInstanceCheck ? ts.isIdentifier(argument) && isGlobal(argument, file) : isWrittenLiteral(argument, file, block);
    if (!args.every(isAccepted)) {
      return null;
    }
    const actual = compute(subject, file);
    // 렌더 결과는 실행해서 생긴 값이다. 그 존재를 단언하는 블록은 렌더를 돌리므로 inert 가 아니다.
    if (containsPresent(actual)) {
      return null;
    }
    const expected = isInstanceCheck ? [] : args.map((argument) => compute(argument, file));
    const proven = isInstanceCheck
      ? holdsInstanceOf(actual, args, expectation.negated)
      : holds(expectation, actual, expected);
    if (proven !== true) {
      return null;
    }
    const checksFunction =
      actual === FUNCTION || (ts.isTypeOfExpression(bare) && compute(bare.expression, file) === FUNCTION);
    if (checksFunction) {
      return 'existence';
    }
    return readsImport(subject, file) ? 'restatement' : 'tautology';
  };

  /** 문장이 직접 만든 목을 부르거나 값만 설정하는가. 테스트 대상을 실행하지 않는 문장이다 */
  const isOwnMockStatement = (expression, file, block) => {
    const bare = ts.isAwaitExpression(expression) ? expression.expression : expression;
    if (!ts.isCallExpression(bare)) {
      return false;
    }
    const called = mockRootOf(bare, file);
    if (called) {
      return isLocalTo(called, block);
    }
    const isSetter =
      ts.isPropertyAccessExpression(bare.expression) && MOCK_VALUE_SETTERS.has(bare.expression.name.text);
    const configured = isSetter ? mockRootOf(bare.expression.expression, file) : null;
    return Boolean(
      configured && isLocalTo(configured, block) && bare.arguments.every((argument) => isSettled(argument, file)),
    );
  };

  const isComputedValue = (value) => value !== UNKNOWN && !containsPresent(value);

  /** 블록이 expect 와 값 선언, 직접 만든 목 호출로만 이뤄졌고 모든 단언이 증명되면 그 유형을 돌려준다 */
  const classifyInertBlock = (block, file) => {
    const { callback } = block;
    if (callback.parameters.length > 0) {
      return null;
    }
    const statements = ts.isBlock(callback.body) ? [...callback.body.statements] : [callback.body];
    const kinds = new Set();
    for (const statement of statements) {
      if (ts.isEmptyStatement(statement)) {
        continue;
      }
      if (ts.isVariableStatement(statement)) {
        const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
        const isInert = statement.declarationList.declarations.every(
          (declaration) =>
            isConst &&
            declaration.initializer &&
            ts.isIdentifier(declaration.name) &&
            (isMockCreation(declaration.initializer, file) ||
              isComputedValue(computeIdentifier(declaration.name, file))),
        );
        if (!isInert) {
          return null;
        }
        continue;
      }
      const isExpressionBody = !ts.isBlock(callback.body);
      const expression = ts.isExpressionStatement(statement)
        ? statement.expression
        : isExpressionBody
          ? statement
          : null;
      if (!expression) {
        return null;
      }
      const expectation = readExpectation(expression, file);
      const kind = expectation ? classifyExpectation(expectation, file, block) : null;
      if (kind) {
        kinds.add(kind);
      } else if (expectation || !isOwnMockStatement(expression, file, block)) {
        return null;
      }
    }
    return ['restatement', 'existence', 'mock', 'tautology'].find((kind) => kinds.has(kind)) ?? null;
  };

  // --- vacuous-assertion -----------------------------------------------------

  /** 이름을 하나도 읽지 않는 식인가(`true`, `1 + 1`). `undefined` 같은 전역 값은 이름으로 치지 않는다 */
  const isNameless = (expression) => {
    let nameless = true;
    const visit = (node) => {
      if (ts.isIdentifier(node) && !GLOBAL_VALUES.has(node.text)) {
        nameless = false;
      }
      ts.forEachChild(node, visit);
    };
    visit(expression);
    return nameless;
  };

  /** 단언 대상이 늘 존재하는 렌더 결과(`render` 의 결과, container, baseElement 등)이고 매처가 존재만 본다 */
  const isAlwaysPresent = ({ subject, args, ...expectation }, file) => {
    if (args.length > 0) {
      return false;
    }
    const actual = compute(subject, file);
    return actual instanceof Present && holds(expectation, actual, []) === true;
  };

  /**
   * 무엇을 실행하든 결과가 정해져 있는 단언. 세 가지다.
   * 양쪽에 같은 식을 적었다(`expect(x).toBe(x)`). 이름 없이 적은 값끼리 비교했다(`expect(true).toBe(true)`).
   * 늘 존재하는 렌더 결과의 존재를 확인했다(`expect(container).toBeInTheDocument()`).
   */
  const findVacuousAssertions = (block, file) => {
    const { sourceFile } = file;
    const found = [];
    // `@ts-expect-error` 로 타입을 확인하는 테스트는 실행 시점에 단언할 것이 없어 자리 채우기 단언을 둔다.
    if (block.callback.getFullText(sourceFile).includes('@ts-expect-error')) {
      return found;
    }
    const visit = (node) => {
      const expectation = ts.isCallExpression(node) ? readExpectation(node, file) : null;
      if (expectation && expectation.isPlain && !expectation.settled && isAlwaysPresent(expectation, file)) {
        found.push({ node: expectation.node, reason: 'render-result' });
      } else if (expectation && expectation.isPlain && !expectation.settled && !hasExecution(expectation.subject)) {
        const { subject, args, matcher, negated } = expectation;
        const isSelfComparison =
          SELF_COMPARISON_MATCHERS.has(matcher) &&
          !negated &&
          args.length === 1 &&
          tokenKey(unwrap(subject), sourceFile) === tokenKey(unwrap(args[0]), sourceFile);
        const isWrittenOnly =
          isNameless(subject) &&
          args.every((argument) => !hasExecution(argument) && isNameless(argument)) &&
          holds(
            expectation,
            compute(subject, file),
            args.map((argument) => compute(argument, file)),
          ) === true;
        if (isSelfComparison || isWrittenOnly) {
          found.push({ node: expectation.node, reason: 'fixed-value' });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(block.callback.body);
    return found;
  };

  // --- duplicate-test --------------------------------------------------------

  const findDuplicates = (blocks, sourceFile) => {
    const seen = new Map();
    const duplicates = [];
    for (const block of blocks) {
      const body = block.callback?.body;
      // 제목이 반복 호출을 말하면 같은 본문을 일부러 한 번 더 돌리는 테스트다(모듈 상태가 남아 다른 경로를 탄다).
      const repeats = REPEATED_CALL_PATTERN.test(block.title);
      if (block.skipped || repeats || (ts.isBlock(body) && body.statements.length === 0)) {
        continue;
      }
      // 제목을 뺀 나머지 전부를 본다. 수식어(each 표), 콜백, 제한 시간과 옵션 인자까지 같아야 같은 테스트다.
      const rest = block.node.arguments.slice(1).map((argument) => tokenKey(argument, sourceFile));
      const key = [lexicalScopeOf(block.node).pos, tokenKey(block.node.expression, sourceFile), ...rest].join('\u0001');
      const first = seen.get(key);
      if (first) {
        duplicates.push({ block, first });
      } else {
        seen.set(key, block);
      }
    }
    return duplicates;
  };

  // --- source-text-read ------------------------------------------------------

  const isTypeOnlyImport = (clause) =>
    clause.isTypeOnly ||
    Boolean(
      !clause.name &&
      clause.namedBindings &&
      ts.isNamedImports(clause.namedBindings) &&
      clause.namedBindings.elements.length > 0 &&
      clause.namedBindings.elements.every((element) => element.isTypeOnly),
    );

  /** 저장소 파일을 텍스트로 읽는 import. 읽기만 하고 쓰지 않는 fs, glob 사용과, 소스 코드를 `?raw` 로 들여오는 것 */
  const findSourceReads = (file) => {
    const findings = [];
    const { sourceFile } = file;
    const writesFiles = FILE_WRITE_PATTERN.test(sourceFile.text);
    const readsFiles = FILE_READ_PATTERN.test(sourceFile.text);
    // 목으로 바꾼 모듈은 실제 파일을 읽지 않는다. `vi.mock(import('node:fs'))` 의 import 도 여기서 빠진다.
    const mocked = new Set(mockedModulesOf(sourceFile));
    const check = (node, specifier) => {
      if (mocked.has(specifier)) {
        return;
      }
      const bare = specifier.replace(/[?#].*$/u, '');
      const isRawSource =
        specifier.endsWith('?raw') && SOURCE_CODE_PATTERN.test(host.resolveModule(file.path, bare) ?? bare);
      const readsRepository =
        !writesFiles && ((FILE_MODULES.has(specifier) && readsFiles) || globModules.has(specifier));
      if (!isRawSource && !readsRepository) {
        return;
      }
      const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      const kind = isRawSource ? 'raw-import' : 'file-read';
      findings.push({ rule: 'source-text-read', kind, line: line + 1, column: character + 1, subject: specifier });
    };
    const visit = (node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        if (!node.importClause || !isTypeOnlyImport(node.importClause)) {
          check(node, node.moduleSpecifier.text);
        }
        return;
      }
      if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
        const callee = node.expression;
        const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire = ts.isIdentifier(callee) && callee.text === 'require' && isGlobal(callee, file);
        if (isDynamicImport || isRequire) {
          check(node, node.arguments[0].text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return findings;
  };

  // --- real-time-wait --------------------------------------------------------

  /** `resolve` 를 그대로 넘기거나 `() => resolve()` 처럼 부르기만 하는 타이머 콜백인가 */
  const resolvesWith = (callback, resolveName) => {
    if (!callback) {
      return false;
    }
    if (ts.isIdentifier(callback)) {
      return callback.text === resolveName;
    }
    if (!isFunctionLike(callback)) {
      return false;
    }
    let calls = false;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === resolveName) {
        calls = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(callback.body);
    return calls;
  };

  /** 목 구현이나 `queryFn` 안에서 응답을 늦추는 Promise 인가 */
  const isSimulatedLatency = (node) => {
    for (let current = node.parent; current && !ts.isSourceFile(current); current = current.parent) {
      if (!isFunctionLike(current)) {
        continue;
      }
      const { parent } = current;
      if (ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) {
        if (SIMULATED_LATENCY_PROPERTIES.has(parent.name.text)) {
          return true;
        }
      }
      if (ts.isCallExpression(parent) && parent.arguments.includes(current)) {
        const callee = parent.expression;
        if (ts.isPropertyAccessExpression(callee)) {
          const method = callee.name.text;
          if (MOCK_IMPLEMENTATION_SETTERS.has(method) || isMockFunctionFactory(callee.expression, method)) {
            return true;
          }
        }
      }
    }
    return false;
  };

  /**
   * 테스트가 실제 시간을 재우는 자리. `new Promise((resolve) => setTimeout(resolve, N))` 처럼 타이머로
   * 푸는 Promise 를 잡는다. 지연이 있으면 그만큼 실제로 기다리고(`sleep`), 0ms, setImmediate 는 "한 차례면
   * 끝나겠지" 라는 구현 순서에 기댄다(`tick`). 가짜 타이머를 쓰는 파일의 목 응답 지연은 시계가 넘기므로 뺀다.
   */
  const findRealTimeWaits = (file, blocks) => {
    const findings = [];
    const { sourceFile } = file;
    const usesFakeTimers = FAKE_TIMERS_PATTERN.test(sourceFile.text);
    const subjectOf = (node) => {
      const block = blocks.find(
        (candidate) => candidate.callback && candidate.callback.pos <= node.pos && node.end <= candidate.callback.end,
      );
      if (block) {
        return block.titlePath;
      }
      for (let current = node.parent; current && !ts.isSourceFile(current); current = current.parent) {
        if ((ts.isVariableDeclaration(current) || ts.isFunctionDeclaration(current)) && current.name) {
          return current.name.getText(sourceFile);
        }
        if (ts.isCallExpression(current) && ts.isIdentifier(current.expression)) {
          return current.expression.text;
        }
      }
      return '(module)';
    };
    const kindOf = (timerCall) => {
      if (timerCall.expression.text === 'setImmediate') {
        return 'tick';
      }
      const delay = timerCall.arguments[1];
      if (!delay) {
        return 'tick';
      }
      return ts.isNumericLiteral(delay) && Number(delay.text) === 0 ? 'tick' : 'sleep';
    };
    const visit = (node) => {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'Promise' &&
        isGlobal(node.expression, file)
      ) {
        const executor = node.arguments?.[0];
        const resolveParameter = executor && isFunctionLike(executor) ? executor.parameters[0] : undefined;
        if (resolveParameter && ts.isIdentifier(resolveParameter.name)) {
          const resolveName = resolveParameter.name.text;
          let timerCall;
          const findTimer = (child) => {
            if (
              !timerCall &&
              ts.isCallExpression(child) &&
              ts.isIdentifier(child.expression) &&
              TIMER_FUNCTIONS.has(child.expression.text) &&
              isGlobal(child.expression, file) &&
              resolvesWith(child.arguments[0], resolveName)
            ) {
              timerCall = child;
              return;
            }
            ts.forEachChild(child, findTimer);
          };
          findTimer(executor.body);
          if (timerCall && !(usesFakeTimers && isSimulatedLatency(node))) {
            const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
            findings.push({
              rule: 'real-time-wait',
              kind: kindOf(timerCall),
              line: line + 1,
              column: character + 1,
              subject: subjectOf(node),
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return findings;
  };

  // --- i18n-literal-assertion ------------------------------------------------

  /** 테스트가 import 한 픽스처, 목 모듈의 글자. 여기 있는 문장은 테스트가 넣은 데이터다 */
  const fixtureTexts = (file) =>
    file.sourceFile.statements
      .filter((statement) => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier))
      .map((statement) => host.resolveModule(file.path, statement.moduleSpecifier.text))
      .filter((targetPath) => targetPath && fixturePattern.test(targetPath))
      .map((targetPath) => collapseSpaces(host.readFile(targetPath) ?? ''));

  /** 쿼리 이름을 가진 호출이 Testing Library 의 것인가. 파일에서 직접 정의한 같은 이름의 함수는 아니다 */
  const isLibraryQuery = (callee, file) => {
    if (!ts.isIdentifier(callee)) {
      return true;
    }
    const record = findDeclaration(callee, file);
    return !record || record.type === 'import' || Boolean(record.depth);
  };

  /**
   * 문구 카탈로그의 문장과 글자까지 같은 문자열을 화면 쿼리나 화면 글자 매처에 적은 곳.
   * 같은 문장이 테스트의 다른 글자(문자열, JSX, 템플릿, import 한 픽스처)에 있으면 테스트가 넣은 데이터라 건너뛴다.
   */
  const findCopyAssertions = (file) => {
    if (i18nMessages.size === 0) {
      return [];
    }
    const { sourceFile } = file;
    const inAssertion = [];
    const written = [];
    const visit = (node, asserting) => {
      let next = asserting;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : ts.isIdentifier(callee)
            ? callee.text
            : '';
        const isQuery = COPY_QUERY_PATTERN.test(name) && isLibraryQuery(callee, file);
        const isMatcher = COPY_MATCHERS.has(name) && Boolean(readExpectation(node, file));
        if (isQuery || isMatcher) {
          ts.forEachChild(callee, (child) => visit(child, asserting));
          for (const argument of node.arguments) {
            visit(argument, true);
          }
          return;
        }
        const testCallee = readTestCallee(callee);
        if (testCallee && (TEST_BASES.has(testCallee.base) || SUITE_BASES.has(testCallee.base))) {
          // 제목은 사람이 읽는 설명이다. 테스트가 넣은 데이터가 아니다.
          ts.forEachChild(callee, (child) => visit(child, false));
          for (const argument of node.arguments.slice(1)) {
            visit(argument, false);
          }
          return;
        }
        next = false;
      } else if (isFunctionLike(node)) {
        next = false;
      }
      if (asserting && ts.isStringLiteralLike(node) && i18nMessages.has(node.text)) {
        inAssertion.push(node);
      } else if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateLiteralToken(node)) {
        written.push(collapseSpaces(node.text.replaceAll('&nbsp;', ' ')));
      }
      ts.forEachChild(node, (child) => visit(child, next));
    };
    visit(sourceFile, false);
    if (inAssertion.length === 0) {
      return [];
    }
    const fixtures = fixtureTexts(file);
    // 화면은 공백을 접어 보여 주므로 접은 뒤 비교한다. 낱말을 조각내 이어 붙인 데이터도 있어 낱말 단위로도 본다.
    const isTestData = (text) => {
      const sentence = collapseSpaces(text);
      const words = sentence.split(' ');
      const isAssembled = words.length > 1 && words.every((word) => written.some((other) => other.includes(word)));
      return isAssembled || [...written, ...fixtures].some((other) => other.includes(sentence));
    };
    return inAssertion
      .filter((node) => !isTestData(node.text))
      .map((node) => {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        return { rule: 'i18n-literal-assertion', line: line + 1, column: character + 1, subject: node.text };
      });
  };

  /**
   * 테스트 파일 하나의 진단을 돌려준다.
   * @returns {{
   *   rule: string, line: number, column: number, subject: string,
   *   kind?: string, duplicateOf?: { line: number, title: string },
   * }[]}
   *   `subject` 는 기준선 지문에 쓰는 줄번호 없는 식별자다(테스트 제목 경로, import 대상, 문구).
   *   규칙별 `kind` 는 `RULES` 의 주석에 있다
   */
  const analyzeTestFile = (filePath) => {
    const file = getFile(filePath);
    if (!file) {
      return [];
    }
    const { sourceFile } = file;
    const blocks = collectBlocks(file);
    markTestFile(file, collectTaint(file, blocks));
    const findings = [
      ...(enabled.has('source-text-read') ? findSourceReads(file) : []),
      ...(enabled.has('i18n-literal-assertion') ? findCopyAssertions(file) : []),
      ...(enabled.has('real-time-wait') ? findRealTimeWaits(file, blocks) : []),
    ];
    const positionOf = (node) => {
      const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      return { line: line + 1, column: character + 1 };
    };
    const duplicated = new Set();
    const duplicates = enabled.has('duplicate-test') ? findDuplicates(blocks, sourceFile) : [];
    for (const { block, first } of duplicates) {
      duplicated.add(block);
      findings.push({
        rule: 'duplicate-test',
        ...positionOf(block.node),
        subject: block.titlePath,
        duplicateOf: { line: positionOf(first.node).line, title: first.title },
      });
    }
    for (const block of blocks) {
      if (block.skipped || duplicated.has(block)) {
        continue;
      }
      // inert-test 를 꺼도 그 블록은 vacuous-assertion 대상이 아니다(고칠 테스트가 아니라 지울 테스트다).
      const kind =
        enabled.has('inert-test') || enabled.has('vacuous-assertion') ? classifyInertBlock(block, file) : null;
      if (kind) {
        if (enabled.has('inert-test')) {
          findings.push({ rule: 'inert-test', kind, ...positionOf(block.node), subject: block.titlePath });
        }
        continue;
      }
      if (!enabled.has('vacuous-assertion')) {
        continue;
      }
      for (const { node, reason } of findVacuousAssertions(block, file)) {
        findings.push({ rule: 'vacuous-assertion', kind: reason, ...positionOf(node), subject: block.titlePath });
      }
    }
    return findings.sort((left, right) => left.line - right.line || left.column - right.column);
  };

  /** 파일의 테스트 블록 제목 경로(describe > it). 건너뛴 블록도 포함한다 */
  const listTestBlocks = (filePath) => {
    const file = getFile(filePath);
    return file ? collectBlocks(file).map((block) => block.titlePath) : [];
  };

  return { analyzeTestFile, listTestBlocks };
};
