/**
 * 기준선. 지문은 `[파일, 규칙, 대상]` 이고 줄번호를 넣지 않는다. 같은 지문은 개수까지 비교한다(multiset).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const BASELINE_VERSION = 1;

export const fingerprintOf = (filePath, finding) => JSON.stringify([filePath, finding.rule, finding.subject]);

/** multiset 차집합. `left` 에 있고 `right` 가 소진하지 못한 항목을 돌려준다 */
export const subtract = (left, right) => {
  const remaining = new Map();
  for (const item of right) {
    remaining.set(item, (remaining.get(item) ?? 0) + 1);
  }
  return left.filter((item) => {
    const count = remaining.get(item) ?? 0;
    if (count > 0) {
      remaining.set(item, count - 1);
      return false;
    }
    return true;
  });
};

/** 기준선이 소진하지 못한 진단만 남긴다. 같은 지문은 기준선에 있는 개수까지만 면제한다 */
export const selectAdded = (findings, baselineFingerprints) => {
  const remaining = new Map();
  for (const fingerprint of baselineFingerprints) {
    remaining.set(fingerprint, (remaining.get(fingerprint) ?? 0) + 1);
  }
  return findings.filter((finding) => {
    const count = remaining.get(finding.fingerprint) ?? 0;
    if (count > 0) {
      remaining.set(finding.fingerprint, count - 1);
      return false;
    }
    return true;
  });
};

export const readBaseline = (baselinePath) => {
  if (!existsSync(baselinePath)) {
    throw new Error(`Baseline not found: ${baselinePath}. Run "test-value-guard write" first.`);
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  if (baseline.baselineVersion !== BASELINE_VERSION || !Array.isArray(baseline.fingerprints)) {
    throw new Error(`Unsupported baseline format: ${baselinePath}. Run "test-value-guard write" again.`);
  }
  return baseline.fingerprints;
};

export const writeBaseline = (baselinePath, fingerprints) => {
  const payload = { baselineVersion: BASELINE_VERSION, fingerprints: [...fingerprints].sort() };
  writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`);
};
