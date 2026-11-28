import { describe, it, expect } from 'vitest';
import { evaluate, validateCriteria } from '../services/batch-workflow/src/rules.ts';
import { parseCandidatesCsv } from '../services/batch-workflow/src/upload.ts';
import { nextStage } from '../services/batch-workflow/src/workflow.ts';
import { signCompact, verifyCompact, loadIssuerKeys, hmacToken, checkHmacToken } from '@skillpass/shared';
import { maskName } from '../services/verification/src/projection.ts';
import os from 'node:os';
import path from 'node:path';

const criteria = [
  { id: 'attendance', label: 'Attendance ≥ 75%', logic: { '>=': [{ var: 'attendancePct' }, 75] } },
  { id: 'marks', label: 'Marks ≥ 40', logic: { '>=': [{ var: 'marks' }, 40] } },
];

describe('rules engine (rules are data, not code)', () => {
  it('explains each criterion', () => {
    const r = evaluate(criteria, { attendancePct: 70, marks: 55, practicalPassed: null });
    expect(r.qualifies).toBe(false);
    expect(r.reasons).toEqual([{ id: 'attendance', label: 'Attendance ≥ 75%', passed: false }, { id: 'marks', label: 'Marks ≥ 40', passed: true }]);
  });
  it('rejects rules that reference unknown fields', () => {
    expect(() => validateCriteria([{ id: 'x', label: 'bad rule', logic: { '>=': [{ var: 'salary' }, 1] } }])).toThrow(/unknown field/);
  });
  it('rejects rules that do not return true/false', () => {
    expect(() => validateCriteria([{ id: 'x', label: 'bad rule', logic: { '+': [{ var: 'marks' }, 1] } }])).toThrow(/true\/false/);
  });
});

describe('CSV validation (moment 1)', () => {
  it('reports every bad row and returns no rows to save', () => {
    const { rows, errors } = parseCandidatesCsv('candidate_ref,name,phone,attendance_pct,marks\nAB-0001,Ravi Kumar,9876543210,80,50\nAB-0002,R2,123,101,x\nAB-0001,Dup,9876543210,80,50');
    expect(errors.map((e) => `${e.row}:${e.column}`)).toEqual(['3:name', '3:phone', '3:attendance_pct', '3:marks', '4:candidate_ref']);
    expect(rows.length).toBe(1); // caller saves nothing because errors is non-empty
  });
  it('reports missing columns', () => {
    expect(parseCandidatesCsv('candidate_ref,name\nAB-0001,Ravi').errors[0].message).toMatch(/missing columns: phone/);
  });
  it('normalises phone numbers', () => {
    expect(parseCandidatesCsv('candidate_ref,name,phone,attendance_pct,marks\nAB-0001,Ravi Kumar,98765 43210,80,50').rows[0].phone).toBe('+919876543210');
  });
});

describe('workflow routing', () => {
  it('large batches get quality review', () => {
    expect(nextStage('DISTRICT', 75)).toBe('QUALITY');
    expect(nextStage('DISTRICT', 20)).toBe('STATE');
    expect(nextStage('QUALITY', 75)).toBe('STATE');
    expect(nextStage('STATE', 75)).toBeNull();
  });
});

describe('signed QR (offline authenticity)', () => {
  const keys = loadIssuerKeys(path.join(os.tmpdir(), 'sp-test-keys'));
  it('verifies an untouched payload', () => {
    const c = signCompact({ n: 'NSM-26-AAAA-BBBB', nm: 'Ravi Kumar' }, keys.privateKey);
    expect(verifyCompact(c, keys.publicKey)).toEqual({ n: 'NSM-26-AAAA-BBBB', nm: 'Ravi Kumar' });
  });
  it('rejects an edited name (tampered certificate)', () => {
    const c = signCompact({ n: 'NSM-26-AAAA-BBBB', nm: 'Ravi Kumar' }, keys.privateKey);
    const [, sig] = c.split('.');
    const forged = Buffer.from(JSON.stringify({ n: 'NSM-26-AAAA-BBBB', nm: 'Someone Else' })).toString('base64url');
    expect(verifyCompact(`${forged}.${sig}`, keys.publicKey)).toBeNull();
  });
  it('download links expire and cannot be reused for another certificate', () => {
    const t = hmacToken('NSM-26-AAAA-BBBB', 's3cret', 60);
    expect(checkHmacToken('NSM-26-AAAA-BBBB', t, 's3cret')).toBe(true);
    expect(checkHmacToken('NSM-26-CCCC-DDDD', t, 's3cret')).toBe(false);
    expect(checkHmacToken('NSM-26-AAAA-BBBB', hmacToken('NSM-26-AAAA-BBBB', 's3cret', -1), 's3cret')).toBe(false);
  });
  it('masks holder names', () => expect(maskName('Ravi Kumar')).toBe('Ra** Ku***'));
});
