/**
 * 테스트 러너를 알아보는 기준. vitest 와 jest 를 함께 본다.
 *
 * 평가기(`expect` 판정), 규칙(직접 만든 목), 렌더 결과(라이브러리 목)가 같은 기준을 써야 한다.
 * 한쪽만 jest 를 알면 그 러너에서 판정이 엇갈린다.
 */
import ts from '@typescript/typescript6';

/** `expect` 를 내보내는 모듈. 전역 `expect` 도 같은 것으로 본다 */
export const EXPECT_MODULES = new Set(['vitest', '@jest/globals']);
/** `fn()`, `mock()` 을 가진 러너 객체 */
export const MOCK_OBJECTS = new Set(['vi', 'jest']);
/** 모듈을 목으로 바꾸는 메서드 */
const MODULE_MOCK_METHODS = new Set(['mock', 'doMock', 'unstable_mockModule']);

/** `vi.fn`, `jest.fn` 인가 */
export const isMockFunctionFactory = (receiver, method) =>
  ts.isIdentifier(receiver) && MOCK_OBJECTS.has(receiver.text) && method === 'fn';

/**
 * 파일이 모듈 목으로 바꾼 specifier 목록. `vi.mock('x')`, `jest.mock('x')`, `vi.mock(import('x'))` 를 본다.
 * 글자로 확인할 수 없는 인자(변수, 템플릿)는 목록에 넣지 않는다.
 */
export const mockedModulesOf = (sourceFile) => {
  const specifiers = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      MOCK_OBJECTS.has(node.expression.expression.text) &&
      MODULE_MOCK_METHODS.has(node.expression.name.text) &&
      node.arguments.length > 0
    ) {
      const [first] = node.arguments;
      if (ts.isStringLiteralLike(first)) {
        specifiers.push(first.text);
      } else if (
        ts.isCallExpression(first) &&
        first.expression.kind === ts.SyntaxKind.ImportKeyword &&
        first.arguments.length > 0 &&
        ts.isStringLiteralLike(first.arguments[0])
      ) {
        specifiers.push(first.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specifiers;
};
