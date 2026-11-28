import { useState, type ReactNode } from 'react';

const STATUS_CLASS: Record<string, string> = {
  VALID: 'ok', APPROVED: 'ok', DELIVERED: 'ok', DONE: 'ok', SMS_SENT: 'ok', up: 'ok',
  IN_REVIEW: 'info', PENDING: 'info', WA_SENT: 'info', SMS_PENDING: 'warn', DRAFT: 'muted',
  SENT_BACK: 'warn', SKIPPED: 'warn', REPLACED: 'warn', DEAD: 'bad',
  REJECTED: 'bad', REVOKED: 'bad', FAILED: 'bad', NOT_FOUND: 'bad', INVALID_NUMBER: 'bad', down: 'bad',
};
export const Badge = ({ s, children }: { s: string; children?: ReactNode }) => <span className={`badge ${STATUS_CLASS[s] ?? 'muted'}`}>{children ?? s.replace(/_/g, ' ')}</span>;

export const Card = ({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <section className="card">
    {(title || actions) && <header className="card-h"><h3>{title}</h3><div className="row">{actions}</div></header>}
    {children}
  </section>
);

export function Notice({ kind, children, onClose }: { kind: 'ok' | 'bad' | 'info' | 'warn'; children: ReactNode; onClose?: () => void }) {
  return <div className={`notice ${kind}`}>{children}{onClose && <button className="link" onClick={onClose}>dismiss</button>}</div>;
}

/** Button that runs an async action, shows busy state and reports errors. */
export function Act({ label, run, kind = 'primary', disabled, onResult, confirm: confirmText }: {
  label: string; run: () => Promise<any>; kind?: 'primary' | 'danger' | 'ghost'; disabled?: boolean; onResult?: (r: any, err?: any) => void; confirm?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button className={`btn ${kind}`} disabled={busy || disabled} onClick={async () => {
      if (confirmText && !window.confirm(confirmText)) return;
      setBusy(true);
      try { const r = await run(); onResult?.(r); }  /* note: `onResult?.(await run())` would skip run() entirely when onResult is absent */ catch (e: any) { if (onResult) onResult(null, e); else { console.error('[action failed]', label, e); alert(e.message); } } finally { setBusy(false); }
    }}>{busy ? '…' : label}</button>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Json = ({ v }: { v: unknown }) => <pre className="json">{JSON.stringify(v, null, 2)}</pre>;
