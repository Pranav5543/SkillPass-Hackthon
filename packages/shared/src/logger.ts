import pino from 'pino';
export const logger = pino({
  base: { service: process.env.SERVICE_NAME ?? 'unknown' },
  level: process.env.LOG_LEVEL ?? 'info',
  timestamp: pino.stdTimeFunctions.isoTime,
});
export type Logger = typeof logger;
