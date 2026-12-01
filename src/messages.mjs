/**
 * 진단을 사람이 읽는 문구로 바꾼다. 엔진은 `rule`, `kind` 같은 코드만 돌려준다.
 */

export const RULE_MESSAGES = {
  'inert-test': 'Test executes nothing',
  'vacuous-assertion': 'Assertion is always true',
  'duplicate-test': 'Test duplicates another test in the same scope',
  'source-text-read': 'Test reads repository files as text',
  'i18n-literal-assertion': 'Test asserts a translated sentence instead of its message id',
  'real-time-wait': 'Test waits real time on a timer',
};

const KIND_DETAILS = {
  'inert-test': {
    restatement:
      'It only compares an imported constant with a value retyped in the test. Delete it, or run the code and assert the result',
    existence: 'It only checks that a function or class is defined. The type checker already fails if it is missing',
    tautology: 'It compares values written in the test. It passes whatever the source does',
    mock: 'It calls a mock it just created and asserts only that mock',
  },
  'real-time-wait': {
    sleep:
      'The test gets that much slower and its result shifts with load. Wait for the result with `findBy` / `waitFor(condition)`, or turn on fake timers and flush them with `vi.runOnlyPendingTimers()` / `jest.runOnlyPendingTimers()`',
    tick: 'It relies on the code finishing within one turn of the event loop. One more async step breaks it silently. Wait for the result with `findBy` / `waitFor(condition)`',
  },
  'vacuous-assertion': {
    'fixed-value':
      'Keep the test and fix this assertion. Assert the result, or use `expect(() => ...).not.toThrow()` / `await expect(promise).resolves` for "does not throw"',
    'render-result':
      'A `render` result and its container/baseElement always exist. Query the element that must appear, or use `expect(() => render(...)).not.toThrow()`',
  },
};

/** 진단 하나의 상세 문구 */
export const describeFinding = (finding) => {
  switch (finding.rule) {
    case 'duplicate-test':
      return `Same body as test "${finding.duplicateOf.title}" on line ${finding.duplicateOf.line}`;
    case 'source-text-read':
      return finding.kind === 'raw-import'
        ? 'Importing source code as a string with `?raw` does not protect behavior'
        : `Reading repository files with \`${finding.subject}\` does not protect behavior. Import fixtures instead`;
    case 'i18n-literal-assertion':
      return 'The catalog is the source of truth for copy. Assert the message id instead of the sentence';
    default:
      return KIND_DETAILS[finding.rule][finding.kind];
  }
};
