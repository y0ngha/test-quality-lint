import ts from '@typescript/typescript6';
/**
 * import specifier 를 작업 디렉터리 기준 경로로 푼다. TypeScript 의 모듈 해석을 그대로 쓰므로
 * tsconfig 의 `extends`·`paths`·`baseUrl` 을 따른다.
 */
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
  const cache = ts.createModuleResolutionCache(root, (fileName) => fileName, options);
  return (importerPath, specifier) => {
    // `?raw`·`#frag` 같은 번들러 접미사를 뗀다.
    const bare = specifier.replace(/[?#].*$/u, '');
    if (bare === '') {
      return null;
    }
    const { resolvedModule } = ts.resolveModuleName(bare, path.join(root, importerPath), options, ts.sys, cache);
    if (!resolvedModule || resolvedModule.isExternalLibraryImport) {
      return null;
    }
    return toPosix(path.relative(root, resolvedModule.resolvedFileName));
  };
};
