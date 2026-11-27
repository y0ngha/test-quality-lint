/**
 * CLI 를 실제 프로세스로 돌려 설정 읽기, 모듈 해석, 기준선 대조를 함께 고정한다.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/cli.mjs');
const INERT = "import { X } from './x';\nit('t', () => { expect(X.a).toBe(1); });";

const roots: string[] = [];

/** 임시 디렉터리에 파일을 만들고 그 경로를 돌려준다 */
const createRepo = (files: Record<string, string>) => {
  const root = mkdtempSync(path.join(tmpdir(), 'test-value-guard-'));
  roots.push(root);
  writeFiles(root, files);
  return root;
};

const writeFiles = (root: string, files: Record<string, string>) => {
  for (const [filePath, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, filePath)), { recursive: true });
    writeFileSync(path.join(root, filePath), text);
  }
};

const run = (root: string, ...args: string[]) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
};

const scanJson = (root: string, ...args: string[]) => {
  const { code, stdout, stderr } = run(root, 'scan', '--json', ...args);
  expect(stderr).toBe('');
  expect(code).toBe(0);
  return JSON.parse(stdout).map((finding: { filePath: string; rule: string; subject: string }) => [
    finding.filePath,
    finding.rule,
    finding.subject,
  ]);
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('모듈 해석', () => {
  it('tsconfig 의 extends 와 paths 를 따라 별칭 import 를 푼다', () => {
    const root = createRepo({
      'tsconfig.base.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
      'tsconfig.json': JSON.stringify({ extends: './tsconfig.base.json' }),
      'src/x.ts': 'export const X = { a: 1 };',
      'src/a.test.ts': "import { X } from '@/x';\nit('t', () => { expect(X.a).toBe(1); });",
    });
    expect(scanJson(root)).toEqual([['src/a.test.ts', 'inert-test', 't']]);
  });

  it('tsconfig 가 없어도 상대 경로를 풀고, node_modules 의 테스트는 보지 않는다', () => {
    const root = createRepo({
      'x.ts': 'export const X = { a: 1 };',
      'a.test.ts': INERT,
      'node_modules/pkg/b.test.ts': INERT,
    });
    expect(scanJson(root)).toEqual([['a.test.ts', 'inert-test', 't']]);
  });

  it('scan 에 준 경로 아래의 파일만 본다', () => {
    const nested = INERT.replace("'./x'", "'../x'");
    const root = createRepo({ 'x.ts': 'export const X = { a: 1 };', 'a/a.test.ts': nested, 'b/b.test.ts': nested });
    expect(scanJson(root, 'b')).toEqual([['b/b.test.ts', 'inert-test', 't']]);
  });
});

describe('기준선', () => {
  it('write 한 뒤 check 는 통과하고, 새 진단이 생기면 실패하고, 지우면 해소를 알린다', () => {
    const root = createRepo({ 'x.ts': 'export const X = { a: 1 };', 'a.test.ts': INERT });
    expect(run(root, 'check').code).toBe(2);
    expect(run(root, 'write').code).toBe(0);
    expect(run(root, 'check').code).toBe(0);

    writeFiles(root, { 'b.test.ts': INERT });
    const failed = run(root, 'check');
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain('b.test.ts:2:1  inert-test');

    rmSync(path.join(root, 'b.test.ts'));
    rmSync(path.join(root, 'a.test.ts'));
    const resolved = run(root, 'check');
    expect(resolved.code).toBe(0);
    expect(resolved.stdout).toContain('1 resolved');
  });
});

describe('설정', () => {
  it('rules 에 적은 규칙만 판정한다', () => {
    const root = createRepo({
      'test-value-guard.config.json': JSON.stringify({ rules: ['source-text-read'] }),
      'x.ts': 'export const X = { a: 1 };',
      'a.test.ts': `import { readFileSync } from 'node:fs';\n${INERT}\nit('u', () => { expect(readFileSync(f, 'utf8')).toBe(''); });`,
    });
    expect(scanJson(root)).toEqual([['a.test.ts', 'source-text-read', 'node:fs']]);
  });

  it('i18n 카탈로그의 중첩 문장을 locale 로 골라 쓴다', () => {
    const root = createRepo({
      'test-value-guard.config.json': JSON.stringify({ i18n: { file: 'locales.json', locale: 'en' } }),
      'locales.json': JSON.stringify({ en: { page: { empty: 'Select a project' } }, ko: { x: 'Not used here' } }),
      'a.test.tsx': "it('t', () => { screen.getByText('Select a project'); screen.getByText('Not used here'); });",
    });
    expect(scanJson(root)).toEqual([['a.test.tsx', 'i18n-literal-assertion', 'Select a project']]);
  });

  it('i18n.match 에 맞는 문구만 카탈로그로 쓴다', () => {
    const root = createRepo({
      'test-value-guard.config.json': JSON.stringify({ i18n: { file: 'ko.json', match: '[가-힣]' } }),
      'ko.json': JSON.stringify({ a: '프로젝트를 선택하세요', b: 'Windows' }),
      'a.test.tsx': "it('t', () => { screen.getByText('프로젝트를 선택하세요'); screen.getByText('Windows'); });",
    });
    expect(scanJson(root)).toEqual([['a.test.tsx', 'i18n-literal-assertion', '프로젝트를 선택하세요']]);
  });

  it.each([
    ['모르는 키', { ruls: ['inert-test'] }, 'unknown key "ruls"'],
    ['모르는 규칙', { rules: ['sheet-copy-assertion'] }, 'Unknown rule: sheet-copy-assertion'],
    ['없는 tsconfig', { tsconfig: 'missing.json' }, 'tsconfig not found: missing.json'],
  ])('%s 는 종료 코드 2 로 알린다', (_name, config, message) => {
    const root = createRepo({ 'test-value-guard.config.json': JSON.stringify(config) });
    const { code, stderr } = run(root, 'scan');
    expect(code).toBe(2);
    expect(stderr).toContain(message);
  });

  it('명시한 설정 파일이 없으면 종료 코드 2 다', () => {
    const { code, stderr } = run(createRepo({}), 'scan', '--config', 'nope.json');
    expect(code).toBe(2);
    expect(stderr).toContain('Config not found: nope.json');
  });
});
