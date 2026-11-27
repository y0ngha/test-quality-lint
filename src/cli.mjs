#!/usr/bin/env node
/**
 * test-value-guard CLI. 작업 디렉터리를 저장소 루트로 보고, 테스트 파일을 전수로 읽어 기준선과 대조한다.
 *
 * 왜 전수인가. 테스트 하나의 판정이 그 테스트가 import 한 소스의 선언 모양에 달려 있어서, 소스만
 * 고쳐도 판정이 달라진다. 변경된 테스트만 보면 놓친다.
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { fingerprintOf, readBaseline, selectAdded, subtract, writeBaseline } from './baseline.mjs';
import { loadConfig, loadI18nMessages } from './config.mjs';
import { createProject } from './engine/value-rules.mjs';
import { describeFinding, RULE_MESSAGES } from './messages.mjs';
import { createResolver, loadCompilerOptions } from './resolver.mjs';

const USAGE = `Usage: test-value-guard <command> [options]

Commands:
  check              Fail (exit 1) when a finding is not in the baseline
  write              Rewrite the baseline with the current findings
  scan [paths...]    Show every finding under the paths, ignoring the baseline

Options:
  --config <path>    Config file (default: test-value-guard.config.json if present)
  --json             scan only: print findings as JSON
  -h, --help         Show this help`;

const toPosix = (filePath) => filePath.split(path.sep).join('/');

const createScanner = (root, config) => {
  const compilerOptions = loadCompilerOptions(root, config.tsconfig, { required: config.tsconfigRequired });
  const readFile = (filePath) => {
    try {
      return readFileSync(path.join(root, filePath), 'utf8');
    } catch {
      return null;
    }
  };
  const project = createProject(
    { readFile, resolveModule: createResolver({ root, compilerOptions }) },
    {
      rules: config.rules,
      i18nMessages: config.i18n ? loadI18nMessages(root, config.i18n) : undefined,
      fixtureModulePattern: config.fixtureModulePattern ? new RegExp(config.fixtureModulePattern, 'iu') : undefined,
      globModules: config.globModules,
    },
  );
  const testFiles = [...new Set(globSync(config.include, { cwd: root, exclude: config.exclude }).map(toPosix))].sort();
  const scan = (filePaths) =>
    filePaths.flatMap((filePath) =>
      project.analyzeTestFile(filePath).map((finding) => ({
        filePath,
        ...finding,
        detail: describeFinding(finding),
        fingerprint: fingerprintOf(filePath, finding),
      })),
    );
  return { testFiles, scan };
};

const countByRule = (findings) => {
  const counts = new Map();
  for (const finding of findings) {
    counts.set(finding.rule, (counts.get(finding.rule) ?? 0) + 1);
  }
  return [...counts].map(([rule, count]) => `${rule} ${count}`).join(', ') || 'none';
};

const formatFinding = (finding) =>
  [
    `  ${finding.filePath}:${finding.line}:${finding.column}  ${finding.rule}`,
    `    ${finding.subject}`,
    `    ${RULE_MESSAGES[finding.rule]}. ${finding.detail}.`,
  ].join('\n');

const check = (root, config) => {
  const baselinePath = path.resolve(root, config.baseline);
  const baselineFingerprints = readBaseline(baselinePath);
  const { testFiles, scan } = createScanner(root, config);
  const findings = scan(testFiles);
  const added = selectAdded(findings, baselineFingerprints);
  const resolved = subtract(
    baselineFingerprints,
    findings.map((finding) => finding.fingerprint),
  );
  if (resolved.length > 0) {
    console.log(`[test-value-guard] ${resolved.length} resolved (run "test-value-guard write" to shrink the baseline)`);
  }
  if (added.length === 0) {
    console.log(
      `[test-value-guard] 0 new (${testFiles.length} test files, ${findings.length} current, ${baselineFingerprints.length} in baseline)`,
    );
    return 0;
  }
  console.error(`[test-value-guard] ${added.length} new (${countByRule(added)})\n`);
  console.error(added.map(formatFinding).join('\n\n'));
  console.error('\nThese tests or assertions keep passing when the source breaks. Fix them as each finding says.');
  console.error('Do not run "test-value-guard write" just to make this pass.');
  return 1;
};

const write = (root, config) => {
  const { testFiles, scan } = createScanner(root, config);
  const findings = scan(testFiles);
  writeBaseline(
    path.resolve(root, config.baseline),
    findings.map((finding) => finding.fingerprint),
  );
  console.log(`[test-value-guard] baseline written: ${findings.length} findings (${countByRule(findings)})`);
  return 0;
};

const scanPaths = (root, config, targets, { json }) => {
  const { testFiles, scan } = createScanner(root, config);
  const prefixes = targets.map((target) => toPosix(path.relative(root, path.resolve(root, target))));
  const selected =
    prefixes.length === 0
      ? testFiles
      : testFiles.filter((filePath) =>
          prefixes.some((prefix) => prefix === '' || filePath === prefix || filePath.startsWith(`${prefix}/`)),
        );
  const findings = scan(selected);
  if (json) {
    console.log(JSON.stringify(findings));
    return 0;
  }
  if (findings.length > 0) {
    console.log(findings.map(formatFinding).join('\n\n'));
  }
  console.log(`\n[test-value-guard] ${selected.length} files, ${findings.length} findings (${countByRule(findings)})`);
  return 0;
};

const main = (argv) => {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { config: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  const [command, ...targets] = parsed.positionals;
  if (parsed.values.help || !command) {
    console.log(USAGE);
    return parsed.values.help ? 0 : 2;
  }
  const root = process.cwd();
  try {
    const config = loadConfig(root, parsed.values.config);
    if (command === 'check') {
      return check(root, config);
    }
    if (command === 'write') {
      return write(root, config);
    }
    if (command === 'scan') {
      return scanPaths(root, config, targets, { json: Boolean(parsed.values.json) });
    }
    console.error(`Unknown command: ${command}\n\n${USAGE}`);
    return 2;
  } catch (error) {
    console.error(`[test-value-guard] ${error.message}`);
    return 2;
  }
};

process.exitCode = main(process.argv.slice(2));
