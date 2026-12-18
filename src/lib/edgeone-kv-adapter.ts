/* eslint-disable @typescript-eslint/no-explicit-any */
import type { RedisAdapter } from './redis-adapter';

/**
 * EdgeOne Pages KV adapter (Redis-compatible facade).
 *
 * EdgeOne KV is only callable from Edge Functions and stores string values.
 * This adapter talks to a small same-origin edge-function proxy at `/__kv`
 * injected by `scripts/edgeone-build.mjs`, and emulates the Redis data types
 * used by `BaseRedisStorage` by persisting each Redis key as one JSON value.
 */

const KEY_PREFIX = 'mtv_';

type Entry =
  | { t: 's'; v: string }
  | { t: 'h'; v: Record<string, string> }
  | { t: 'l'; v: string[] }
  | { t: 'set'; v: string[] }
  | { t: 'z'; v: Array<{ score: number; value: string }> };

function encodeKey(key: string): string {
  const encoded = Buffer.from(key, 'utf8').toString('base64url');
  return KEY_PREFIX + encoded;
}

function decodeKey(key: string): string | null {
  if (!key.startsWith(KEY_PREFIX)) return null;
  try {
    return Buffer.from(key.slice(KEY_PREFIX.length), 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function normalizeRange(length: number, start: number, stop: number) {
  let s = start < 0 ? length + start : start;
  let e = stop < 0 ? length + stop : stop;
  if (s < 0) s = 0;
  if (e >= length) e = length - 1;
  return [s, e] as const;
}

export class EdgeOneKvAdapter implements RedisAdapter {
  private endpoint: string;
  private token: string;

  constructor() {
    const base =
      process.env.SITE_BASE ||
      process.env.NEXT_PUBLIC_APP_URL ||
      '';
    this.endpoint = `${base.replace(/\/+$/, '')}/__kv`;
    this.token = process.env.MOONTV_KV_TOKEN || '';
  }

  private async invoke(payload: Record<string, any>): Promise<any> {
    if (!this.token) {
      throw new Error('MOONTV_KV_TOKEN is not configured');
    }
    if (!this.endpoint.startsWith('http')) {
      throw new Error('SITE_BASE / NEXT_PUBLIC_APP_URL is required for EdgeOne KV');
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(this.endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-moontv-kv-token': this.token,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
          cache: 'no-store',
        });
        clearTimeout(timeoutId);
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          throw new Error(`KV proxy HTTP ${response.status}: ${text.slice(0, 200)}`);
        }
        const data = (await response.json()) as any;
        if (!data || data.ok !== true) {
          throw new Error(`KV proxy error: ${data?.error || 'unknown error'}`);
        }
        return data;
      } catch (error) {
        clearTimeout(timeoutId);
        lastError = error;
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async rawGet(key: string): Promise<string | null> {
    const data = await this.invoke({ op: 'get', key: encodeKey(key) });
    return data.value === undefined ? null : data.value;
  }

  private async rawPut(key: string, value: string): Promise<void> {
    await this.invoke({ op: 'put', key: encodeKey(key), value });
  }

  private async rawDelete(key: string): Promise<void> {
    await this.invoke({ op: 'delete', key: encodeKey(key) });
  }

  private async readEntry(key: string): Promise<Entry | null> {
    const raw = await this.rawGet(key);
    if (raw === null || raw === undefined) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.t === 'string') {
        return parsed as Entry;
      }
    } catch {
      // tolerate plain string values written outside this adapter
    }
    return { t: 's', v: String(raw) };
  }

  private async writeEntry(key: string, entry: Entry): Promise<void> {
    await this.rawPut(key, JSON.stringify(entry));
  }

  // ---- Hash ----
  async hSet(
    key: string,
    fieldOrData: string | Record<string, string>,
    value?: string
  ): Promise<number> {
    const entry = await this.readEntry(key);
    const hash: Record<string, string> =
      entry && entry.t === 'h' ? { ...entry.v } : {};
    let added = 0;
    if (typeof fieldOrData === 'string') {
      if (!(fieldOrData in hash)) added += 1;
      hash[fieldOrData] = String(value ?? '');
    } else {
      for (const [field, val] of Object.entries(fieldOrData)) {
        if (!(field in hash)) added += 1;
        hash[field] = String(val);
      }
    }
    await this.writeEntry(key, { t: 'h', v: hash });
    return added;
  }

  async hGet(key: string, field: string): Promise<string | null> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'h') return null;
    const value = entry.v[field];
    return value === undefined ? null : String(value);
  }

  async hGetAll(key: string): Promise<Record<string, string>> {
    const entry = await this.readEntry(key);
    return entry && entry.t === 'h' ? { ...entry.v } : {};
  }

  async hDel(key: string, ...fields: string[]): Promise<number> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'h') return 0;
    const hash = { ...entry.v };
    let removed = 0;
    for (const field of fields) {
      if (field in hash) {
        delete hash[field];
        removed += 1;
      }
    }
    if (removed > 0) {
      await this.writeEntry(key, { t: 'h', v: hash });
    }
    return removed;
  }

  // ---- String ----
  async set(key: string, value: string): Promise<void> {
    await this.writeEntry(key, { t: 's', v: String(value) });
  }

  async get(key: string): Promise<string | null> {
    const entry = await this.readEntry(key);
    if (!entry) return null;
    return entry.t === 's' ? entry.v : null;
  }

  async del(keys: string | string[]): Promise<number> {
    const list = Array.isArray(keys) ? keys : [keys];
    let removed = 0;
    for (const key of list) {
      const existing = await this.readEntry(key);
      if (existing) {
        await this.rawDelete(key);
        removed += 1;
      }
    }
    return removed;
  }

  async exists(...keys: string[]): Promise<number> {
    let count = 0;
    for (const key of keys) {
      const value = await this.rawGet(key);
      if (value !== null && value !== undefined) count += 1;
    }
    return count;
  }

  async keys(pattern: string): Promise<string[]> {
    const data = await this.invoke({ op: 'list', prefix: KEY_PREFIX });
    const encodedKeys: string[] = Array.isArray(data.keys) ? data.keys : [];
    const regex = globToRegExp(pattern);
    const result: string[] = [];
    for (const encoded of encodedKeys) {
      const decoded = decodeKey(String(encoded));
      if (decoded !== null && regex.test(decoded)) {
        result.push(decoded);
      }
    }
    return result;
  }

  async mGet(keys: string[]): Promise<(string | null)[]> {
    const result: (string | null)[] = [];
    for (const key of keys) {
      result.push(await this.get(key));
    }
    return result;
  }

  // ---- List ----
  async lPush(key: string, ...values: string[]): Promise<number> {
    const entry = await this.readEntry(key);
    const list = entry && entry.t === 'l' ? [...entry.v] : [];
    for (const value of values) {
      list.unshift(String(value));
    }
    await this.writeEntry(key, { t: 'l', v: list });
    return list.length;
  }

  async lRange(key: string, start: number, stop: number): Promise<string[]> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'l') return [];
    const [s, e] = normalizeRange(entry.v.length, start, stop);
    if (s > e) return [];
    return entry.v.slice(s, e + 1);
  }

  async lRem(key: string, count: number, value: string): Promise<number> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'l') return 0;
    const target = String(value);
    const list = [...entry.v];
    let removed = 0;
    if (count === 0) {
      const next = list.filter((item) => item !== target);
      removed = list.length - next.length;
      await this.writeEntry(key, { t: 'l', v: next });
      return removed;
    }
    if (count > 0) {
      const next: string[] = [];
      for (const item of list) {
        if (item === target && removed < count) {
          removed += 1;
        } else {
          next.push(item);
        }
      }
      await this.writeEntry(key, { t: 'l', v: next });
      return removed;
    }
    const max = -count;
    const reversed: string[] = [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const item = list[i];
      if (item === target && removed < max) {
        removed += 1;
      } else {
        reversed.push(item);
      }
    }
    await this.writeEntry(key, { t: 'l', v: reversed.reverse() });
    return removed;
  }

  async lTrim(key: string, start: number, stop: number): Promise<void> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'l') return;
    const [s, e] = normalizeRange(entry.v.length, start, stop);
    const next = s > e ? [] : entry.v.slice(s, e + 1);
    await this.writeEntry(key, { t: 'l', v: next });
  }

  // ---- Set ----
  async sAdd(key: string, ...members: string[]): Promise<number> {
    const entry = await this.readEntry(key);
    const set = new Set<string>(entry && entry.t === 'set' ? entry.v : []);
    let added = 0;
    for (const member of members) {
      if (!set.has(String(member))) {
        set.add(String(member));
        added += 1;
      }
    }
    await this.writeEntry(key, { t: 'set', v: Array.from(set) });
    return added;
  }

  async sMembers(key: string): Promise<string[]> {
    const entry = await this.readEntry(key);
    return entry && entry.t === 'set' ? [...entry.v] : [];
  }

  async sRem(key: string, ...members: string[]): Promise<number> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'set') return 0;
    const set = new Set(entry.v);
    let removed = 0;
    for (const member of members) {
      if (set.delete(String(member))) removed += 1;
    }
    if (removed > 0) {
      await this.writeEntry(key, { t: 'set', v: Array.from(set) });
    }
    return removed;
  }

  // ---- Sorted Set ----
  async zAdd(
    key: string,
    member: { score: number; value: string }
  ): Promise<number> {
    const entry = await this.readEntry(key);
    const list = entry && entry.t === 'z' ? entry.v.map((item) => ({ ...item })) : [];
    const value = String(member.value);
    const score = Number(member.score);
    const existing = list.find((item) => item.value === value);
    let added = 0;
    if (existing) {
      existing.score = score;
    } else {
      list.push({ score, value });
      added = 1;
    }
    list.sort((a, b) => a.score - b.score || a.value.localeCompare(b.value));
    await this.writeEntry(key, { t: 'z', v: list });
    return added;
  }

  async zRange(key: string, start: number, stop: number): Promise<string[]> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'z') return [];
    const [s, e] = normalizeRange(entry.v.length, start, stop);
    if (s > e) return [];
    return entry.v.slice(s, e + 1).map((item) => item.value);
  }

  async zCard(key: string): Promise<number> {
    const entry = await this.readEntry(key);
    return entry && entry.t === 'z' ? entry.v.length : 0;
  }

  async zRem(key: string, ...members: string[]): Promise<number> {
    const entry = await this.readEntry(key);
    if (!entry || entry.t !== 'z') return 0;
    const targets = new Set(members.map(String));
    const next = entry.v.filter((item) => !targets.has(item.value));
    const removed = entry.v.length - next.length;
    if (removed > 0) {
      await this.writeEntry(key, { t: 'z', v: next });
    }
    return removed;
  }
}
