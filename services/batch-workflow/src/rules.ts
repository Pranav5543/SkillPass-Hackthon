import jsonLogic from 'json-logic-js';
import { z } from 'zod';

/** A course rule = list of named criteria; a candidate qualifies when all pass. Lives in data, not code. */
export const criteriaSchema = z.array(z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  label: z.string().min(3),
  logic: z.record(z.any()),
})).min(1).max(20);
export type Criteria = z.infer<typeof criteriaSchema>;

const ALLOWED_VARS = new Set(['attendancePct', 'marks', 'practicalPassed']);

function collectVars(node: any, out: Set<string>) {
  if (Array.isArray(node)) node.forEach((n) => collectVars(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'var') out.add(Array.isArray(v) ? String(v[0]) : String(v));
      else collectVars(v, out);
    }
  }
}

/** Reject rules that reference unknown fields or that crash on sample input. */
export function validateCriteria(c: Criteria) {
  for (const cr of c) {
    const vars = new Set<string>(); collectVars(cr.logic, vars);
    for (const v of vars) if (!ALLOWED_VARS.has(v)) throw new Error(`criterion "${cr.id}" uses unknown field "${v}"`);
    const out = jsonLogic.apply(cr.logic, { attendancePct: 80, marks: 60, practicalPassed: true });
    if (typeof out !== 'boolean') throw new Error(`criterion "${cr.id}" must evaluate to true/false`);
  }
}

export interface CandidateFacts { attendancePct: number; marks: number; practicalPassed: boolean | null }
export interface Evaluation { qualifies: boolean; reasons: { id: string; label: string; passed: boolean }[] }

export function evaluate(c: Criteria, facts: CandidateFacts): Evaluation {
  const reasons = c.map((cr) => ({ id: cr.id, label: cr.label, passed: jsonLogic.apply(cr.logic, facts) === true }));
  return { qualifies: reasons.every((r) => r.passed), reasons };
}
