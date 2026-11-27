/**
 * 실행 없이 계산한 값을 담는 표식과, 그 값만으로 단언이 성립하는지 따지는 비교.
 *
 * `static-evaluator.mjs` 가 식을 값으로 만들고, 여기서 그 값을 vitest 매처의 뜻대로 비교한다.
 * 결과는 true, false, null(모른다) 셋 중 하나다. 판정하지 못하면 null 이고, 규칙은 null 을 통과로 본다.
 */

/** 계산하지 못한 값. 객체, 배열 안에 들어 있을 수 있고, 닿은 단언은 판정하지 않는다 */
const UNKNOWN = Symbol('unknown');
/** 함수, 클래스 값. 부르지 않는 한 데이터로 다룬다 */
const FUNCTION = Symbol('function');

/** `expect.any(String)` 같은 비대칭 매처를 계산 결과로 들고 다니는 표식 */
class Asymmetric {
  constructor(type, sample) {
    this.type = type;
    this.sample = sample;
  }
}

/**
 * 실행 결과로 반드시 존재하는 객체. 내용은 모르고, 알려진 멤버(`members`)만 읽을 수 있다.
 * Testing Library 의 `render` 결과와 그 `container` 가 그렇다. `inDocument` 는 문서에 붙어 있는지(true, null).
 */
class Present {
  constructor({ inDocument = null, members = {} } = {}) {
    this.inDocument = inDocument;
    this.members = members;
  }
}

/** 판정할 수 없는 비교를 만났을 때 던진다. 잡은 쪽은 "모른다"로 처리한다 */
class Undecidable extends Error {}

/** 값이 있는지, 참인지만 보는 매처. 부정해도 뜻이 같은 종류라 `not` 을 허용한다 */
const PRESENCE_MATCHERS = new Set(['toBeDefined', 'toBeUndefined', 'toBeNull', 'toBeTruthy', 'toBeFalsy', 'toBeNaN']);

const isPrimitive = (value) => value === null || (typeof value !== 'object' && typeof value !== 'symbol');
const isPlainObject = (value) =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Asymmetric) &&
  !(value instanceof Present) &&
  !(value instanceof RegExp);
const typeOf = (value) => (value === FUNCTION ? 'function' : typeof value);

/** 내용을 모르는 Present 도 모르는 값으로 친다. 존재만 증명할 수 있다 */
const containsUnknown = (value, seen = new Set()) => {
  if (value === UNKNOWN || value instanceof Present) {
    return true;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return false;
  }
  seen.add(value);
  return Object.values(value instanceof Asymmetric ? { sample: value.sample } : value).some((item) =>
    containsUnknown(item, seen),
  );
};

/** 값 안에 Present 가 들어 있는가. 렌더처럼 실행해야 생기는 값이 닿았다는 뜻이다 */
const containsPresent = (value, seen = new Set()) => {
  if (value instanceof Present) {
    return true;
  }
  if (typeof value !== 'object' || value === null || seen.has(value) || value instanceof Asymmetric) {
    return false;
  }
  seen.add(value);
  return Object.values(value).some((item) => containsPresent(item, seen));
};

const matchesAsymmetric = (actual, expected, strict) => {
  if (expected.type === 'anything') {
    return actual !== null && actual !== undefined;
  }
  if (expected.type === 'any') {
    const checks = {
      String: () => typeof actual === 'string',
      Number: () => typeof actual === 'number',
      Boolean: () => typeof actual === 'boolean',
      Function: () => actual === FUNCTION,
      Array: () => Array.isArray(actual),
      Object: () => typeof actual === 'object' && actual !== null,
    };
    const check = checks[expected.sample];
    if (!check) {
      throw new Undecidable();
    }
    return check();
  }
  if (expected.type === 'stringContaining') {
    return typeof actual === 'string' && typeof expected.sample === 'string' && actual.includes(expected.sample);
  }
  if (expected.type === 'arrayContaining') {
    return (
      Array.isArray(actual) &&
      Array.isArray(expected.sample) &&
      expected.sample.every((item) => actual.some((candidate) => isEqual(candidate, item, strict)))
    );
  }
  return isPlainObject(actual) && isSubset(actual, expected.sample, strict);
};

/** vitest 의 toEqual(strict=false), toStrictEqual(strict=true) 과 같은 뜻의 비교. 모르는 값을 만나면 던진다 */
const isEqual = (actual, expected, strict) => {
  if (expected instanceof Asymmetric) {
    return matchesAsymmetric(actual, expected, strict);
  }
  const undecidable = [UNKNOWN, FUNCTION];
  if (
    undecidable.includes(actual) ||
    undecidable.includes(expected) ||
    actual instanceof Present ||
    expected instanceof Present ||
    actual instanceof RegExp ||
    expected instanceof RegExp
  ) {
    throw new Undecidable();
  }
  if (isPrimitive(actual) || isPrimitive(expected)) {
    return Object.is(actual, expected);
  }
  if (Array.isArray(actual) || Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      Array.isArray(expected) &&
      actual.length === expected.length &&
      actual.every((item, index) => isEqual(item, expected[index], strict))
    );
  }
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  return [...keys].every((key) => {
    const hasBoth = Object.hasOwn(actual, key) && Object.hasOwn(expected, key);
    if (!hasBoth && strict) {
      return false;
    }
    return isEqual(actual[key], expected[key], strict);
  });
};

/** toMatchObject 의 뜻: expected 에 적은 것이 actual 에 모두 같은 값으로 있다 */
const isSubset = (actual, expected, strict) => {
  if (expected instanceof Asymmetric || !isPlainObject(expected)) {
    return isEqual(actual, expected, strict);
  }
  if (actual === UNKNOWN || actual instanceof Present) {
    throw new Undecidable();
  }
  return (
    isPlainObject(actual) &&
    Object.keys(expected).every((key) => Object.hasOwn(actual, key) && isSubset(actual[key], expected[key], strict))
  );
};

const holdsProperty = (actual, expected) => {
  const [first, second] = expected;
  const path = Array.isArray(first)
    ? first
    : typeof first === 'string' && !/[[\]]/u.test(first)
      ? first.split('.')
      : null;
  if (!path) {
    return null;
  }
  let current = actual;
  for (const key of path) {
    if (current === UNKNOWN || current instanceof Present) {
      return null;
    }
    if (!isPlainObject(current) || !Object.hasOwn(current, key)) {
      return false;
    }
    current = current[key];
  }
  if (expected.length === 1) {
    return current === UNKNOWN ? null : true;
  }
  return isEqual(current, second, false);
};

const holdsValue = ({ matcher, readsLength }, actual, expected) => {
  const [first] = expected;
  switch (matcher) {
    case 'toBe':
      return isPrimitive(actual) && isPrimitive(first) && expected.length === 1 ? Object.is(actual, first) : null;
    case 'toEqual':
    case 'toStrictEqual':
      return expected.length === 1 ? isEqual(actual, first, matcher === 'toStrictEqual') : null;
    case 'toHaveLength':
      return typeof actual === 'string' || Array.isArray(actual) ? actual.length === first : null;
    case 'toContain':
      if (typeof actual === 'string') {
        return typeof first === 'string' ? actual.includes(first) : null;
      }
      if (!Array.isArray(actual) || !isPrimitive(first)) {
        return null;
      }
      return actual.some((item) => Object.is(item, first)) || (actual.includes(UNKNOWN) ? null : false);
    case 'toContainEqual':
      return Array.isArray(actual) ? actual.some((item) => isEqual(item, first, false)) : null;
    case 'toMatchObject':
      return isPlainObject(actual) && isPlainObject(first) ? isSubset(actual, first, false) : null;
    case 'toHaveProperty':
      return holdsProperty(actual, expected);
    case 'toBeOneOf':
      return Array.isArray(first) ? first.some((item) => isEqual(actual, item, false)) : null;
    case 'toBeTypeOf':
      return typeof first === 'string' ? typeOf(actual) === first : null;
    case 'toBeGreaterThan':
    case 'toBeGreaterThanOrEqual': {
      // `X.length` 가 0 보다 크다는 것만 본다. "비어 있지 않다"는 존재 확인이다. 그 밖의 대소 비교는 제약이다.
      const floor = matcher === 'toBeGreaterThan' ? 0 : 1;
      return readsLength && typeof actual === 'number' && first === floor ? actual > 0 : null;
    }
    default:
      return null;
  }
};

/**
 * 계산한 값만으로 단언이 성립하는가. true, false, null(모른다) 중 하나를 돌려준다.
 * 여기서 다루지 않는 매처는 모른다로 둔다. 부정, 대소 비교, 정규식은 값에 거는 제약이라 일부러 다루지 않는다.
 * 상수가 범위를 벗어나거나 금지한 값이 되는 것을 막는 가드일 수 있다.
 */
const holds = (expectation, actual, expected) => {
  const { matcher, negated } = expectation;
  if (actual === UNKNOWN) {
    return null;
  }
  if (PRESENCE_MATCHERS.has(matcher)) {
    const results = {
      toBeDefined: actual !== undefined,
      toBeUndefined: actual === undefined,
      toBeNull: actual === null,
      toBeTruthy: actual === FUNCTION || Boolean(actual),
      toBeFalsy: actual !== FUNCTION && !actual,
      toBeNaN: Number.isNaN(actual),
    };
    return results[matcher] !== negated;
  }
  // jest-dom 매처. 문서에 붙어 있다고 알려진 노드만 판정한다.
  if (matcher === 'toBeInTheDocument' && expected.length === 0) {
    return actual instanceof Present && actual.inDocument === true ? !negated : null;
  }
  if (negated || expected.some((value) => value === UNKNOWN || value instanceof RegExp)) {
    return null;
  }
  try {
    return holdsValue(expectation, actual, expected);
  } catch (error) {
    if (error instanceof Undecidable) {
      return null;
    }
    throw error;
  }
};

export {
  Asymmetric,
  containsPresent,
  containsUnknown,
  FUNCTION,
  holds,
  isPlainObject,
  isPrimitive,
  Present,
  typeOf,
  UNKNOWN,
};
