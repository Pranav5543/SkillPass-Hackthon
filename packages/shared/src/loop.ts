import { logger } from './logger.ts';

export interface LoopHandle { stop(): Promise<void> }

/** Runs fn repeatedly. If fn returns true (did work), runs again immediately. Errors are logged, never fatal. */
export function loop(name: string, intervalMs: number, fn: () => Promise<boolean | void>): LoopHandle {
  let running = true;
  let current: Promise<void> = Promise.resolve();
  const tick = async () => {
    while (running) {
      let busy = false;
      try { busy = (await fn()) === true; }
      catch (err) { logger.warn({ loop: name, err: (err as Error).message }, 'loop iteration failed'); }
      if (!busy) await new Promise((r) => setTimeout(r, intervalMs));
    }
  };
  current = tick();
  return { async stop() { running = false; await current; } };
}
