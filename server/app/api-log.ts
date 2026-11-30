import { getDb } from './db';
import { newId, nowIso } from './security';

export type ApiLogLevel = 'info' | 'warn' | 'error';

export type ApiLogRecordInput = {
  level: ApiLogLevel;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  userId?: string | null;
  userEmail?: string | null;
  ip?: string | null;
  model?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  detail?: string | null;
};

export type ApiLogRow = {
  id: string;
  level: ApiLogLevel;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  userId: string | null;
  userEmail: string | null;
  ip: string | null;
  model: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  detail: string | null;
  createdAt: string;
};

const MAX_API_LOG_ROWS = 2000;
let insertCount = 0;

function trimText(value: string | null | undefined, maxLen: number): string | null {
  if (!value) return null;
  const cleaned = value.trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export function recordApiLog(input: ApiLogRecordInput): void {
  try {
    const db = getDb();
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO api_logs (
         id, level, method, path, status, duration_ms,
         user_id, user_email, ip, model, error_code, error_message, detail, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      newId('log'),
      input.level,
      input.method.slice(0, 12),
      input.path.slice(0, 240),
      Math.floor(input.status),
      Math.max(0, Math.floor(input.durationMs)),
      input.userId ?? null,
      trimText(input.userEmail, 120),
      trimText(input.ip, 80),
      trimText(input.model, 80),
      trimText(input.errorCode, 80),
      trimText(input.errorMessage, 600),
      trimText(input.detail, 2000),
      createdAt,
    );

    if (input.level === 'error' || input.level === 'warn') {
      const tag = input.level === 'error' ? '[API ERROR]' : '[API WARN]';
      console.error(
        `${tag} ${input.method} ${input.path} status=${input.status} ${input.durationMs}ms` +
          (input.model ? ` model=${input.model}` : '') +
          (input.userEmail ? ` user=${input.userEmail}` : '') +
          (input.errorCode ? ` code=${input.errorCode}` : '') +
          (input.errorMessage ? ` msg=${input.errorMessage}` : ''),
      );
    }

    insertCount += 1;
    if (insertCount % 50 === 0) {
      db.prepare(
        `DELETE FROM api_logs
          WHERE id NOT IN (
            SELECT id FROM api_logs ORDER BY created_at DESC LIMIT ?
          )`,
      ).run(MAX_API_LOG_ROWS);
    }
  } catch (err) {
    console.error('[API LOG WRITE FAILED]', err);
  }
}

export function listApiLogs(options: {
  level?: string;
  q?: string;
  limit?: number;
}): {
  logs: ApiLogRow[];
  summary: { total: number; calls24h: number; errors24h: number };
} {
  const db = getDb();
  const level =
    options.level === 'error' || options.level === 'warn' || options.level === 'info'
      ? options.level
      : '';
  const q = (options.q ?? '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(300, Number(options.limit) || 100));

  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const total = (db.prepare(`SELECT count(*) AS n FROM api_logs`).get() as { n: number }).n;
  const calls24h = (
    db.prepare(`SELECT count(*) AS n FROM api_logs WHERE created_at >= ?`).get(since24h) as {
      n: number;
    }
  ).n;
  const errors24h = (
    db
      .prepare(`SELECT count(*) AS n FROM api_logs WHERE level = 'error' AND created_at >= ?`)
      .get(since24h) as { n: number }
  ).n;

  const like = `%${q}%`;
  const rows = db
    .prepare(
      `SELECT id, level, method, path, status, duration_ms,
              user_id, user_email, ip, model, error_code, error_message, detail, created_at
         FROM api_logs
        WHERE (? = '' OR level = ?)
          AND (? = ''
               OR lower(path) LIKE ?
               OR lower(COALESCE(error_code, '')) LIKE ?
               OR lower(COALESCE(error_message, '')) LIKE ?
               OR lower(COALESCE(detail, '')) LIKE ?
               OR lower(COALESCE(user_email, '')) LIKE ?
               OR lower(COALESCE(ip, '')) LIKE ?
               OR lower(COALESCE(model, '')) LIKE ?)
        ORDER BY created_at DESC
        LIMIT ?`,
    )
    .all(level, level, q, like, like, like, like, like, like, like, limit) as Array<{
    id: string;
    level: ApiLogLevel;
    method: string;
    path: string;
    status: number;
    duration_ms: number;
    user_id: string | null;
    user_email: string | null;
    ip: string | null;
    model: string | null;
    error_code: string | null;
    error_message: string | null;
    detail: string | null;
    created_at: string;
  }>;

  return {
    logs: rows.map((row) => ({
      id: row.id,
      level: row.level,
      method: row.method,
      path: row.path,
      status: row.status,
      durationMs: row.duration_ms,
      userId: row.user_id,
      userEmail: row.user_email,
      ip: row.ip,
      model: row.model,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      detail: row.detail,
      createdAt: row.created_at,
    })),
    summary: { total, calls24h, errors24h },
  };
}

export function clearApiLogs(olderThanDays?: number): number {
  const db = getDb();
  if (typeof olderThanDays === 'number' && Number.isFinite(olderThanDays) && olderThanDays > 0) {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString();
    const res = db.prepare(`DELETE FROM api_logs WHERE created_at < ?`).run(cutoff);
    return Number(res.changes ?? 0);
  }
  const res = db.prepare(`DELETE FROM api_logs`).run();
  return Number(res.changes ?? 0);
}
