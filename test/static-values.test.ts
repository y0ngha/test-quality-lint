/**
 * 계산한 값만으로 단언이 성립하는지 따지는 비교를 매처별로 고정한다.
 *
 * `null`(모른다)은 규칙이 통과로 보는 값이다. 그래서 "판정하면 안 되는 경우가 null 인가"를
 * "참, 거짓이 맞는가"만큼 적는다.
 */
import { describe, expect, it } from 'vitest';

import {
  Asymmetric,
  containsPresent,
  containsUnknown,
  FUNCTION,
  holds,
  Present,
  UNKNOWN,
} from '../src/engine/static-values.mjs';

const check = (matcher: string, actual: unknown, expected: unknown[] = [], extra: Record<string, unknown> = {}) =>
  holds({ matcher, negated: false, ...extra }, actual, expected);

describe('holds: 존재 매처', () => {
  it.each([
    ['toBeDefined', 1, true],
    ['toBeDefined', undefined, false],
    ['toBeUndefined', undefined, true],
    ['toBeNull', null, true],
    ['toBeTruthy', FUNCTION, true],
    ['toBeFalsy', FUNCTION, false],
    ['toBeFalsy', '', true],
    ['toBeNaN', Number.NaN, true],
  ])('%s(%s) 는 %s', (matcher, actual, result) => {
    expect(check(matcher, actual)).toBe(result);
  });

  it('부정해도 판정한다', () => {
    expect(check('toBeDefined', 1, [], { negated: true })).toBe(false);
  });

  it('값을 모르면 판정하지 않는다', () => {
    expect(check('toBeDefined', UNKNOWN)).toBeNull();
  });
});

describe('holds: 값 비교', () => {
  it('toBe 는 원시값을 Object.is 로 비교하고 객체는 판정하지 않는다', () => {
    expect(check('toBe', Number.NaN, [Number.NaN])).toBe(true);
    expect(check('toBe', 0, [-0])).toBe(false);
    expect(check('toBe', { a: 1 }, [{ a: 1 }])).toBeNull();
  });

  it('toEqual 은 undefined 키를 무시하고 toStrictEqual 은 구분한다', () => {
    expect(check('toEqual', { a: 1, b: undefined }, [{ a: 1 }])).toBe(true);
    expect(check('toStrictEqual', { a: 1, b: undefined }, [{ a: 1 }])).toBe(false);
    expect(check('toEqual', [1, [2]], [[1, [2]]])).toBe(true);
    expect(check('toEqual', [1], [[1, 2]])).toBe(false);
  });

  it('함수, 정규식, Present 가 비교에 닿으면 판정하지 않는다', () => {
    expect(check('toEqual', { run: FUNCTION }, [{ run: FUNCTION }])).toBeNull();
    expect(check('toEqual', [new RegExp('', 'u')], [[new RegExp('', 'u')]])).toBeNull();
    expect(check('toEqual', new Present(), [{}])).toBeNull();
  });

  it('부정, 모르는 기대값, 정규식 기대값은 제약이라 판정하지 않는다', () => {
    expect(check('toBe', 1, [2], { negated: true })).toBeNull();
    expect(check('toEqual', 1, [UNKNOWN])).toBeNull();
    expect(check('toMatch', 'a', [new RegExp('', 'u')])).toBeNull();
  });

  it('다루지 않는 매처는 판정하지 않는다', () => {
    expect(check('toBeCloseTo', 1, [1])).toBeNull();
  });
});

describe('holds: 비대칭 매처', () => {
  it.each([
    [new Asymmetric('any', 'String'), 'x', true],
    [new Asymmetric('any', 'Function'), FUNCTION, true],
    [new Asymmetric('any', 'Array'), {}, false],
    [new Asymmetric('anything'), null, false],
    [new Asymmetric('stringContaining', 'b'), 'abc', true],
    [new Asymmetric('arrayContaining', [2]), [1, 2], true],
    [new Asymmetric('arrayContaining', [3]), [1, 2], false],
    [new Asymmetric('objectContaining', { a: 1 }), { a: 1, b: 2 }, true],
  ])('%o 와 %o 는 %s', (asymmetric, actual, result) => {
    expect(check('toEqual', actual, [asymmetric])).toBe(result);
  });

  it('알 수 없는 생성자의 any 는 판정하지 않는다', () => {
    expect(check('toEqual', new Map(), [new Asymmetric('any', 'Map')])).toBeNull();
  });
});

describe('holds: 모양 매처', () => {
  it('toHaveLength 는 문자열, 배열만 본다', () => {
    expect(check('toHaveLength', 'ab', [2])).toBe(true);
    expect(check('toHaveLength', [1], [2])).toBe(false);
    expect(check('toHaveLength', { length: 2 }, [2])).toBeNull();
  });

  it('toContain 은 모르는 원소가 있으면 없다고 하지 않는다', () => {
    expect(check('toContain', 'abc', ['b'])).toBe(true);
    expect(check('toContain', [1, UNKNOWN], [1])).toBe(true);
    expect(check('toContain', [1, UNKNOWN], [2])).toBeNull();
    expect(check('toContain', [1], [2])).toBe(false);
  });

  it('toHaveProperty 는 점 경로와 배열 경로를 따라가고 대괄호 경로는 판정하지 않는다', () => {
    const value = { a: { b: 1 } };
    expect(check('toHaveProperty', value, ['a.b'])).toBe(true);
    expect(check('toHaveProperty', value, [['a', 'b'], 1])).toBe(true);
    expect(check('toHaveProperty', value, ['a.c'])).toBe(false);
    expect(check('toHaveProperty', value, ['a[0]'])).toBeNull();
    expect(check('toHaveProperty', { a: UNKNOWN }, ['a.b'])).toBeNull();
  });

  it('toMatchObject 는 적은 키만 본다', () => {
    expect(check('toMatchObject', { a: 1, b: { c: 2, d: 3 } }, [{ b: { c: 2 } }])).toBe(true);
    expect(check('toMatchObject', { a: 1 }, [{ b: 1 }])).toBe(false);
  });

  it('toBeOneOf, toBeTypeOf', () => {
    expect(check('toBeOneOf', 'b', [['a', 'b']])).toBe(true);
    expect(check('toBeTypeOf', FUNCTION, ['function'])).toBe(true);
  });

  it('대소 비교는 길이가 0 보다 크다는 것만 판정한다', () => {
    expect(check('toBeGreaterThan', 2, [0], { readsLength: true })).toBe(true);
    expect(check('toBeGreaterThanOrEqual', 2, [1], { readsLength: true })).toBe(true);
    expect(check('toBeGreaterThan', 2, [0])).toBeNull();
    expect(check('toBeGreaterThan', 2, [1], { readsLength: true })).toBeNull();
  });
});

describe('holds: toBeInTheDocument', () => {
  it('문서에 붙어 있다고 알려진 Present 만 판정한다', () => {
    expect(check('toBeInTheDocument', new Present({ inDocument: true }))).toBe(true);
    expect(check('toBeInTheDocument', new Present({ inDocument: true }), [], { negated: true })).toBe(false);
    expect(check('toBeInTheDocument', new Present())).toBeNull();
    expect(check('toBeInTheDocument', {})).toBeNull();
  });
});

describe('containsUnknown, containsPresent', () => {
  it('안쪽까지 찾고 순환 참조에서 멈춘다', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(containsUnknown({ a: [UNKNOWN] })).toBe(true);
    expect(containsUnknown(new Asymmetric('objectContaining', { a: UNKNOWN }))).toBe(true);
    expect(containsUnknown(new Present())).toBe(true);
    expect(containsUnknown(cyclic)).toBe(false);
    expect(containsPresent({ a: [new Present()] })).toBe(true);
    expect(containsPresent(new Asymmetric('objectContaining', { a: new Present() }))).toBe(false);
    expect(containsPresent(cyclic)).toBe(false);
  });
});
