import { describe, expect, it } from 'vitest';

import { RULES } from '../src/engine/value-rules.mjs';
import { describeFinding, RULE_MESSAGES } from '../src/messages.mjs';

describe('messages', () => {
  it('모든 규칙과 kind 에 문구가 있다', () => {
    const findings = [
      { rule: 'inert-test', kind: 'restatement' },
      { rule: 'inert-test', kind: 'existence' },
      { rule: 'inert-test', kind: 'tautology' },
      { rule: 'inert-test', kind: 'mock' },
      { rule: 'vacuous-assertion', kind: 'fixed-value' },
      { rule: 'vacuous-assertion', kind: 'render-result' },
      { rule: 'duplicate-test', duplicateOf: { line: 3, title: 'a' } },
      { rule: 'source-text-read', kind: 'raw-import', subject: './x?raw' },
      { rule: 'source-text-read', kind: 'file-read', subject: 'node:fs' },
      { rule: 'i18n-literal-assertion' },
      { rule: 'real-time-wait', kind: 'sleep' },
      { rule: 'real-time-wait', kind: 'tick' },
    ];
    expect(Object.keys(RULE_MESSAGES).sort()).toEqual([...RULES].sort());
    for (const finding of findings) {
      expect(describeFinding(finding)).toMatch(/\S/u);
    }
  });
});
