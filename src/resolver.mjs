/**
 * import specifier 를 작업 디렉터리 기준 경로로 푼다. TypeScript 의 모듈 해석을 그대로 쓰므로
 * tsconfig 의 `extends`, `paths`, `baseUrl` 을 따른다.
 */

import ts from '@typescript/typescript6';
import { existsSync } from 'node:fs';
import path from 'node:path';

const toPosix = (filePath) => filePath.split(path.sep).join('/');

/** tsconfig 의 compilerOptions. 파일이 없으면 빈 옵션이다(기본 이름일 때만 허용한다) */
export const loadCompilerOptions = (root, tsconfig, { required }) => {
  const configPath = path.resolve(root, tsconfig);
  if (!existsSync(configPath)) {
    if (required) {
      throw new Error(`tsconfig not found: ${tsconfig}`);
    }
    return {};
  }
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(`Cannot read ${tsconfig}: ${ts.flattenDiagnosticMessageText(read.error.messageText, '\n')}`);
  }
  return ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(configPath)).options;
};

/**
 * `(importerPath, specifier) => 경로 | null`. 경로는 `root` 기준 POSIX 경로다.
 * 외부 패키지(node_modules)는 풀지 않는다. 평가기는 풀리지 않은 import 를 모른다로 둔다.
 */
export const createResolver = ({ root, compilerOptions }) => {
  const options = { ...compilerOptions, allowJs: true, resolveJsonModule: true };
  if (options.moduleResolution === undefined) {
    options.module ??= ts.ModuleKind.ESNext;
    options.moduleResolution = ts.ModuleResolutionKind.Bundler;
  }
  // 엔진은 렌더 호출을 판정할 때마다 import 를 다시 푼다. 결과는 디렉터리와 specifier 로만 정해지므로
  // 한 번 푼 것을 그대로 돌려준다. TypeScript 의 해석 캐시는 실패한 조회 경로까지 들고 있어 쓰지 않는다.
  // 테스트 1만 3천 개 저장소에서 그 캐시를 붙이면 힙이 기본 한도(4GB)를 넘었다.
  const resolved = new Map();
  const resolve = (bare, importerPath) => {
    const { resolvedModule } = ts.resolveModuleName(bare, path.join(root, importerPath), options, ts.sys);
    if (!resolvedModule || resolvedModule.isExternalLibraryImport) {
      return null;
    }
    return toPosix(path.relative(root, resolvedModule.resolvedFileName));
  };
  return (importerPath, specifier) => {
    // `?raw`, `#frag` 같은 번들러 접미사를 뗀다.
    const bare = specifier.replace(/[?#].*$/u, '');
    if (bare === '') {
      return null;
    }
    const key = `${path.posix.dirname(importerPath)}\0${bare}`;
    if (!resolved.has(key)) {
      resolved.set(key, resolve(bare, importerPath));
    }
    return resolved.get(key);
  };
};
