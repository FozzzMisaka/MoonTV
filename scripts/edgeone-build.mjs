#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function loadLocalEnvFile() {
  const envPath = join(process.cwd(), '.env');
  if (!existsSync(envPath)) {
    return;
  }

  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || process.env[match[1]] !== undefined) {
      continue;
    }

    let value = match[2].trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
      value = value.slice(1, -1);
    }
    if (quote === '"') {
      value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }

    process.env[match[1]] = value;
  }
}

loadLocalEnvFile();

const runtimeEnvKeys = [
  'USERNAME',
  'PASSWORD',
  'INIT_CONFIG',
  'CONFIG_SUBSCRIPTION_URL',
  'SITE_BASE',
  'MOONTV_KV_TOKEN',
  'NEXT_PUBLIC_STORAGE_TYPE',
  'UPSTASH_URL',
  'UPSTASH_TOKEN',
  'TURSO_URL',
  'TURSO_TOKEN',
  'TMDB_API_KEY',
  'TMDB_IMAGE_DOMAIN',
  'NEXT_PUBLIC_SITE_NAME',
  'ANNOUNCEMENT',
  'ENABLE_REGISTER',
  'NEXT_PUBLIC_SEARCH_MAX_PAGE',
  'NEXT_PUBLIC_DOUBAN_PROXY_TYPE',
  'NEXT_PUBLIC_DOUBAN_PROXY',
  'NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE',
  'NEXT_PUBLIC_DOUBAN_IMAGE_PROXY',
  'NEXT_PUBLIC_ENABLE_OFFLINE_DOWNLOAD',
  'NEXT_PUBLIC_IMAGE_PROXY',
  'NEXT_PUBLIC_IMAGE_PROXY_PREFIX',
  'NEXT_PUBLIC_DISABLE_YELLOW_FILTER',
  'DISABLE_USER_FOLDER',
  'NEXT_PUBLIC_STORAGE_PREFIX',
  'NEXT_PUBLIC_ENABLE_STREAM_PROXY',
  'NEXT_PUBLIC_STREAM_PROXY_URL',
  'NEXT_PUBLIC_ENABLE_TURNSTILE',
  'TURNSTILE_SECRET_KEY',
  'NEXT_PUBLIC_TURNSTILE_SITE_KEY',
  'NEXT_PUBLIC_THEME',
  'NEXT_PUBLIC_THEME_COLOR',
  'NEXT_PUBLIC_APP_URL',
  'ENABLE_TVBOX_SUBSCRIBE',
  'TVBOX_SUBSCRIBE_PATH',
  'TVBOX_SUBSCRIBE_TOKEN',
  'WATCH_ROOM_ENABLED',
  'WATCH_ROOM_WS_URL',
  'WATCH_ROOM_SERVER_URL',
  'WEBSOCKET_SECRET',
  'WEB_PUSH_EMAIL',
  'WEB_PUSH_PRIVATE_KEY',
  'WEB_PUSH_PUBLIC_KEY',
  'WEB_PUSH_BASEURL',
  'NEXT_PUBLIC_BASE_PATH',
];

/**
 * Read Next.js middleware matcher sources (originalSource strings).
 * Prefer build manifest, then compiled edge function, then source middleware.ts.
 */
function getMiddlewareMatcherSources() {
  const sources = [];

  const manifestPath = join(process.cwd(), '.next', 'server', 'middleware-manifest.json');
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const middlewareEntries = manifest?.middleware || {};
    for (const entry of Object.values(middlewareEntries)) {
      for (const matcher of entry?.matchers || []) {
        if (typeof matcher?.originalSource === 'string' && matcher.originalSource) {
          sources.push(matcher.originalSource);
        } else if (typeof matcher?.regexp === 'string' && matcher.regexp) {
          sources.push(matcher.regexp);
        }
      }
    }
    if (sources.length > 0) {
      return [...new Set(sources)];
    }
  } catch {
    // fall through
  }

  const edgeFunctionPath = join(process.cwd(), '.edgeone', 'edge-functions', 'index.js');
  try {
    const code = readFileSync(edgeFunctionPath, 'utf8');
    // compiled form: matcher:["/((?!...).*)"] or matcher:["..."]
    const matcherArrayMatch = code.match(/matcher:\s*(\[(?:[^\[\]"']|"[^"]*"|'[^']*')*\])/);
    if (matcherArrayMatch) {
      try {
        const parsed = JSON.parse(matcherArrayMatch[1].replace(/'/g, '"'));
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string' && item) {
              sources.push(item);
            }
          }
        }
      } catch {
        // ignore parse errors
      }
    }
    if (sources.length > 0) {
      return [...new Set(sources)];
    }
  } catch {
    // fall through
  }

  const middlewareSourcePath = join(process.cwd(), 'src', 'middleware.ts');
  try {
    const source = readFileSync(middlewareSourcePath, 'utf8');
    // export const config = { matcher: [ '...' ] } or matcher: '...'
    const blockMatch = source.match(
      /export\s+const\s+config\s*=\s*\{[\s\S]*?matcher\s*:\s*(\[[\s\S]*?\]|['"`][^'"`]+['"`])/
    );
    if (blockMatch) {
      const raw = blockMatch[1].trim();
      if (raw.startsWith('[')) {
        const stringLiterals = [...raw.matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
        sources.push(...stringLiterals);
      } else {
        const single = raw.slice(1, -1);
        if (single) {
          sources.push(single);
        }
      }
    }
  } catch {
    // ignore
  }

  return [...new Set(sources.filter(Boolean))];
}

/**
 * Convert Next.js middleware matcher originalSource exclusions into path prefixes.
 * Supports the common form: /((?!a|b|c/).*)
 */
function extractSkipPathsFromMatcherSource(matcherSource) {
  if (typeof matcherSource !== 'string' || !matcherSource) {
    return [];
  }

  const skipPaths = new Set();

  // Negative-lookahead exclusion list inside /((?!... ).*)
  const negativeLookahead = matcherSource.match(/\(\?\!([^)]+)\)/);
  if (negativeLookahead) {
    for (const part of negativeLookahead[1].split('|')) {
      const token = part.trim();
      if (!token) {
        continue;
      }
      // Keep trailing slash semantics (api/cron/, tvbox/) for prefix matching.
      const normalized = token.startsWith('/') ? token : `/${token}`;
      skipPaths.add(normalized);
    }
  }

  return [...skipPaths];
}

function resolveEdgeOneMiddlewareSkipPaths() {
  const matcherSources = getMiddlewareMatcherSources();
  const skipPaths = new Set();

  for (const source of matcherSources) {
    for (const path of extractSkipPathsFromMatcherSource(source)) {
      skipPaths.add(path);
    }
  }

  const resolved = [...skipPaths].sort((a, b) => a.localeCompare(b));
  if (resolved.length === 0) {
    console.warn(
      '[edgeone-build] Unable to derive middleware skip paths from matcher; edge function will rely on compiled config.matcher only'
    );
  } else {
    console.log(
      `[edgeone-build] Derived ${resolved.length} middleware skip path(s) from matcher: ${resolved.join(', ')}`
    );
  }
  return resolved;
}

function isNextStyleComplexMatcher(source) {
  return (
    typeof source === 'string' &&
    (source.includes('(?') ||
      source.includes('[^') ||
      source.includes('.*') ||
      source.includes('|') ||
      source.endsWith('$'))
  );
}

/**
 * EdgeOne platform-level middleware.matcher uses path-to-regexp style sources
 * (e.g. /:path*, /api/:path*). Next.js negative-lookahead matchers are only safe
 * inside the compiled edge function (matchesPath). For complex Next matchers we
 * keep a catch-all outer intercept and rely on runtime matcher + derived skip paths.
 */
function resolveEdgeOneMiddlewareMatchers() {
  const matcherSources = getMiddlewareMatcherSources();
  if (matcherSources.length === 0) {
    return [{ source: '/:path*' }];
  }

  if (matcherSources.some((source) => isNextStyleComplexMatcher(source))) {
    console.log(
      '[edgeone-build] Next.js complex middleware matcher detected; edge-functions config keeps /:path* and enforces exclusions at runtime'
    );
    return [{ source: '/:path*' }];
  }

  return matcherSources.map((source) => ({ source }));
}

function getRuntimeEnvLiteral() {
  const env = {};
  for (const key of runtimeEnvKeys) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return JSON.stringify(env);
}

function replaceEnvLiterals(code, envLiteral) {
  let output = '';
  let cursor = 0;
  let replaced = 0;
  const needle = 'env: {';

  while (true) {
    const start = code.indexOf(needle, cursor);
    if (start === -1) {
      output += code.slice(cursor);
      break;
    }

    let i = start + 'env: '.length;
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (; i < code.length; i += 1) {
      const char = code[i];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === '\\') {
          escaped = true;
        } else if (char === '"') {
          inString = false;
        }
        continue;
      }

      if (char === '"') {
        inString = true;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          i += 1;
          break;
        }
      }
    }

    if (depth !== 0) {
      console.warn('[edgeone-build] Unable to replace an env literal: malformed object');
      output += code.slice(cursor);
      break;
    }

    output += code.slice(cursor, start) + `env: ${envLiteral}`;
    cursor = i;
    replaced += 1;
  }

  if (replaced > 0) {
    console.log(`[edgeone-build] Replaced ${replaced} generated env literal(s) with filtered runtime env`);
  }

  return output;
}

function buildMatcherFallbackSnippet(skipPaths) {
  const matcherFallbackMarker = '/* edgeone-middleware-matcher-fallback */';
  // Mirrors Next negative-lookahead tokens as pathname prefixes (e.g. /login, /api/cron/).
  return `${matcherFallbackMarker}
  const edgeOneMiddlewareSkipPaths = ${JSON.stringify(skipPaths)};
  if (edgeOneMiddlewareSkipPaths.some((path) => pathname === path || pathname.startsWith(path))) {
    return null;
  }`;
}



const KV_PROXY_SOURCE = `
async function __moontvResolveKv(context) {
  function __isKv(b) {
    return !!(b && typeof b.get === 'function' && typeof b.put === 'function');
  }
  try { if (typeof MOONTV_KV !== 'undefined' && __isKv(MOONTV_KV)) return MOONTV_KV; } catch (e) {}
  try { if (typeof globalThis !== 'undefined' && __isKv(globalThis.MOONTV_KV)) return globalThis.MOONTV_KV; } catch (e) {}
  try { if (context && context.env && __isKv(context.env.MOONTV_KV)) return context.env.MOONTV_KV; } catch (e) {}
  try { if (typeof env !== 'undefined' && env && __isKv(env.MOONTV_KV)) return env.MOONTV_KV; } catch (e) {}
  try { if (typeof getStore === 'function') { var s = getStore('MOONTV_KV'); if (__isKv(s)) return s; } } catch (e) {}
  return null;
}

async function __moontvKvProxyHandle(request, context) {
  try {
    var __u = new URL(request.url);
    if (__u.pathname !== '/__kv') return null;
    var __json = function (obj, status) {
      return new Response(JSON.stringify(obj), {
        status: status || 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store'
        }
      });
    };
    if (request.method !== 'POST') return __json({ ok: false, error: 'method not allowed' }, 405);
    var __ctxEnv = (context && context.env) || {};
    var __procEnv = (typeof process !== 'undefined' && process.env) || {};
    var __expected = __ctxEnv.MOONTV_KV_TOKEN || __procEnv.MOONTV_KV_TOKEN || '';
    var __token = request.headers.get('x-moontv-kv-token') || '';
    if (!__expected || __token !== __expected) return __json({ ok: false, error: 'unauthorized' }, 401);
    var __kv = __moontvResolveKv(context);
    if (!__kv) {
      return __json({
        ok: false,
        error: 'kv binding unavailable',
        envKeys: Object.keys(__ctxEnv).filter(function (k) { return k.indexOf('KV') >= 0 || k.indexOf('MOONTV') >= 0; })
      }, 503);
    }
    var __body = null;
    try { __body = await request.json(); } catch (e) { return __json({ ok: false, error: 'invalid json' }, 400); }
    var __op = String((__body && __body.op) || '');
    if (__op === 'get') {
      var __val = await __kv.get(String(__body.key));
      if (__val === undefined || __val === null) return __json({ ok: true, value: null });
      return __json({ ok: true, value: typeof __val === 'string' ? __val : String(__val) });
    }
    if (__op === 'put') {
      await __kv.put(String(__body.key), String(__body.value === undefined || __body.value === null ? '' : __body.value));
      return __json({ ok: true });
    }
    if (__op === 'delete') {
      await __kv.delete(String(__body.key));
      return __json({ ok: true });
    }
    if (__op === 'list') {
      var __keys = [];
      var __cursor = null;
      var __pages = 0;
      do {
        var __opts = { prefix: String(__body.prefix || 'mtv_'), limit: 256 };
        if (__cursor) __opts.cursor = __cursor;
        var __res = await __kv.list(__opts);
        var __arr = (__res && __res.keys) || [];
        for (var i = 0; i < __arr.length; i += 1) {
          var __k = __arr[i];
          __keys.push(typeof __k === 'string' ? __k : (__k && __k.key));
        }
        __cursor = __res && __res.cursor;
        __pages += 1;
      } while (__cursor && __res && !__res.complete && __pages < 40);
      return __json({ ok: true, keys: __keys });
    }
    return __json({ ok: false, error: 'unknown op' }, 400);
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: 'kv proxy exception: ' + ((e && e.message) || String(e)) }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    });
  }
}
`;

function injectEdgeFunctionKvProxy(code) {
  const callMarker = '/* moontv-kv-proxy-call */';
  let output = code;
  if (!output.includes('async function __moontvKvProxyHandle(')) {
    output += '\n\n' + KV_PROXY_SOURCE + '\n';
  }
  if (!output.includes(callMarker)) {
    const anchor =
      'Object.assign(globalThis.process.env, context.env);\n          }';
    if (output.includes(anchor)) {
      output = output.replace(
        anchor,
        anchor +
          '\n          ' +
          callMarker +
          '\n          {\n            const __moontvKvResp = await __moontvKvProxyHandle(request, context);\n            if (__moontvKvResp) return __moontvKvResp;\n          }'
      );
    } else {
      console.warn('[edgeone-build] Unable to inject KV proxy call: anchor not found');
    }
  }
  return output;
}

function patchEdgeFunctionEnvInjection() {
  const edgeFunctionPath = join(process.cwd(), '.edgeone', 'edge-functions', 'index.js');
  let code;
  try {
    code = readFileSync(edgeFunctionPath, 'utf8');
  } catch {
    return;
  }

  const marker = '/* edgeone-process-env-injected */';
  const envLiteral = getRuntimeEnvLiteral();
  const edgeOneMiddlewareSkipPaths = resolveEdgeOneMiddlewareSkipPaths();

  code = replaceEnvLiterals(code, envLiteral);

  const target = 'let request = context.request;';
  if (!code.includes(marker) && !code.includes(target)) {
    console.warn('[edgeone-build] Unable to patch edge function env injection: target not found');
  } else if (!code.includes(marker)) {
    code = code.replace(
      target,
      `${target}\n          ${marker}\n          if (typeof globalThis !== 'undefined' && globalThis.process?.env && context?.env) {\n            Object.assign(globalThis.process.env, context.env);\n          }`
    );
  }

  const middlewareSignature = 'async function executeMiddleware({request}) {';
  const middlewareMarker = '/* edgeone-middleware-env-injected */';
  if (!code.includes(middlewareMarker) && !code.includes(middlewareSignature)) {
    if (!code.includes('async function executeMiddleware({request, env})')) {
      console.warn('[edgeone-build] Unable to patch middleware env injection: target not found');
    }
  } else if (!code.includes(middlewareMarker)) {
    code = code.replace(
      middlewareSignature,
      `async function executeMiddleware({request, env}) {\n  ${middlewareMarker}\n  if (typeof globalThis !== 'undefined' && globalThis.process?.env && env) {\n    Object.assign(globalThis.process.env, env);\n  }`
    );
  }

  const matcherFallbackMarker = '/* edgeone-middleware-matcher-fallback */';
  const matcherFallbackTarget = `  if (!matchesPath(pathname, config.matcher)) {
    return null;
  }`;
  const fallbackSnippet = buildMatcherFallbackSnippet(edgeOneMiddlewareSkipPaths);

  // Replace an existing dynamic/static fallback block so rebuilds stay in sync with middleware.
  const existingFallbackRe =
    /\/\* edgeone-middleware-matcher-fallback \*\/[\s\S]*?if \(edgeOneMiddlewareSkipPaths\.some\([\s\S]*?\) \{\s*return null;\s*\}/;

  if (existingFallbackRe.test(code)) {
    code = code.replace(existingFallbackRe, fallbackSnippet);
  } else if (code.includes(matcherFallbackTarget)) {
    code = code.replace(matcherFallbackTarget, `${matcherFallbackTarget}\n\n  ${fallbackSnippet}`);
  } else if (!code.includes(matcherFallbackMarker)) {
    console.warn('[edgeone-build] Unable to patch middleware matcher fallback: target not found');
  }

  code = injectEdgeFunctionKvProxy(code);

  writeFileSync(edgeFunctionPath, code);
  console.log('[edgeone-build] Patched edge function process.env injection + KV proxy');
}

/**
 * Write EdgeOne edge-function route interception matcher from Next.js middleware config.
 * EdgeOne outer matcher decides when the edge function is invoked; keep it aligned with
 * middleware originalSource so exclusions are not a hardcoded catch-all forever.
 */
function patchEdgeFunctionMiddlewareConfig() {
  const configPath = join(process.cwd(), '.edgeone', 'edge-functions', 'config.json');
  let raw;
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch {
    console.warn('[edgeone-build] edge-functions config.json not found, skip middleware matcher patch');
    return;
  }

  let config;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    console.warn('[edgeone-build] Failed to parse edge-functions config.json:', error);
    return;
  }

  const matchers = resolveEdgeOneMiddlewareMatchers();
  config.routes = Array.isArray(config.routes) ? config.routes : [];
  config.middleware = {
    ...(config.middleware && typeof config.middleware === 'object' ? config.middleware : {}),
    runtime: config.middleware?.runtime || 'edge',
    matcher: matchers,
  };

  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  console.log(
    `[edgeone-build] Patched edge-functions middleware matcher from Next.js middleware (${matchers.length} rule(s))`
  );
}

/**
 * Fix /api returning HTTP 404 while body is correct and function logs show 200.
 *
 * EdgeOne route model:
 * - rules before { handle: "filesystem" } = preprocess
 * - filesystem tries static assets first (miss often becomes 404)
 * - rules after filesystem = SSR / API back-to-origin
 *
 * If /api is not explicitly listed after filesystem, static miss 404 can leak to
 * the client even when ssr-node successfully returns 200 + body.
 *
 * @see https://pages.edgeone.ai/document/building-output-configuration
 */
function isApiRouteRule(route) {
  if (!route || typeof route.src !== 'string') {
    return false;
  }
  return (
    route.src === '^/api/(.*)$' ||
    route.src === '^/api(?:/.*)?$' ||
    route.src === '^/api$' ||
    route.src === '/api/(.*)' ||
    route.src === '/api/*'
  );
}

function isCatchAllRoute(route) {
  if (!route || typeof route.src !== 'string') {
    return false;
  }
  return (
    route.src === '/.*' ||
    route.src === '^/.*$' ||
    route.src === '^(.*)$' ||
    route.src === '/(.*)'
  );
}

function patchSsrNodeRoutes() {
  const configPath = join(
    process.cwd(),
    '.edgeone',
    'cloud-functions',
    'ssr-node',
    'config.json'
  );

  let raw;
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch {
    console.warn('[edgeone-build] ssr-node config.json not found, skip API route patch');
    return;
  }

  let config;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    console.warn('[edgeone-build] Failed to parse ssr-node config.json:', error);
    return;
  }

  const originalRoutes = Array.isArray(config.routes) ? config.routes : [];
  // Drop previous patches / weak API rules; keep other generated rules.
  const routes = originalRoutes.filter(
    (route) => !isApiRouteRule(route) && !isCatchAllRoute(route)
  );

  let filesystemIdx = routes.findIndex((route) => route && route.handle === 'filesystem');
  if (filesystemIdx === -1) {
    routes.push({ handle: 'filesystem' });
    filesystemIdx = routes.length - 1;
    console.log('[edgeone-build] Inserted missing { handle: "filesystem" } into ssr-node routes');
  }

  const before = routes.slice(0, filesystemIdx + 1);
  const after = routes.slice(filesystemIdx + 1).filter((route) => !isCatchAllRoute(route));

  // Official full-stack pattern: API + catch-all AFTER filesystem → Node SSR handler.
  // Do not write private fields into config.json — EdgeOne may reject unknown keys.
  const apiRoute = {
    src: '^/api(?:/.*)?$',
    dest: '/api',
  };
  const apiRouteWithCapture = {
    src: '^/api/(.*)$',
    dest: '/api/$1',
  };
  const catchAll = {
    src: '/.*',
  };

  // Short-circuit /api BEFORE filesystem so static layer never owns the request.
  // Avoids "static miss 404 status + SSR body" composites on some EdgeOne builds.
  const apiBeforeFilesystem = {
    src: '^/api(?:/.*)?$',
    dest: '/api',
  };

  const preFilesystem = before.slice(0, -1).filter((route) => !isApiRouteRule(route));
  const filesystemRule = before[before.length - 1];

  config.version = config.version || 3;
  config.routes = [
    ...preFilesystem,
    apiBeforeFilesystem,
    filesystemRule,
    apiRouteWithCapture,
    apiRoute,
    ...after,
    catchAll,
  ];

  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  console.log(
    '[edgeone-build] Patched ssr-node routes: /api forced before+after filesystem (fix API 404 status leak)'
  );
}

/**
 * Wrap ssr-node handler so Response.status is never dropped if the runtime
 * re-constructs the response without status (defensive).
 */
function patchHandlerFile(handlerPath, code) {
  const marker = '/* edgeone-api-status-guard */';
  if (code.includes(marker)) {
    console.log('[edgeone-build] ssr-node handler status guard already present');
    return;
  }

  const guard = `
${marker}
function __edgeoneEnsureResponseStatus(response, fallbackStatus) {
  if (!response) return response;
  try {
    const status = Number(response.status || fallbackStatus || 200);
    if (status >= 100 && status <= 599 && response.status === status) {
      return response;
    }
    if (typeof Response !== 'undefined' && (response instanceof Response || typeof response.headers?.get === 'function')) {
      const headers = new Headers(response.headers || {});
      return new Response(response.body, {
        status: status >= 100 && status <= 599 ? status : 200,
        statusText: response.statusText,
        headers,
      });
    }
  } catch (_) {
    // ignore
  }
  return response;
}

function __edgeoneWrapHandler(fn) {
  if (typeof fn !== 'function') return fn;
  return async function __edgeonePatchedHandler(request, context) {
    const response = await fn(request, context);
    return __edgeoneEnsureResponseStatus(response, 200);
  };
}
`;

  let patched = code;
  let applied = false;

  if (/export\s+default\s+/.test(patched) && !applied) {
    patched = `${guard}\n${patched.replace(
      /export\s+default\s+/,
      'const __edgeoneOriginalDefault = '
    )}\nexport default __edgeoneWrapHandler(__edgeoneOriginalDefault);\n`;
    applied = true;
  }

  if (!applied && /module\.exports\s*=/.test(patched)) {
    patched = `${guard}\n${patched}\n;module.exports = __edgeoneWrapHandler(module.exports?.default || module.exports);\nif (module.exports && module.exports.default) { module.exports.default = __edgeoneWrapHandler(module.exports.default); }\n`;
    applied = true;
  }

  if (!applied && /exports\.default\s*=/.test(patched)) {
    patched = `${guard}\n${patched}\n;exports.default = __edgeoneWrapHandler(exports.default);\n`;
    applied = true;
  }

  if (!applied) {
    console.warn(
      '[edgeone-build] Unable to wrap ssr-node handler export (unknown module shape); route patch still applied'
    );
    return;
  }

  writeFileSync(handlerPath, patched);
  console.log(`[edgeone-build] Patched ssr-node handler status guard: ${handlerPath}`);
}

function patchSsrNodeHandlerStatus() {
  const candidates = [
    join(process.cwd(), '.edgeone', 'cloud-functions', 'ssr-node', 'handler.js'),
    join(process.cwd(), '.edgeone', 'cloud-functions', 'ssr-node', 'index.js'),
    join(process.cwd(), '.edgeone', 'cloud-functions', 'ssr-node', 'index.mjs'),
    join(process.cwd(), '.edgeone', 'cloud-functions', 'ssr-node', 'handler.mjs'),
  ];

  for (const handlerPath of candidates) {
    try {
      const code = readFileSync(handlerPath, 'utf8');
      patchHandlerFile(handlerPath, code);
      return;
    } catch {
      // try next
    }
  }

  console.warn('[edgeone-build] ssr-node handler not found, skip status patch');
}

const isInsideEdgeOneBuilder = process.env.NEXT_PRIVATE_STANDALONE === 'true';

// Do not use POSIX-only `VAR=value command` prefixes: the same script runs on
// Windows for local EdgeOne preview. Pass env through spawn options instead.
const command = isInsideEdgeOneBuilder ? 'pnpm build' : 'edgeone makers build';

const child = spawn(command, {
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    BUILD_TARGET: 'edgeone',
    EDGEONE_PAGES: '1',
    // EdgeOne builder has a tight memory ceiling; cap the V8 heap so GC
    // runs early instead of the process being OOM-killed (exit code null).
    NODE_OPTIONS:
      process.env.NODE_OPTIONS || '--max-old-space-size=1536',
    NEXT_TELEMETRY_DISABLED: '1',
  },
});

child.on('exit', (code, signal) => {
  if (!signal && code === 0) {
    for (const file of ['edgeone.json', 'package.json']) {
      copyFileSync(join(process.cwd(), file), join(process.cwd(), '.edgeone', file));
    }

    patchEdgeFunctionEnvInjection();
    patchEdgeFunctionMiddlewareConfig();
    patchSsrNodeRoutes();
    patchSsrNodeHandlerStatus();

    for (const envPath of [
      join(process.cwd(), '.edgeone', '.env'),
      join(process.cwd(), '.edgeone', 'cloud-functions', 'ssr-node', '.env'),
    ]) {
      rmSync(envPath, { force: true });
    }
  }

  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
