/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Same-origin Edge Function proxy exposing the project's EdgeOne Pages KV
 * binding (`MOONTV_KV`) to the Node SSR/API runtime.
 *
 * EdgeOne KV is only accessible inside Edge Functions, while MoonTV's API
 * routes run in the Node cloud function. `src/middleware.ts` runs in the Edge
 * Function, so it intercepts `/__kv` here, authenticates the internal caller
 * with `MOONTV_KV_TOKEN`, and performs `get` / `put` / `delete` / `list`.
 */

function isKvBinding(value: any): boolean {
  return !!(
    value &&
    typeof value.get === 'function' &&
    typeof value.put === 'function'
  );
}

function resolveKvBinding(): any {
  const g = globalThis as any;
  const candidates: any[] = [];
  try {
    if (typeof g.MOONTV_KV !== 'undefined') candidates.push(g.MOONTV_KV);
  } catch {}
  try {
    if (g.env && typeof g.env === 'object') candidates.push(g.env.MOONTV_KV);
  } catch {}
  try {
    if (g.process && g.process.env) candidates.push(g.process.env.MOONTV_KV);
  } catch {}
  try {
    if (typeof g.getStore === 'function') {
      candidates.push(g.getStore('MOONTV_KV'));
    }
  } catch {}
  return candidates.find(isKvBinding) || null;
}

function resolveKvToken(): string {
  const g = globalThis as any;
  return (
    (g.process && g.process.env && g.process.env.MOONTV_KV_TOKEN) ||
    (g.env && g.env.MOONTV_KV_TOKEN) ||
    ''
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export async function handleEdgeOneKvProxy(
  request: Request
): Promise<Response> {
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ ok: false, error: 'method not allowed' }, 405);
    }

    const expected = resolveKvToken();
    const token = request.headers.get('x-moontv-kv-token') || '';
    if (!expected || token !== expected) {
      return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
    }

    const kv = resolveKvBinding();
    if (!kv) {
      const g = globalThis as any;
      return jsonResponse(
        {
          ok: false,
          error: 'kv binding unavailable',
          diag: {
            hasGlobalKv: typeof g.MOONTV_KV,
            hasEnv: typeof g.env,
            envType: g.env && typeof g.env === 'object' ? typeof g.env.MOONTV_KV : 'n/a',
            processEnvType:
              g.process?.env && typeof g.process.env === 'object'
                ? typeof g.process.env.MOONTV_KV
                : 'n/a',
            hasGetStore: typeof g.getStore,
          },
        },
        503
      );
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: 'invalid json' }, 400);
    }

    const op = String(body?.op || '');
    if (op === 'get') {
      const value = await kv.get(String(body.key));
      return jsonResponse({
        ok: true,
        value:
          value === undefined || value === null
            ? null
            : typeof value === 'string'
            ? value
            : String(value),
      });
    }

    if (op === 'put') {
      await kv.put(
        String(body.key),
        String(body.value === undefined || body.value === null ? '' : body.value)
      );
      return jsonResponse({ ok: true });
    }

    if (op === 'delete') {
      await kv.delete(String(body.key));
      return jsonResponse({ ok: true });
    }

    if (op === 'list') {
      const keys: string[] = [];
      let cursor: string | null | undefined = null;
      let pages = 0;
      let complete = false;
      do {
        const options: Record<string, any> = {
          prefix: String(body.prefix || 'mtv_'),
          limit: 256,
        };
        if (cursor) options.cursor = cursor;
        const result = await kv.list(options);
        const list = (result && result.keys) || [];
        for (const item of list) {
          keys.push(typeof item === 'string' ? item : item?.key);
        }
        cursor = result?.cursor;
        complete = !!result?.complete;
        pages += 1;
      } while (cursor && !complete && pages < 40);
      return jsonResponse({ ok: true, keys });
    }

    return jsonResponse({ ok: false, error: 'unknown op' }, 400);
  } catch (error) {
    return jsonResponse(
      {
        ok: false,
        error: `kv proxy exception: ${
          (error as Error)?.message || String(error)
        }`,
      },
      500
    );
  }
}
