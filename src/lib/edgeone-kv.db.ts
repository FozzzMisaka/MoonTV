/* eslint-disable @typescript-eslint/no-explicit-any */
import { EdgeOneKvAdapter } from './edgeone-kv-adapter';
import { BaseRedisStorage } from './redis-base.db';

/**
 * EdgeOne Pages KV storage backend.
 *
 * KV is only exposed to Edge Functions, so `EdgeOneKvAdapter` calls our
 * same-origin `/__kv` edge proxy. Everything else reuses the mature Redis
 * storage implementation (users, admin config, play records, favorites...).
 */
export class EdgeOneKvStorage extends BaseRedisStorage {
  constructor() {
    const adapter = new EdgeOneKvAdapter();
    const withRetry = async <T>(
      operation: () => Promise<T>,
      maxRetries = 2
    ): Promise<T> => {
      let lastError: unknown;
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        try {
          return await operation();
        } catch (error) {
          lastError = error;
          if (attempt < maxRetries) {
            await new Promise((resolve) =>
              setTimeout(resolve, 200 * (attempt + 1))
            );
          }
        }
      }
      throw lastError;
    };
    super(adapter, withRetry);
  }
}
