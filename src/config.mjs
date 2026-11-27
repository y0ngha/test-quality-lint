/**
 * 설정 파일(`test-value-guard.config.json`)을 읽고 기본값을 채운다. 모든 경로는 작업 디렉터리 기준이다.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const CONFIG_FILE = 'test-value-guard.config.json';

const DEFAULTS = {
  include: ['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
  exclude: ['**/node_modules', '**/dist', '**/build', '**/coverage', '**/.git'],
  baseline: 'test-value-baseline.json',
  tsconfig: 'tsconfig.json',
};

const STRING_ARRAY_KEYS = ['include', 'exclude', 'rules', 'globModules'];
const STRING_KEYS = ['baseline', 'tsconfig', 'fixtureModulePattern'];
const KNOWN_KEYS = new Set([...STRING_ARRAY_KEYS, ...STRING_KEYS, 'i18n']);

const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

const validate = (config, source) => {
  const fail = (message) => {
    throw new Error(`${source}: ${message}`);
  };
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    fail('must be a JSON object');
  }
  for (const key of Object.keys(config)) {
    if (!KNOWN_KEYS.has(key)) {
      fail(`unknown key "${key}"`);
    }
  }
  for (const key of STRING_ARRAY_KEYS) {
    if (key in config && !isStringArray(config[key])) {
      fail(`"${key}" must be an array of strings`);
    }
  }
  for (const key of STRING_KEYS) {
    if (key in config && typeof config[key] !== 'string') {
      fail(`"${key}" must be a string`);
    }
  }
  if ('i18n' in config) {
    const { file, locale, minLength, match } = config.i18n ?? {};
    if (typeof file !== 'string') {
      fail('"i18n.file" must be a string');
    }
    if (locale !== undefined && typeof locale !== 'string') {
      fail('"i18n.locale" must be a string');
    }
    if (minLength !== undefined && !Number.isInteger(minLength)) {
      fail('"i18n.minLength" must be an integer');
    }
    if (match !== undefined && typeof match !== 'string') {
      fail('"i18n.match" must be a string');
    }
  }
};

/** `configPath` 를 주면 그 파일이 있어야 하고, 주지 않으면 기본 이름의 파일이 있을 때만 읽는다 */
export const loadConfig = (root, configPath) => {
  const target = path.resolve(root, configPath ?? CONFIG_FILE);
  if (!existsSync(target)) {
    if (configPath) {
      throw new Error(`Config not found: ${configPath}`);
    }
    return { ...DEFAULTS, tsconfigRequired: false };
  }
  const source = path.relative(root, target) || target;
  let config;
  try {
    config = JSON.parse(readFileSync(target, 'utf8'));
  } catch (error) {
    throw new Error(`${source}: ${error.message}`);
  }
  validate(config, source);
  return { ...DEFAULTS, ...config, tsconfigRequired: 'tsconfig' in config };
};

/**
 * 문구 카탈로그 JSON 에서 문장을 모은다. 중첩 객체와 배열의 문자열 잎을 모두 본다.
 * `minLength` 보다 짧은 낱말과 `match`(정규식)에 맞지 않는 문구는 픽스처 값과 우연히 겹치기 쉬워 뺀다.
 */
export const loadI18nMessages = (root, { file, locale, minLength = 4, match }) => {
  const pattern = match === undefined ? null : new RegExp(match, 'u');
  let catalog = JSON.parse(readFileSync(path.resolve(root, file), 'utf8'));
  if (locale !== undefined) {
    if (typeof catalog !== 'object' || catalog === null || !(locale in catalog)) {
      throw new Error(`${file}: locale "${locale}" not found`);
    }
    catalog = catalog[locale];
  }
  const messages = new Set();
  const visit = (value) => {
    if (typeof value === 'string') {
      if (value.length >= minLength && (!pattern || pattern.test(value))) {
        messages.add(value);
      }
    } else if (typeof value === 'object' && value !== null) {
      Object.values(value).forEach(visit);
    }
  };
  visit(catalog);
  return messages;
};
