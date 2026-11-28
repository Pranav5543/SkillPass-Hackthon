import { parse } from 'csv-parse/sync';
import { z } from 'zod';

export const REQUIRED_COLUMNS = ['candidate_ref', 'name', 'phone', 'attendance_pct', 'marks'] as const;

const rowSchema = z.object({
  candidate_ref: z.string().trim().regex(/^[A-Z0-9-]{4,20}$/, 'must be 4-20 chars: A-Z, 0-9, -'),
  name: z.string().trim().min(2, 'too short').max(100).regex(/^[\p{L} .'-]+$/u, 'only letters, spaces, . \' -'),
  phone: z.string().trim().transform((p) => p.replace(/[\s-]/g, '')).pipe(z.string().regex(/^(\+91)?[6-9]\d{9}$/, 'must be a 10-digit Indian mobile number')),
  attendance_pct: z.coerce.number({ invalid_type_error: 'must be a number' }).min(0).max(100),
  marks: z.coerce.number({ invalid_type_error: 'must be a number' }).min(0).max(100),
  practical_passed: z.string().trim().toLowerCase().optional()
    .refine((v) => !v || ['yes', 'no', 'true', 'false', 'y', 'n'].includes(v), 'must be yes/no')
    .transform((v) => (!v ? null : ['yes', 'true', 'y'].includes(v))),
});

export interface RowError { row: number; column?: string; value?: string; message: string }
export interface ParsedCandidate { candidateRef: string; name: string; phone: string; attendancePct: number; marks: number; practicalPassed: boolean | null }

/** Validates the WHOLE file and reports every problem. Caller saves nothing unless errors is empty. */
export function parseCandidatesCsv(csv: string): { rows: ParsedCandidate[]; errors: RowError[] } {
  const errors: RowError[] = [];
  let records: Record<string, string>[];
  try {
    records = parse(csv, { columns: (h: string[]) => h.map((x) => x.trim().toLowerCase()), skip_empty_lines: true, bom: true, relax_column_count: true });
  } catch (e) {
    return { rows: [], errors: [{ row: 0, message: `file is not valid CSV: ${(e as Error).message}` }] };
  }
  if (records.length === 0) return { rows: [], errors: [{ row: 0, message: 'file has no candidate rows' }] };
  const missing = REQUIRED_COLUMNS.filter((c) => !(c in records[0]));
  if (missing.length) return { rows: [], errors: [{ row: 1, message: `missing columns: ${missing.join(', ')}` }] };
  if (records.length > 2000) return { rows: [], errors: [{ row: 0, message: 'max 2000 candidates per batch' }] };

  const rows: ParsedCandidate[] = [];
  const seen = new Map<string, number>();
  records.forEach((rec, i) => {
    const rowNo = i + 2; // +1 header, +1 human counting
    const r = rowSchema.safeParse(rec);
    if (!r.success) {
      for (const iss of r.error.issues) errors.push({ row: rowNo, column: String(iss.path[0]), value: rec[String(iss.path[0])], message: iss.message });
      return;
    }
    const d = r.data;
    if (seen.has(d.candidate_ref)) { errors.push({ row: rowNo, column: 'candidate_ref', value: d.candidate_ref, message: `duplicate of row ${seen.get(d.candidate_ref)}` }); return; }
    seen.set(d.candidate_ref, rowNo);
    rows.push({ candidateRef: d.candidate_ref, name: d.name.replace(/\s+/g, ' '), phone: d.phone.startsWith('+91') ? d.phone : `+91${d.phone}`, attendancePct: d.attendance_pct, marks: d.marks, practicalPassed: d.practical_passed });
  });
  return { rows, errors };
}
