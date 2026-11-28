import Redis from 'ioredis';
export function createRedis(url: string, opts: { failFast?: boolean } = {}) {
  // failFast: for caches — don't queue commands while Redis is down, error immediately so callers fall back.
  const r = new Redis(url, {
    lazyConnect: false,
    maxRetriesPerRequest: opts.failFast ? 0 : null,
    enableOfflineQueue: !opts.failFast,
    commandTimeout: opts.failFast ? 150 : undefined,
    retryStrategy: (n) => Math.min(n * 200, 2000),
  });
  r.on('error', () => { /* reconnects automatically; callers handle failures */ });
  return r;
}
