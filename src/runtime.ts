import { createRuntime, type Runtime } from './bootstrap';

const globalStore = globalThis as typeof globalThis & { __messagingRuntime?: Promise<Runtime> };

export function getRuntime(): Promise<Runtime> {
  globalStore.__messagingRuntime ??= createRuntime().catch((err) => {
    globalStore.__messagingRuntime = undefined;
    throw err;
  });
  return globalStore.__messagingRuntime;
}
