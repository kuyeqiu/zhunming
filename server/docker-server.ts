import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { handlePublicApiRequest, isPublicApiRequestPath } from '../src/lib/public-api/handler';
import { handleMcpRequest } from '../src/lib/mcp/handler';
import { handleAppRequest } from './app/index';
import { checkAiAccess } from './app/gate';
import { getEffectiveAiEnv } from './app/settings';
import { recordApiLog } from './app/api-log';
import { resolveSession } from './app/session';
import { onRequest as handleLegacySseRequest } from '../functions/sse';
import { getPublicApiManifestForRequest } from '../src/lib/public-api/metadata';
import type { AiEnv } from '../src/lib/ai/proxy';
import { AI_CLIENT_ADDRESS_HEADER } from '../src/lib/ai/rate-limit';
import { getAiRuntimeConfigScript } from '../src/lib/ai/runtime-config';
import { readLimitedNodeRequestBody } from '../src/lib/http/node-request-body';
import {
  DEFAULT_MAX_REQUEST_BODY_BYTES,
  RequestBodyTooLargeError,
} from '../src/lib/http/request-body';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const distDir = path.resolve(projectRoot, 'dist');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const RUNTIME_CONFIG_PATH = '/mingyu-runtime-config.js';
const RUNTIME_CONFIG_HEADERS = {
  'Cache-Control': 'no-store',
  Allow: 'GET,HEAD,OPTIONS',
};
const MCP_TOOL_CATALOG_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'public, max-age=300',
  Allow: 'GET,HEAD,OPTIONS',
};

function getRequestUrl(request: IncomingMessage): URL {
  const origin = process.env.MINGYU_PUBLIC_ORIGIN;
  if (!origin) {
    return new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  }
  const publicUrl = new URL(origin);
  if (
    !['https:', 'http:'].includes(publicUrl.protocol) ||
    publicUrl.username ||
    publicUrl.password ||
    publicUrl.pathname !== '/' ||
    publicUrl.search ||
    publicUrl.hash
  ) {
    throw new Error('MINGYU_PUBLIC_ORIGIN 必须是不含凭据、路径、查询参数的 HTTP 或 HTTPS origin。');
  }
  const requestUrl = new URL(request.url || '/', 'http://localhost');
  return new URL(`${requestUrl.pathname}${requestUrl.search}`, publicUrl.origin);
}

function readRuntimePreset(value: string | undefined): 'full' | 'online' {
  if (value === undefined || value === '' || value === 'full') return 'full';
  if (value === 'online') return 'online';
  throw new Error('在线服务预设必须为 full 或 online。');
}

const mimeTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

function sendText(
  response: ServerResponse,
  statusCode: number,
  body: string,
  contentType = 'text/plain; charset=utf-8',
  extraHeaders: Record<string, string> = {},
  headOnly = false,
) {
  response.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(headOnly ? undefined : body);
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown) {
  sendText(response, statusCode, JSON.stringify(body), 'application/json; charset=utf-8', {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
}

function extractJsonErrorInfo(rawText: string): {
  code?: string;
  message?: string;
  detail?: string;
} {
  try {
    const parsed = JSON.parse(rawText) as {
      error?: string | { code?: unknown; message?: unknown; detail?: unknown };
      message?: unknown;
    };
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.error === 'string') {
        return { message: parsed.error };
      }
      if (parsed.error && typeof parsed.error === 'object') {
        return {
          code: typeof parsed.error.code === 'string' ? parsed.error.code : undefined,
          message: typeof parsed.error.message === 'string' ? parsed.error.message : undefined,
          detail: typeof parsed.error.detail === 'string' ? parsed.error.detail : undefined,
        };
      }
      if (typeof parsed.message === 'string') {
        return { message: parsed.message };
      }
    }
  } catch {
    // 非 JSON 响应，直接截断原文作为 detail
  }
  const trimmed = rawText.trim();
  return trimmed ? { detail: trimmed.slice(0, 500) } : {};
}

async function handleApiRequest(request: IncomingMessage, response: ServerResponse, url: URL) {
  const startedAt = Date.now();
  const method = request.method || 'GET';
  const clientAddress = getTrustedClientAddress(request);
  let sessionUser: { id: string; email: string } | null = null;
  try {
    sessionUser = resolveSession(request);
  } catch {
    sessionUser = null;
  }
  const aiEnv = getEffectiveAiEnv();
  const isAiRoute = url.pathname.startsWith('/api/v1/ai/');
  const activeModel = isAiRoute ? (aiEnv.AI_MODEL || null) : null;

  // 付费墙：只锁内置 AI 解读，排盘与盘面全免费
  if (url.pathname.startsWith('/api/v1/ai/analyze')) {
    const verdict = checkAiAccess(request);
    if (!verdict.allowed) {
      recordApiLog({
        level: 'warn',
        method,
        path: url.pathname,
        status: 402,
        durationMs: Date.now() - startedAt,
        userId: sessionUser?.id ?? null,
        userEmail: sessionUser?.email ?? null,
        ip: clientAddress || null,
        model: activeModel,
        errorCode: 'PAYWALL',
        errorMessage: verdict.message,
        detail: `used=${verdict.used}/${verdict.limit}`,
      });
      sendJson(response, 402, {
        ok: false,
        error: {
          code: 'PAYWALL',
          message: verdict.message,
          used: verdict.used,
          limit: verdict.limit,
          upgradeUrl: '/account',
        },
      });
      return;
    }
  }

  let body: Buffer | undefined;
  try {
    body =
      request.method === 'GET' || request.method === 'HEAD'
        ? undefined
        : await readLimitedNodeRequestBody(request, DEFAULT_MAX_REQUEST_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      recordApiLog({
        level: 'warn',
        method,
        path: url.pathname,
        status: 413,
        durationMs: Date.now() - startedAt,
        userId: sessionUser?.id ?? null,
        userEmail: sessionUser?.email ?? null,
        ip: clientAddress || null,
        model: activeModel,
        errorCode: 'REQUEST_BODY_TOO_LARGE',
        errorMessage: `请求体不能超过 ${DEFAULT_MAX_REQUEST_BODY_BYTES} 字节。`,
      });
      sendJson(response, 413, {
        ok: false,
        error: {
          code: 'REQUEST_BODY_TOO_LARGE',
          message: `请求体不能超过 ${DEFAULT_MAX_REQUEST_BODY_BYTES} 字节。`,
        },
        meta: {
          service: url.host || 'mingyu',
          version: 'v1',
        },
      });
      return;
    }
    throw error;
  }
  const headers = new Headers();

  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      value.forEach((item) => headers.append(key, item));
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  if (clientAddress) {
    headers.set(AI_CLIENT_ADDRESS_HEADER, clientAddress);
  } else {
    headers.delete(AI_CLIENT_ADDRESS_HEADER);
  }

  const apiResponse = await handlePublicApiRequest(
    new Request(url, {
      method: request.method === 'HEAD' ? 'GET' : request.method,
      headers,
      body,
    }),
    undefined,
    aiEnv,
    undefined,
    { preset: readRuntimePreset(process.env.MINGYU_API_PRESET) },
  );

  response.statusCode = apiResponse.status;
  apiResponse.headers.forEach((value, key) => {
    response.setHeader(key, value);
  });

  if (request.method === 'HEAD' || !apiResponse.body) {
    if (method !== 'OPTIONS') {
      recordApiLog({
        level: apiResponse.status >= 500 ? 'error' : apiResponse.status >= 400 ? 'warn' : 'info',
        method,
        path: url.pathname,
        status: apiResponse.status,
        durationMs: Date.now() - startedAt,
        userId: sessionUser?.id ?? null,
        userEmail: sessionUser?.email ?? null,
        ip: clientAddress || null,
        model: activeModel,
      });
    }
    response.end();
    return;
  }

  const isEventStream = apiResponse.headers.get('content-type')?.includes('text/event-stream');
  if (isEventStream) {
    response.setHeader('X-Accel-Buffering', 'no');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    request.socket?.setNoDelay(true);
    response.flushHeaders();

    let sseBuffer = '';
    let sseError: { code?: string; message?: string; detail?: string } | null = null;
    let logged = false;
    const finalizeStreamLog = (streamErr?: unknown) => {
      if (logged) return;
      logged = true;
      const errCode = sseError?.code || (streamErr ? 'SSE_PIPE_ERROR' : null);
      const errMessage =
        sseError?.message ||
        (streamErr instanceof Error ? streamErr.message : streamErr ? String(streamErr) : null);
      const errDetail = sseError?.detail || null;
      recordApiLog({
        level: errCode || errMessage ? 'error' : 'info',
        method,
        path: url.pathname,
        status: apiResponse.status,
        durationMs: Date.now() - startedAt,
        userId: sessionUser?.id ?? null,
        userEmail: sessionUser?.email ?? null,
        ip: clientAddress || null,
        model: activeModel,
        errorCode: errCode,
        errorMessage: errMessage,
        detail: errDetail,
      });
    };

    const inspector = new Transform({
      transform(chunk, _encoding, callback) {
        try {
          sseBuffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          const lines = sseBuffer.split('\n');
          sseBuffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            if (payload.includes('"error"')) {
              const info = extractJsonErrorInfo(payload);
              if (info.code || info.message) sseError = info;
            }
          }
        } catch {
          // 忽略日志解析异常，绝不影响流式输出
        }
        callback(null, chunk);
      },
      flush(callback) {
        if (sseBuffer.trim().startsWith('data:') && sseBuffer.includes('"error"')) {
          const info = extractJsonErrorInfo(sseBuffer.trim().slice(5).trim());
          if (info.code || info.message) sseError = info;
        }
        finalizeStreamLog();
        callback();
      },
    });

    const source = Readable.fromWeb(apiResponse.body);
    source.on('error', (err) => finalizeStreamLog(err));
    response.on('close', () => finalizeStreamLog());
    source.pipe(inspector).pipe(response);
    return;
  }

  if (apiResponse.status >= 400) {
    const rawText = await apiResponse.text();
    const errInfo = extractJsonErrorInfo(rawText);
    recordApiLog({
      level: apiResponse.status >= 500 ? 'error' : 'warn',
      method,
      path: url.pathname,
      status: apiResponse.status,
      durationMs: Date.now() - startedAt,
      userId: sessionUser?.id ?? null,
      userEmail: sessionUser?.email ?? null,
      ip: clientAddress || null,
      model: activeModel,
      errorCode: errInfo.code ?? `HTTP_${apiResponse.status}`,
      errorMessage: errInfo.message ?? null,
      detail: errInfo.detail ?? null,
    });
    response.end(rawText);
    return;
  }

  if (method !== 'OPTIONS') {
    recordApiLog({
      level: 'info',
      method,
      path: url.pathname,
      status: apiResponse.status,
      durationMs: Date.now() - startedAt,
      userId: sessionUser?.id ?? null,
      userEmail: sessionUser?.email ?? null,
      ip: clientAddress || null,
      model: activeModel,
    });
  }

  Readable.fromWeb(apiResponse.body).pipe(response);
}

async function handleMcpServerRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
) {
  let body: Buffer | undefined;
  try {
    body =
      request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS'
        ? undefined
        : await readLimitedNodeRequestBody(request, DEFAULT_MAX_REQUEST_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      sendJson(response, 413, {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Request body too large' },
        id: null,
      });
      return;
    }
    throw error;
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      value.forEach((item) => headers.append(key, item));
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }

  const mcpResponse = await handleMcpRequest(
    new Request(url, {
      method: request.method,
      headers,
      body,
    }),
    {
      preset: readRuntimePreset(process.env.MINGYU_MCP_PRESET),
    },
  );

  response.statusCode = mcpResponse.status;
  mcpResponse.headers.forEach((value, key) => {
    response.setHeader(key, value);
  });

  if (!mcpResponse.body) {
    response.end();
    return;
  }

  Readable.fromWeb(mcpResponse.body).pipe(response);
}

function getTrustedClientAddress(request: IncomingMessage): string {
  if (process.env.AI_TRUST_PROXY === 'true') {
    const cloudflareAddress = readSingleHeader(request.headers['cf-connecting-ip']);
    if (cloudflareAddress) return cloudflareAddress;

    const forwardedFor = readSingleHeader(request.headers['x-forwarded-for']);
    if (forwardedFor) return forwardedFor.split(',')[0]?.trim() ?? '';
  }

  return request.socket.remoteAddress?.trim() ?? '';
}

function readSingleHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return '';
  const normalized = raw.trim();
  return normalized.length <= 128 ? normalized : '';
}

export type StaticFileResolution = {
  filePath: string;
  isSpaFallback: boolean;
};

export async function resolveStaticFile(
  pathname: string,
  staticRoot = distDir,
): Promise<StaticFileResolution | null> {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const relativePath = decodedPath === '/' ? '/index.html' : decodedPath;
  const absolutePath = path.resolve(staticRoot, `.${relativePath}`);
  const relativeToRoot = path.relative(staticRoot, absolutePath);

  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
    return null;
  }

  try {
    const fileStat = await stat(absolutePath);
    if (fileStat.isFile()) {
      return { filePath: absolutePath, isSpaFallback: false };
    }
  } catch {
    // 继续判断是否属于前端路由。
  }

  if (!shouldUseSpaFallback(decodedPath)) return null;

  const indexPath = path.join(staticRoot, 'index.html');
  try {
    const indexStat = await stat(indexPath);
    return indexStat.isFile() ? { filePath: indexPath, isSpaFallback: true } : null;
  } catch {
    return null;
  }
}

function shouldUseSpaFallback(pathname: string): boolean {
  if (pathname.startsWith('/assets/') || pathname.startsWith('/.')) return false;
  return path.extname(pathname) === '';
}

async function handleStaticRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  staticRoot: string,
) {
  if (url.pathname === '/.well-known/aov-mingyu-api.json') {
    if (request.method === 'OPTIONS') {
      sendText(response, 204, '', 'application/json; charset=utf-8', {
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
      return;
    }

    const manifest = getPublicApiManifestForRequest(new Request(url));
    sendText(
      response,
      200,
      JSON.stringify(manifest),
      'application/json; charset=utf-8',
      {
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
      request.method === 'HEAD',
    );
    return;
  }

  if (url.pathname === RUNTIME_CONFIG_PATH) {
    const method = (request.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      sendText(response, 204, '', 'text/javascript; charset=utf-8', RUNTIME_CONFIG_HEADERS);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      sendText(response, 405, '方法不支持。', 'text/plain; charset=utf-8', RUNTIME_CONFIG_HEADERS);
      return;
    }

    sendText(
      response,
      200,
      method === 'HEAD' ? '' : getAiRuntimeConfigScript(getEffectiveAiEnv()),
      'text/javascript; charset=utf-8',
      RUNTIME_CONFIG_HEADERS,
    );
    return;
  }

  const method = (request.method || 'GET').toUpperCase();
  if (url.pathname === '/mcp-tools.json' && method === 'OPTIONS') {
    sendText(response, 204, '', 'application/json; charset=utf-8', MCP_TOOL_CATALOG_HEADERS);
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    sendText(response, 405, '方法不支持。', 'text/plain; charset=utf-8', {
      Allow: 'GET,HEAD',
      'Cache-Control': 'no-store',
    });
    return;
  }

  const resolved = await resolveStaticFile(url.pathname, staticRoot);
  if (!resolved) {
    sendText(response, 404, '资源不存在。', 'text/plain; charset=utf-8', {
      'Cache-Control': 'no-store',
    });
    return;
  }

  const { filePath, isSpaFallback } = resolved;
  const ext = path.extname(filePath);
  const contentType = mimeTypes[ext] || 'application/octet-stream';
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    ...(url.pathname === '/mcp-tools.json' ? MCP_TOOL_CATALOG_HEADERS : {}),
  };

  if (url.pathname.startsWith('/assets/')) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable';
  } else if (url.pathname === '/service-worker.js' || url.pathname === '/sw.js') {
    headers['Cache-Control'] = 'no-cache';
  } else if (isSpaFallback || ext === '.html') {
    headers['Cache-Control'] = 'no-cache';
  }

  response.writeHead(200, headers);
  if (method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
}

export function createDockerServer(staticRoot = distDir) {
  return createServer((request, response) => {
    void (async () => {
      const url = getRequestUrl(request);

      if (url.pathname === '/sse') {
        const legacyResponse = handleLegacySseRequest({
          request: new Request(url, { method: request.method }),
        });
        response.writeHead(legacyResponse.status, Object.fromEntries(legacyResponse.headers));
        response.end(await legacyResponse.text());
        return;
      }

      if (url.pathname === '/mcp') {
        await handleMcpServerRequest(request, response, url);
        return;
      }

      // 业务后端（账号/订单/权益）优先于静态分发；未命中返回 false 继续往下
      if (url.pathname.startsWith('/api/app/')) {
        const handled = await handleAppRequest(request, response, url);
        if (handled) return;
      }

      if (isPublicApiRequestPath(url.pathname)) {
        await handleApiRequest(request, response, url);
        return;
      }

      await handleStaticRequest(request, response, url, staticRoot);
    })().catch((error) => {
      console.error('Docker 服务未处理异常', error);
      recordApiLog({
        level: 'error',
        method: request.method || 'GET',
        path: request.url || '/',
        status: 500,
        durationMs: 0,
        ip: getTrustedClientAddress(request) || null,
        errorCode: 'UNHANDLED_EXCEPTION',
        errorMessage: error instanceof Error ? error.message : String(error),
        detail: error instanceof Error ? error.stack ?? null : null,
      });
      if (!response.headersSent) {
        sendText(response, 500, '服务内部错误。');
      } else {
        response.end();
      }
    });
  });
}

export function startDockerServer() {
  const server = createDockerServer();
  server.listen(port, host, () => {
    console.log(`命语 Docker 服务已启动：http://${host}:${port}`);
  });
  return server;
}

const entryPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (entryPath === import.meta.url) {
  startDockerServer();
}
