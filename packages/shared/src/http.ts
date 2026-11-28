import express, { type Request, type Response, type NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { logger } from './logger.ts';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '5mb' }));
  // trace id: accepted from caller or created; echoed back; stored on every event we emit
  app.use((req, res, next) => {
    const traceId = req.header('x-trace-id') ?? randomUUID();
    (req as any).traceId = traceId;
    res.setHeader('x-trace-id', traceId);
    const start = Date.now();
    res.on('finish', () => logger.info({ traceId, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start }, 'http'));
    next();
  });
  app.get('/health', (_req, res) => res.json({ ok: true }));
  return app;
}

export const traceId = (req: Request): string => (req as any).traceId;

export const ah = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message, details: err.details });
  if (err instanceof ZodError) return res.status(400).json({ error: 'invalid_input', details: err.issues });
  if (err?.code === '23505') return res.status(409).json({ error: 'conflict', message: err.detail ?? 'duplicate' });
  logger.error({ traceId: traceId(req), err: err?.message, stack: err?.stack }, 'unhandled error');
  res.status(500).json({ error: 'internal_error' });
}
