export function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env var ${name}`);
  return v;
}
export const envInt = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
