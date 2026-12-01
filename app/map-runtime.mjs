import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomUUID, timingSafeEqual, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join } from 'node:path';
import mapWorker from './map/dist/server/index.js';

const authCookie = '__Host-map-admin';
const maxAge = 8 * 3600;
const types = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime' };

function sqliteAdapter(db) {
  return {
    prepare(query) {
      const statement = db.prepare(query);
      let args = [];
      const command = {
        bind(...values) { args = values; return command; },
        first() { return statement.get(...args) ?? null; },
        all() { return { results: statement.all(...args) }; },
        run() { return { meta: statement.run(...args) }; },
        execute() { return /^\s*(SELECT|WITH)\b/i.test(query) ? command.all() : command.run(); },
      };
      return command;
    },
    batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = statements.map(statement => statement.execute());
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function openDatabase(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  db.exec('CREATE TABLE IF NOT EXISTS local_schema_migrations (name TEXT PRIMARY KEY NOT NULL)');
  const folder = new URL('./map/drizzle/', import.meta.url);
  const files = (await readdir(folder)).filter(name => /^\d{4}_[a-z_]+\.sql$/.test(name)).sort();
  for (const name of files) {
    if (db.prepare('SELECT 1 FROM local_schema_migrations WHERE name=?').get(name)) continue;
    const statements = await readFile(new URL(name, folder), 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(statements);
      db.prepare('INSERT INTO local_schema_migrations (name) VALUES (?)').run(name);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return sqliteAdapter(db);
}

export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) && start >= 0 && start <= end && end < size ?
    { offset: start, length: end - start + 1 } : null;
}

async function localMedia(folder) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  function mediaPath(name) {
    if (!/^[0-9a-f-]{36}\.(jpg|png|webp|mp4|mov)$/.test(name)) throw new Error('Invalid media identifier.');
    return join(folder, name);
  }
  return {
    async put(name, blob) {
      const path = mediaPath(name);
      const temporary = path + '.' + randomUUID() + '.part';
      try {
        await writeFile(temporary, new Uint8Array(await blob.arrayBuffer()), { flag: 'wx', mode: 0o600 });
        await rename(temporary, path);
      } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    },
    async get(name, preferences) {
      const path = mediaPath(name);
      const info = await stat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (!info) return null;
      const range = byteRange(preferences?.range?.get('Range'), info.size);
      const body = createReadStream(path, range ? { start: range.offset, end: range.offset + range.length - 1 } : {});
      return { body: Readable.toWeb(body), size: info.size, range,
        writeHttpMetadata(headers) { headers.set('Content-Type', types[name.split('.').at(-1)]); } };
    },
    async delete(name) {
      await unlink(mediaPath(name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    },
  };
}

function sameValue(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function coachLoginPage(failed) {
  return new Response(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>点位审核登录</title><link rel="stylesheet" href="/map/style.css"><main class="training"><h1>点位审核</h1>
<p>请输入与你的训练后台相同的教练访问码。</p>${failed ? '<p class="error" role="alert">访问码不正确。</p>' : ''}
<form class="entry-form" action="/map/admin-login" method="post"><label>教练访问码<input type="password" name="key" maxlength="120" required autocomplete="current-password"></label>
<button class="primary">登录点位审核</button></form><p><a href="/coach">教练后台</a> · <a href="/map/">矮筐地图</a></p></main></html>`,
    { status: failed ? 401 : 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function writeResponse(res, response) {
  for (const [name, value] of response.headers) {
    if (name === 'location') res.setHeader(name, value.startsWith('/') && !value.startsWith('/map/') ? '/map' + value : value);
    else if (name !== 'set-cookie') res.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.statusCode = response.status;
  if (response.body) await pipeline(Readable.fromWeb(response.body), res);
  else res.end();
}

export async function createMapHandler({ dbPath, mediaPath, coachKey, production }) {
  const origin = process.env.JUMP_LAB_PUBLIC_ORIGIN?.replace(/\/$/, '');
  const secret = process.env.MAP_SITE_SECRET?.trim() || (production ? '' : randomBytes(32).toString('hex'));
  if (production && (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://') ||
    secret.length < 32 || secret.startsWith('REPLACE_WITH_'))) {
    throw new Error('Production requires JUMP_LAB_PUBLIC_ORIGIN and a MAP_SITE_SECRET of at least 32 characters.');
  }
  const env = { ...process.env, RATE_SALT: secret, ADMIN_EMAIL: 'map-admin@local.invalid',
    ADDITIONAL_ADMIN_EMAIL: '', DB: await openDatabase(dbPath), BUCKET: await localMedia(mediaPath) };
  const failures = new Map();
  const signature = expires => createHmac('sha256', secret).update('map-admin:' + coachKey + ':' + expires).digest('hex');
  function authorized(headers) {
    const token = headers.get('Cookie')?.match(/(?:^|;\s*)__Host-map-admin=(\d{10})\.([a-f0-9]{64})(?:;|$)/);
    return token && Number(token[1]) > Date.now() / 1000 && sameValue(token[2], signature(token[1]));
  }
  return async (req, res) => {
    if (production && req.headers['x-forwarded-proto'] !== 'https') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('请使用 HTTPS。');
      return;
    }
    const publicOrigin = origin || 'http://' + req.headers.host;
    const url = new URL(req.url, publicOrigin);
    const path = url.pathname;
    const headers = new Headers(req.headers);
    // Only local session validation may establish the identity consumed by the map worker.
    for (const key of [...headers.keys()]) if (key.startsWith('oai-authenticated-')) headers.delete(key);
    const ip = (production ? req.headers['x-real-ip'] : null) || req.socket.remoteAddress || 'unknown';
    headers.set('CF-Connecting-IP', ip);
    if (authorized(headers)) {
      headers.set('oai-authenticated-user-id', 'local-map-admin');
      headers.set('oai-authenticated-user-email', env.ADMIN_EMAIL);
    }
    const isPost = req.method === 'POST';
    const method = req.method || 'GET';
    if (isPost && headers.get('Origin') !== publicOrigin) {
      return writeResponse(res, Response.json({ error: '请从本站页面提交。' }, { status: 403 }));
    }
    if (path === '/map/admin-login' || path === '/map/admin-logout') {
      if (path.endsWith('/admin-logout') && isPost) {
        return writeResponse(res, new Response(null, { status: 303, headers: { Location: '/map/admin',
          'Set-Cookie': authCookie + '=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0' } }));
      }
      if (path.endsWith('/admin-login') && method === 'GET') return writeResponse(res, coachLoginPage(false));
      if (!path.endsWith('/admin-login') || !isPost) return writeResponse(res, new Response(null, { status: 405 }));
      const now = Math.floor(Date.now() / 1000);
      for (const [key, record] of failures) if (record.until <= now) failures.delete(key);
      const record = failures.get(ip) ?? { tries: 0, until: now + 600 };
      if (record.tries >= 8 || (!failures.has(ip) && failures.size >= 4096)) {
        return writeResponse(res, new Response('尝试次数过多，请稍后再试。', { status: 429, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk.toString();
        if (body.length > 2048) return writeResponse(res, new Response(null, { status: 413 }));
      }
      if (!sameValue(new URLSearchParams(body).get('key') || '', coachKey)) {
        record.tries += 1;
        failures.set(ip, record);
        return writeResponse(res, coachLoginPage(true));
      }
      failures.delete(ip);
      const expires = now + maxAge;
      return writeResponse(res, new Response(null, { status: 303, headers: { Location: '/map/admin',
        'Set-Cookie': authCookie + '=' + expires + '.' + signature(expires) + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge } }));
    }
    if (path.startsWith('/map/')) url.pathname = path.slice(4);
    const options = { method, headers };
    if (!['GET', 'HEAD'].includes(method)) {
      options.body = Readable.toWeb(req);
      options.duplex = 'half';
    }
    return writeResponse(res, await mapWorker.fetch(new Request(url, options), env));
  };
}
