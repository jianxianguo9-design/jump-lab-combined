const assetPaths = {
  '/': ['index.html', 'text/html'],
  '/admin': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
};
const photoTypes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const videoTypes = { 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
const maxPhoto = 2_500_000;
const maxRepairVideo = 10_000_000;
const maxMeasurementVideo = 20_000_000;
const courtRoutes = ['/api/courts', '/api/checks', '/api/visits', '/api/repairs'];
const visibleCourt = "status IN ('pending','verified')";
const crowdLevels = ['quiet', 'rotation', 'busy'];
const daySeconds = 86_400;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const trainingVersion = '2';
const trainingCookie = '__Host-training-notice';
const trainingLifetime = 12 * 60 * 60;
const pageHeaders = {
  ...noStore, 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(value, status = 200, extra = {}) {
  return Response.json(value, { status, headers: { ...noStore, ...extra } });
}

function trainingPage(returnTo) {
  const html = assets['training.html']
    .replace('{{RETURN_TO}}', returnTo)
    .replace('{{TRAINING_VERSION}}', trainingVersion);
  return new Response(html, { headers: pageHeaders });
}

const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const trainingMessage = expires => encoder.encode('training-notice:' + trainingVersion + ':' + expires);

function trainingSigningKey(env) {
  if (!env.RATE_SALT) throw new RequestError('暂时无法保存训练须知确认，请稍后重试。', 503);
  return crypto.subtle.importKey('raw', encoder.encode(env.RATE_SALT),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function hasTrainingConsent(request, env) {
  const match = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-training-notice=(\d{10})\.([a-f0-9]{64})(?:;|$)/);
  if (!match || Number(match[1]) <= Math.floor(Date.now() / 1000)) return false;
  const [, expires, signature] = match;
  const bytes = Uint8Array.from(signature.match(/../g), value => Number.parseInt(value, 16));
  return crypto.subtle.verify('HMAC', await trainingSigningKey(env), bytes, trainingMessage(expires));
}

async function acceptTraining(request, env) {
  if (!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) {
    throw new RequestError('请在训练须知页面勾选后继续。');
  }
  const form = await readBoundedForm(request, 4096);
  if (form.get('accepted') !== 'yes' || form.get('version') !== trainingVersion) {
    throw new RequestError('请打开最新的训练须知并勾选确认。');
  }
  const expires = Math.floor(Date.now() / 1000) + trainingLifetime;
  const signature = await crypto.subtle.sign('HMAC', await trainingSigningKey(env), trainingMessage(expires));
  const value = trainingCookie + '=' + expires + '.' + hex(new Uint8Array(signature));
  return new Response(null, { status: 303, headers: {
    ...noStore, Location: form.get('returnTo') === '/admin' ? '/admin' : '/',
    'Set-Cookie': value + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + trainingLifetime,
  } });
}

function device(request) {
  const token = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-court=([a-f0-9]{64})(?:;|$)/)?.[1];
  return token || '';
}

function isAdmin(request, env) {
  const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  return Boolean(request.headers.get('oai-authenticated-user-id') && email &&
    [env.ADMIN_EMAIL, env.ADDITIONAL_ADMIN_EMAIL].some(account => account?.trim().toLowerCase() === email));
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function field(form, key, limit, required = true) {
  const raw = form.get(key);
  const value = typeof raw === 'string' ? raw.trim() : '';
  if ((required && !value) || value.length > limit) throw new RequestError('请检查必填项和文字长度。');
  return value;
}

function validHeight(height) {
  return Number.isInteger(height) && height >= 100 && height <= 304;
}

function heightField(form, required = true) {
  const value = field(form, 'height', 3, required);
  if (!value && !required) return null;
  const height = Number(value);
  if (!/^\d{3}$/.test(value) || !validHeight(height)) {
    throw new RequestError('筐高请填写 100–304 厘米之间的整数。');
  }
  return height;
}

async function readBoundedForm(request, limit = maxPhoto + 20_000, tooLarge = '照片过大，请压缩后再试。') {
  if (!request.body || Number(request.headers.get('Content-Length')) > limit) {
    throw new RequestError(tooLarge, 413);
  }
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new RequestError(tooLarge, 413);
    }
    chunks.push(value);
  }
  try {
    return await new Response(new Blob(chunks), {
      headers: { 'Content-Type': request.headers.get('Content-Type') || '' },
    }).formData();
  } catch {
    throw new RequestError('无法读取表单，请重新提交。');
  }
}

async function readPhoto(form) {
  const photo = form.get('photo');
  if (!(photo instanceof Blob) || !photoTypes[photo.type] || photo.size < 12 || photo.size > maxPhoto) {
    throw new RequestError('请上传一张 JPG、PNG 或 WebP 照片（不超过 2.5 MB）。');
  }
  const head = new Uint8Array(await photo.slice(0, 12).arrayBuffer());
  const text = new TextDecoder().decode(head);
  const valid = {
    'image/jpeg': head[0] === 255 && head[1] === 216 && head[2] === 255,
    'image/png': head[0] === 137 && text.slice(1, 4) === 'PNG',
    'image/webp': text.startsWith('RIFF') && text.slice(8) === 'WEBP',
  };
  if (!valid[photo.type]) throw new RequestError('照片格式不正确。');
  return photo;
}

async function enforceLimit(env, request, contributor) {
  const day = new Date().toISOString().slice(0, 10);
  const ip = request.headers.get('CF-Connecting-IP');
  const keys = [[contributor, 8]];
  if (ip && env.RATE_SALT) keys.push([await digest(env.RATE_SALT + '|' + day + '|' + ip), 40]);
  const results = await env.DB.batch(keys.map(([key, limit]) => env.DB.prepare(
    'INSERT INTO daily_limits VALUES (?, ?, 1) ON CONFLICT(bucket) DO UPDATE SET day=excluded.day, count=CASE WHEN day=excluded.day THEN count+1 ELSE 1 END WHERE day<>excluded.day OR count<?'
  ).bind(key, day, limit)));
  if (results.some(result => !result.meta.changes)) throw new RequestError('今天的提交次数已达上限，请明天再试。', 429);
}

function courtIdField(form) {
  const id = field(form, 'courtId', 36);
  if (!uuid.test(id)) throw new RequestError('无效的篮筐。');
  return id;
}

async function submitCourt(request, env, contributor) {
  const form = await readBoundedForm(request);
  if (form.get('consent') !== 'yes') throw new RequestError('请确认照片可以公开展示。');
  const photo = await readPhoto(form);
  const id = crypto.randomUUID();
  const filename = id + '.' + photoTypes[photo.type];
  const notes = field(form, 'notes', 280, false);
  const city = field(form, 'city', 40);
  const name = field(form, 'name', 70);
  const address = field(form, 'address', 150);
  const hoop = field(form, 'hoop', 70);
  const method = field(form, 'method', 12);
  const access = field(form, 'access', 12);
  if (!['实测', '估测', '未知'].includes(method) || !['免费', '收费', '需预约', '未知'].includes(access)) {
    throw new RequestError('请检查测量方式和开放情况。');
  }
  const height = method === '未知' ? null : heightField(form);
  const latInput = field(form, 'lat', 24, false);
  const lngInput = field(form, 'lng', 24, false);
  const lat = latInput ? Number(latInput) : null;
  const lng = lngInput ? Number(lngInput) : null;
  const coords = field(form, 'coords', 12, false);
  if ((lat !== null || lng !== null) &&
    (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng) ||
    lat < 3 || lat > 54 || lng < 73 || lng > 136 || !['wgs84', 'gcj02'].includes(coords))) {
    throw new RequestError('请检查地图上的经纬度。');
  }
  const insert = env.DB.prepare('INSERT INTO courts (id,contributor,city,name,address,hoop,height,method,access,notes,lat,lng,coords,photo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, contributor, city, name, address, hoop, height, method, access, notes, lat, lng, coords, filename);
  await enforceLimit(env, request, contributor);
  await env.BUCKET.put(filename, photo, { httpMetadata: { contentType: photo.type } });
  try {
    await insert.run();
  } catch (error) {
    // Confirm the row was not committed before removing its evidence.
    const saved = await env.DB.prepare('SELECT id FROM courts WHERE id=?').bind(id).first();
    if (!saved) await env.BUCKET.delete(filename);
    throw error;
  }
  return json({ id }, 201);
}

async function submitMeasurement(request, env, scope) {
  const form = await readBoundedForm(request, maxMeasurementVideo + 20_000, '视频过大，请上传 20 MB 以内的短视频。');
  const courtId = courtIdField(form);
  const height = heightField(form);
  const court = await env.DB.prepare(`SELECT contributor,status,repair_report_id,${ownedBy('courts.contributor')} AS owned,
    EXISTS (SELECT 1 FROM measurements WHERE court_id=courts.id AND status='pending') AS awaiting
    FROM courts WHERE id=? AND ${visibleCourt}`).bind(scope.key, scope.accountId, courtId).first();
  if (!court || court.status !== 'pending' || court.repair_report_id) throw new RequestError('该篮筐当前无法提交测量视频。', 409);
  if (!court.owned) throw new RequestError('请用上传该点位的账号或原上传浏览器提交视频。', 403);
  if (court.awaiting) throw new RequestError('已有视频等待站长审核。', 409);
  const file = form.get('video');
  const extension = await videoExtension(file, maxMeasurementVideo, 20);
  const id = crypto.randomUUID();
  const filename = id + '.' + extension;
  await enforceLimit(env, request, scope.key);
  await env.BUCKET.put(filename, file, { httpMetadata: { contentType: file.type } });
  try {
    const result = await env.DB.prepare(`INSERT INTO measurements (id,court_id,contributor,height,video)
      SELECT ?,id,contributor,?,? FROM courts WHERE id=? AND ${ownedBy('courts.contributor')}
        AND status='pending' AND repair_report_id IS NULL
      ON CONFLICT(court_id) WHERE status='pending' DO NOTHING`).bind(id, height, filename, courtId, scope.key, scope.accountId).run();
    if (!result.meta.changes) throw new RequestError('已有视频等待审核，或点位状态已变化。', 409);
  } catch (error) {
    if (!await env.DB.prepare('SELECT id FROM measurements WHERE id=?').bind(id).first()) await env.BUCKET.delete(filename);
    throw error;
  }
  return json({ id }, 201);
}

const latestMeasurementJoin = `LEFT JOIN measurements latest ON latest.sequence =
  (SELECT sequence FROM measurements WHERE court_id=c.id ORDER BY sequence DESC LIMIT 1)`;
const ownerMeasurement = "CASE WHEN c.status='pending' AND c.repair_report_id IS NULL THEN coalesce(latest.status,'new') END";
const measuredHeight = 'coalesce(m.height,c.admin_verified_height,v.height,c.height)';
const displayedAccount = `coalesce(CASE WHEN c.contributor LIKE 'account:%' THEN CAST(substr(c.contributor,9) AS INTEGER) END,
  (SELECT account_id FROM legacy_account_claims WHERE legacy_contributor=c.contributor))`;
const awardTime = 'coalesce(c.verified_at,c.admin_verified_at,m.reviewed_at)';
const normalizedCourtField = name => `lower(replace(replace(trim(${name}),' ',''),'　',''))`;
function matchingCourt(left, right) {
  return ['city', 'address', 'hoop'].map(column =>
    normalizedCourtField(left + '.' + column) + '=' + normalizedCourtField(right + '.' + column)).join(' AND ');
}
const uniqueVerification = `NOT EXISTS (SELECT 1 FROM courts existing WHERE existing.status='verified'
  AND existing.id<>courts.id AND ${matchingCourt('existing', 'courts')})`;

async function listCourts(env, url, viewer) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
  const status = url.searchParams.get('status');
  const height = Number(url.searchParams.get('height'));
  const cursor = url.searchParams.get('before');
  const conditions = ["c.status IN ('pending','verified')"];
  const args = [viewer.key, viewer.accountId];
  if (q) {
    conditions.push("instr(lower(c.city || ' ' || c.name || ' ' || c.address), lower(?)) > 0");
    args.push(q);
  }
  if (status === 'pending' || status === 'verified') {
    conditions.push('c.status=?');
    args.push(status);
  }
  if (height >= 100 && height < 305) {
    conditions.push(measuredHeight + '<=?');
    args.push(height);
  }
  if (cursor && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\|[a-f\d-]{36}$/.test(cursor)) {
    conditions.push("(c.created_at || '|' || c.id) < ?");
    args.push(cursor);
  }
  const { results } = await env.DB.prepare(
    `SELECT c.id,c.city,c.name,c.address,c.hoop,${measuredHeight} height,
    CASE WHEN v.id IS NULL AND m.id IS NULL AND c.admin_verified_height IS NULL
      THEN c.method ELSE '实测' END method,c.access,c.notes,c.lat,c.lng,c.coords,
    CASE WHEN c.status='verified' THEN c.photo END photo,v.photo verified_photo,c.status,c.created_at,
    c.repair_report_id AS repair_case, CASE WHEN ${ownedBy('c.contributor')} THEN ${ownerMeasurement} END AS measurement,
    ${displayedAccount} AS contributor_account
    FROM courts c LEFT JOIN checks v ON v.id=c.approved_check
    LEFT JOIN measurements m ON m.id=c.approved_measurement ${latestMeasurementJoin}
    WHERE ${conditions.join(' AND ')}
    ORDER BY c.created_at DESC,c.id DESC LIMIT 51`
  ).bind(...args).all();
  const items = results.slice(0, 50).map(({ contributor_account, ...item }) =>
    ({ ...item, uploader: contributorLabel(contributor_account) }));
  const last = items.at(-1);
  return json({ items, next: results.length > 50 ? last.created_at + '|' + last.id : null });
}

function visitTime(form) {
  const value = field(form, 'observedAt', 16);
  const parsed = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? Date.parse(value + '+08:00') : NaN;
  const stamp = Math.floor(parsed / 1000);
  const now = Date.now() / 1000;
  const local = new Date(parsed + 8 * 3_600_000);
  if (!Number.isFinite(stamp) || stamp < now - 14 * daySeconds || stamp > now + 60 ||
      local.toISOString().slice(0, 16) !== value) {
    throw new RequestError('请填写最近 14 天内实际到场的时间。');
  }
  const hour = local.getUTCHours();
  return { stamp, day: value.slice(0, 10), dayKind: [0, 6].includes(local.getUTCDay()) ? 'weekend' : 'weekday',
    period: hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening' };
}

async function submitVisit(request, env, contributor) {
  const form = await readBoundedForm(request, 4096, '到场反馈内容过长。');
  const courtId = courtIdField(form);
  const crowd = field(form, 'crowd', 10);
  if (!crowdLevels.includes(crowd)) throw new RequestError('请选择到场时的情况。');
  const { stamp, day, dayKind, period } = visitTime(form);
  await enforceLimit(env, request, contributor);
  const result = await env.DB.prepare(
    `INSERT INTO court_visits (court_id,contributor,visit_day,day_kind,period,crowd,observed_at)
     SELECT id,?,?,?,?,?,? FROM courts WHERE id=? AND ${visibleCourt} AND repair_report_id IS NULL
     ON CONFLICT(court_id,contributor,visit_day,period) DO UPDATE SET
       crowd=excluded.crowd, observed_at=excluded.observed_at
     WHERE excluded.observed_at >= court_visits.observed_at`
  ).bind(contributor, day, dayKind, period, crowd, stamp, courtId).run();
  if (!result.meta.changes) throw new RequestError('点位已停用，或已记录了你在该时段更新的反馈。', 409);
  return json({ ok: true }, 201);
}

async function readVisits(env, url) {
  const id = url.searchParams.get('courtId');
  if (!id || !uuid.test(id)) throw new RequestError('无效的篮筐。');
  const court = await env.DB.prepare(`SELECT repair_report_id FROM courts WHERE id=? AND ${visibleCourt}`).bind(id).first();
  if (!court) throw new RequestError('找不到这个篮筐。', 404);
  if (court.repair_report_id) return json({ paused: true, latest: null, slots: [] });
  const cutoff = Math.floor(Date.now() / 1000) - 60 * daySeconds;
  const [latest, grouped] = await env.DB.batch([
    env.DB.prepare('SELECT crowd, observed_at FROM court_visits WHERE court_id=? AND observed_at>=? ORDER BY observed_at DESC LIMIT 1').bind(id, cutoff),
    env.DB.prepare(`WITH visits AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY day_kind, period, contributor ORDER BY observed_at DESC) AS position
      FROM court_visits WHERE court_id=? AND observed_at>=?
    )
    SELECT day_kind,period,count(*) AS samples,count(DISTINCT visit_day) AS days,
      sum(crowd='quiet') AS quiet,sum(crowd='rotation') AS rotation,sum(crowd='busy') AS busy
    FROM visits WHERE position=1 GROUP BY day_kind,period`).bind(id, cutoff),
  ]);
  const slots = grouped.results.map(row => ({
    dayKind: row.day_kind, period: row.period, samples: row.samples,
    usual: row.samples >= 3 && row.days >= 2
      ? crowdLevels.find(level => row[level] * 3 >= row.samples * 2) || null : null,
  }));
  return json({ paused: false, latest: latest.results[0] || null, slots });
}

async function repairEvidence(form) {
  const file = form.get('file');
  if (!(file instanceof Blob) || !file.size) return null;
  if (photoTypes[file.type]) {
    form.set('photo', file);
    return { file: await readPhoto(form), extension: photoTypes[file.type] };
  }
  return { file, extension: await videoExtension(file, maxRepairVideo, 10) };
}

async function videoExtension(file, maxBytes, maxMegabytes) {
  if (!(file instanceof Blob) || !Object.hasOwn(videoTypes, file.type) || file.size < 16 ||
      file.size > maxBytes || (await file.slice(4, 8).text()) !== 'ftyp') {
    throw new RequestError('请上传不超过 ' + maxMegabytes + ' MB 的 MP4 或 MOV 视频。');
  }
  return videoTypes[file.type];
}

async function submitRepair(request, env, contributor) {
  const form = await readBoundedForm(request, maxRepairVideo + 20_000, '附件过大，请上传 10 MB 以内的视频或照片。');
  const courtId = courtIdField(form);
  const kind = field(form, 'kind', 8);
  if (!['damage', 'repair'].includes(kind)) throw new RequestError('无效的报告类型。');
  const notes = field(form, 'notes', 500);
  const court = await env.DB.prepare(`SELECT repair_report_id FROM courts WHERE id=? AND ${visibleCourt}`).bind(courtId).first();
  const caseId = court?.repair_report_id ?? null;
  if (!court || Boolean(caseId) !== (kind === 'repair') ||
      (kind === 'repair' && form.get('caseId') !== caseId)) {
    throw new RequestError('篮筐状态已变更，请刷新球场详情。', 409);
  }
  const evidence = await repairEvidence(form);
  if (kind === 'repair' && !evidence) throw new RequestError('请附上完工后的照片或短视频。');
  const id = crypto.randomUUID();
  const filename = evidence ? id + '.' + evidence.extension : null;
  await enforceLimit(env, request, contributor);
  if (evidence) await env.BUCKET.put(filename, evidence.file, { httpMetadata: { contentType: evidence.file.type } });
  try {
    const result = await env.DB.prepare(
      `INSERT INTO repair_reports (id,court_id,contributor,case_id,kind,notes,evidence)
       SELECT ?,id,?,?,?,?,? FROM courts WHERE id=? AND ${visibleCourt} AND repair_report_id IS ?`
    ).bind(id, contributor, caseId, kind, notes, filename, courtId, caseId).run();
    if (!result.meta.changes) throw new RequestError('篮筐状态已变更，请刷新。', 409);
  } catch (error) {
    if (filename && !await env.DB.prepare('SELECT id FROM repair_reports WHERE id=?').bind(id).first()) {
      await env.BUCKET.delete(filename);
    }
    throw error;
  }
  return json({ id }, 201);
}

async function review(request, env) {
  if (!isAdmin(request, env)) throw new RequestError('请用已获审核权限的 ChatGPT 账号登录。', 403);
  if (request.method === 'GET') {
    const [courts, measurements, repairs, paused, awards] = await env.DB.batch([
      env.DB.prepare(`SELECT c.id,c.city,c.name,c.address,c.hoop,c.height,c.method,c.notes,c.photo,
        c.repair_report_id AS repair_case,m.id AS measurement_id,m.height AS measurement_height,m.video,
        ${displayedAccount} AS contributor_account,c.contributor AS recorded_contributor,
        (SELECT existing.id FROM courts existing WHERE existing.status='verified' AND ${matchingCourt('existing', 'c')}
          ORDER BY existing.created_at ASC LIMIT 1) AS suggested_duplicate
        FROM courts c LEFT JOIN measurements m ON m.court_id=c.id AND m.contributor=c.contributor AND m.status='pending'
        WHERE c.status='pending' ORDER BY c.created_at DESC LIMIT 100`),
      env.DB.prepare(`SELECT m.id,m.court_id,c.city,c.name,c.hoop,m.height,m.video
        FROM measurements m JOIN courts c ON c.id=m.court_id
        WHERE m.status='pending' AND m.contributor=c.contributor AND c.status='pending' AND c.repair_report_id IS NULL
        ORDER BY m.sequence ASC LIMIT 100`),
      env.DB.prepare(`SELECT r.id,r.kind,r.notes,r.evidence,r.created_at,c.name,c.city,c.hoop,c.address
        FROM repair_reports r JOIN courts c ON c.id=r.court_id
        WHERE r.status='pending' AND c.status IN ('pending','verified') AND r.case_id IS c.repair_report_id
        ORDER BY r.kind='damage' DESC,r.created_at ASC LIMIT 100`),
      env.DB.prepare(`SELECT r.id,r.notes,r.evidence,r.created_at,c.name,c.city,c.hoop,c.address
        FROM courts c JOIN repair_reports r ON r.id=c.repair_report_id
        WHERE c.status IN ('pending','verified') ORDER BY r.reviewed_at DESC LIMIT 100`),
      env.DB.prepare(`SELECT c.id,c.city,c.name,c.hoop,${awardTime} AS awarded_at,
        ${displayedAccount} AS contributor_account,c.contributor AS recorded_contributor
        FROM courts c LEFT JOIN measurements m ON m.id=c.approved_measurement
        WHERE c.status='verified' ORDER BY ${awardTime} DESC,c.created_at DESC LIMIT 40`),
    ]);
    const withUploader = ({ contributor_account, recorded_contributor, ...item }) =>
      ({ ...item, uploader: contributorLabel(contributor_account, recorded_contributor) });
    return json({ courts: courts.results.map(withUploader), measurements: measurements.results, repairs: repairs.results,
      paused: paused.results, awards: awards.results.map(withUploader) });
  }
  const { id, action, acceptance, height, duplicateOf } = await request.json();
  if (typeof id !== 'string' || !uuid.test(id)) throw new RequestError('无效的审核记录。');
  let result;
  if (action === 'approveMeasurement') {
    [result] = await env.DB.batch([
      env.DB.prepare(`UPDATE courts SET status='verified', approved_measurement=?, verified_at=CURRENT_TIMESTAMP
        WHERE status='pending' AND repair_report_id IS NULL AND ${uniqueVerification} AND EXISTS
        (SELECT 1 FROM measurements m WHERE m.id=? AND m.court_id=courts.id AND m.contributor=courts.contributor AND m.status='pending')`).bind(id, id),
      env.DB.prepare(`UPDATE measurements SET status='approved', reviewed_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='pending' AND EXISTS (SELECT 1 FROM courts WHERE approved_measurement=?)`).bind(id, id),
    ]);
  } else if (action === 'approveCourt') {
    if (!validHeight(height)) throw new RequestError('请填写 100–304 厘米之间的实测筐高整数。');
    if (typeof acceptance !== 'string' || !acceptance.trim() || acceptance.length > 300) {
      throw new RequestError('请注明核实依据，例如已经查看上传者提供的测量视频。');
    }
    result = await env.DB.prepare(`UPDATE courts SET status='verified', admin_verified_height=?, admin_verification_note=?,
      admin_verified_by=?, admin_verified_at=CURRENT_TIMESTAMP, verified_at=CURRENT_TIMESTAMP
      WHERE id=? AND status='pending' AND repair_report_id IS NULL AND ${uniqueVerification} AND NOT EXISTS
        (SELECT 1 FROM measurements WHERE court_id=courts.id AND status='pending')`)
      .bind(height, acceptance.trim(), request.headers.get('oai-authenticated-user-id'), id).run();
  } else if (action === 'markDuplicate') {
    if (typeof duplicateOf !== 'string' || !uuid.test(duplicateOf) || duplicateOf === id) {
      throw new RequestError('请选择已有的已核实点位。');
    }
    result = await env.DB.prepare(`UPDATE courts SET status='duplicate', duplicate_of=?
      WHERE id=? AND status='pending' AND EXISTS (SELECT 1 FROM courts WHERE id=? AND status='verified')`)
      .bind(duplicateOf, id, duplicateOf).run();
  } else if (action === 'rejectMeasurement') {
    if (typeof acceptance !== 'string' || !acceptance.trim() || acceptance.length > 300) {
      throw new RequestError('请填写需要补拍的内容。');
    }
    result = await env.DB.prepare(`UPDATE measurements SET status='rejected', review_note=?, reviewed_at=CURRENT_TIMESTAMP
      WHERE id=? AND status='pending'`).bind(acceptance.trim(), id).run();
  } else if (action === 'hideCourt') {
    result = await env.DB.prepare("UPDATE courts SET status='hidden' WHERE id=? AND status='pending'").bind(id).run();
  } else if (action === 'acceptDamage') {
    [result] = await env.DB.batch([
      env.DB.prepare(`UPDATE courts SET repair_report_id=? WHERE ${visibleCourt} AND repair_report_id IS NULL
        AND id=(SELECT court_id FROM repair_reports WHERE id=? AND kind='damage' AND status='pending')`).bind(id, id),
      env.DB.prepare(`UPDATE repair_reports SET status=CASE WHEN id=? THEN 'accepted' ELSE 'dismissed' END,
        reviewed_at=CURRENT_TIMESTAMP WHERE kind='damage' AND status='pending'
        AND court_id=(SELECT id FROM courts WHERE repair_report_id=?)`).bind(id, id),
    ]);
  } else if (action === 'acceptRepair') {
    if (typeof acceptance !== 'string' || !acceptance.trim() || acceptance.length > 300) {
      throw new RequestError('请记录场地方的现场验收情况。');
    }
    [result] = await env.DB.batch([
      env.DB.prepare(`UPDATE repair_reports SET status='accepted', acceptance_note=?, reviewed_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='pending' AND kind='repair'
        AND EXISTS (SELECT 1 FROM courts WHERE id=court_id AND ${visibleCourt} AND repair_report_id=case_id)`).bind(acceptance.trim(), id),
      env.DB.prepare(`UPDATE courts SET repair_report_id=NULL WHERE repair_report_id=
        (SELECT case_id FROM repair_reports WHERE id=? AND kind='repair' AND status='accepted')`).bind(id),
      env.DB.prepare(`UPDATE repair_reports SET status='dismissed', reviewed_at=CURRENT_TIMESTAMP WHERE status='pending'
        AND case_id=(SELECT case_id FROM repair_reports WHERE id=? AND kind='repair' AND status='accepted')`).bind(id),
    ]);
  } else if (action === 'dismissRepair') {
    result = await env.DB.prepare("UPDATE repair_reports SET status='dismissed', reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(id).run();
  } else {
    throw new RequestError('无效的审核操作。');
  }
  const approval = action === 'approveMeasurement' || action === 'approveCourt';
  if (!result.meta.changes) throw new RequestError(approval ?
    '点位状态已变化。请刷新后检查是否已核实、重复、暂停使用或有新上传的视频。' : '这条记录已处理，请刷新。', 409);
  return json(approval ? { ok: true, awardedPoints: 10 } : { ok: true });
}

async function serveMedia(request, env, filename, inline) {
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp|mp4|mov)$/.test(filename)) return new Response(null, { status: 404 });
  const video = /\.(mp4|mov)$/.test(filename);
  if (!isAdmin(request, env)) {
    if (video) return new Response(null, { status: 404, headers: noStore });
    const visible = await env.DB.prepare(
      "SELECT 1 FROM courts WHERE photo=? AND status='verified' UNION ALL SELECT 1 FROM checks v JOIN courts c ON c.approved_check=v.id WHERE v.photo=? AND c.status='verified' LIMIT 1"
    ).bind(filename, filename).first();
    if (!visible) return new Response(null, { status: 404, headers: noStore });
  }
  const play = video && inline;
  const object = await env.BUCKET.get(filename, play ? { range: request.headers } : undefined);
  if (!object) return new Response(null, { status: 404, headers: noStore });
  const headers = new Headers(noStore);
  object.writeHttpMetadata(headers);
  if (video && !play) headers.set('Content-Disposition', 'attachment; filename="' + filename + '"');
  if (play) {
    headers.set('Accept-Ranges', 'bytes');
    if (request.headers.has('Range') && object.range) {
      const { offset, length } = object.range;
      headers.set('Content-Range', 'bytes ' + offset + '-' + (offset + length - 1) + '/' + object.size);
      headers.set('Content-Length', String(length));
      return new Response(object.body, { status: 206, headers });
    }
  }
  return new Response(object.body, { headers });
}

function contributionScore(owner, accountId) {
  const ownership = ownedBy('contributor', owner, accountId);
  return `10*(SELECT count(*) FROM courts WHERE ${ownership} AND status='verified')
    + 5*(SELECT count(*) FROM checks WHERE ${ownership} AND status='approved')`;
}

async function readLeaderboard(env) {
  const { results } = await env.DB.prepare(`WITH scores AS (
    SELECT a.id,a.phone_tail,${contributionScore("('account:' || a.id)", 'a.id')} AS points
    FROM accounts a WHERE a.leaderboard_visible=1 AND a.phone_tail IS NOT NULL
  ), ranks AS (
    SELECT id,phone_tail,points,RANK() OVER (ORDER BY points DESC) AS place,
      count(*) OVER (PARTITION BY phone_tail) AS shared_tail
    FROM scores WHERE points>0
  )
  SELECT id,phone_tail,points,place,shared_tail FROM ranks WHERE place<=10
  ORDER BY place,id`).all();
  return json({ entries: results.map(({ id, phone_tail, points, place, shared_tail }) => ({
    name: '尾号 ' + phone_tail + (shared_tail > 1 ? ' · ' + contributorLabel(id) : ''), points, place,
  })) });
}

async function setLeaderboardVisibility(request, env, account) {
  if (!account) throw new RequestError('请先登录手机号账号。', 401);
  if (!account.phone_tail) throw new RequestError('请用手机号重新登录，确认用于展示的尾号。', 409);
  const form = await readBoundedForm(request, 1024, '排行榜设置无效。');
  const visible = form.get('visible');
  if (visible !== 'yes' && visible !== 'no') throw new RequestError('请选择是否公开上榜。');
  await env.DB.prepare('UPDATE accounts SET leaderboard_visible=? WHERE id=?')
    .bind(visible === 'yes' ? 1 : 0, account.id).run();
  return json({ ok: true });
}

async function readContributionAccount(env, scope, account, legacy, enabled) {
  const recoverable = legacy && (enabled || account) ?
    await env.DB.prepare(`SELECT ((${hasLegacyRecords}) AND NOT EXISTS
      (SELECT 1 FROM legacy_account_claims WHERE legacy_contributor=?)) AS possible`).bind(legacy, legacy, legacy).first() : null;
  const info = { account: account ? { label: contributorLabel(account.id), phoneTail: account.phone_tail,
    leaderboardVisible: Boolean(account.leaderboard_visible) } : null, phoneLogin: enabled,
    legacyClaimAvailable: Boolean(recoverable?.possible) };
  if (!scope.key) return json({ ...info, points: 0, courts: [], checks: [] });
  const [courts, checks, score] = await env.DB.batch([
    env.DB.prepare(`SELECT c.id,c.name,c.hoop,c.status,c.repair_report_id AS repair_case,${ownerMeasurement} AS measurement,
      latest.review_note,${awardTime} AS awarded_at
      FROM courts c ${latestMeasurementJoin} LEFT JOIN measurements m ON m.id=c.approved_measurement
      WHERE ${ownedBy('c.contributor')} ORDER BY c.created_at DESC LIMIT 30`).bind(scope.key, scope.accountId),
    env.DB.prepare(`SELECT c.name,c.hoop,CASE WHEN v.status='pending' THEN 'closed' ELSE v.status END status
      FROM checks v JOIN courts c ON c.id=v.court_id WHERE ${ownedBy('v.contributor')} ORDER BY v.created_at DESC LIMIT 30`)
      .bind(scope.key, scope.accountId),
    env.DB.prepare('SELECT ' + contributionScore('?', '?') + ' AS points')
      .bind(scope.key, scope.accountId, scope.key, scope.accountId),
  ]);
  return json({ ...info, points: score.results[0].points, courts: courts.results, checks: checks.results });
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) {
    throw new RequestError('请从站点页面提交。', 403);
  }
  if (path === '/training-notice') {
    if (request.method === 'GET') return trainingPage(url.searchParams.get('next') === 'admin' ? '/admin' : '/');
    if (request.method === 'POST') return acceptTraining(request, env);
  }
  if (path !== '/style.css' && !await hasTrainingConsent(request, env)) {
    if (request.method === 'GET' && (path === '/' || path === '/admin')) return trainingPage(path);
    return json({ error: '请先阅读并确认训练须知。', trainingRequired: true }, 403);
  }
  const asset = Object.hasOwn(assetPaths, path) && assetPaths[path];
  if (asset && request.method === 'GET') {
    return new Response(assets[asset[0]], { headers: {
      ...pageHeaders, 'Content-Type': asset[1] + '; charset=utf-8',
    } });
  }
  if (request.method === 'GET' && path.startsWith('/media/')) return serveMedia(request, env, path.slice(7), url.searchParams.get('play') === '1');
  if (request.method === 'GET' && path === '/api/config') {
    const account = await resolveAccount(request, env);
    return json({ amapKey: env.AMAP_KEY && env.AMAP_SECURITY_CODE ? env.AMAP_KEY : '',
      admin: isAdmin(request, env), signedIn: Boolean(request.headers.get('oai-authenticated-user-id')),
      phoneLogin: phoneLoginEnabled(env), account: account ? { label: contributorLabel(account.id) } : null });
  }
  const amapPrefix = '/_AMapService';
  if (request.method === 'GET' && path.startsWith(amapPrefix + '/')) {
    const servicePath = path.slice(amapPrefix.length);
    if (!env.AMAP_SECURITY_CODE || !env.AMAP_KEY || !/^\/v[3-5]\//.test(servicePath) ||
        url.searchParams.get('key') !== env.AMAP_KEY) {
      return new Response(null, { status: 404 });
    }
    const upstream = new URL(servicePath === '/v4/map/styles' ? 'https://webapi.amap.com' : 'https://restapi.amap.com');
    upstream.pathname = servicePath;
    upstream.search = url.search;
    upstream.searchParams.set('jscode', env.AMAP_SECURITY_CODE);
    let response;
    try {
      response = await fetch(upstream.href, {
        redirect: 'manual',
        headers: { Referer: url.origin + '/' },
      });
    } catch (error) {
      // Some runtimes include the full upstream URL in their errors.
      const message = String(error?.message || '').split(env.AMAP_SECURITY_CODE).join('[redacted]');
      console.error('AMap upstream request failed', message);
      return json({ error: '高德地图服务暂时无法连接。' }, 502);
    }
    if (response.status >= 300 && response.status < 400) {
      return json({ error: '高德地图服务返回了意外的跳转。' }, 502);
    }
    return new Response(response.body, {
      status: response.status,
      headers: { ...noStore, 'Content-Type': response.headers.get('Content-Type') || 'application/json' },
    });
  }
  if (path === '/api/review' && ['GET', 'POST'].includes(request.method)) return review(request, env);
  const token = device(request);
  if (request.method === 'GET' && path === '/api/visits') return readVisits(env, url);
  if (request.method === 'POST' && path === '/api/session') {
    if (token) return json({ ok: true });
    const newToken = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    return json({ ok: true }, 200, {
      'Set-Cookie': '__Host-court=' + newToken + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000',
    });
  }
  const legacy = token ? await digest(token) : null;
  const account = await resolveAccount(request, env);
  const enabled = phoneLoginEnabled(env);
  const claimed = !account && !enabled && legacy &&
    await env.DB.prepare('SELECT 1 FROM legacy_account_claims WHERE legacy_contributor=?').bind(legacy).first();
  const scope = contributorScope(account, claimed ? null : legacy, enabled);
  if (request.method === 'GET' && path === '/api/courts') return listCourts(env, url, scope);
  if (request.method === 'GET' && path === '/api/leaderboard') return readLeaderboard(env);
  if (request.method === 'POST' && path === '/api/leaderboard/visibility') return setLeaderboardVisibility(request, env, account);
  if (request.method === 'POST' && phoneRoutes.includes(path)) return handlePhone(request, env, path, account, legacy);
  if (request.method === 'GET' && path === '/api/me') {
    return readContributionAccount(env, scope, account, legacy, enabled);
  }
  if (request.method === 'POST' && courtRoutes.includes(path)) {
    if (path === '/api/visits' || path === '/api/repairs') {
      const contributor = scope.key || legacy;
      if (!contributor) throw new RequestError('浏览器需要允许本站使用 Cookie 才能提交。', 403);
      return path === '/api/visits' ? submitVisit(request, env, contributor) : submitRepair(request, env, contributor);
    }
    if (enabled && !account) return json({ error: '请先验证手机号，再提交点位或测量视频。', accountRequired: true }, 401);
    if (!scope.key) throw new RequestError('浏览器需要允许本站使用 Cookie 才能提交。', 403);
    if (path === '/api/checks') return submitMeasurement(request, env, scope);
    return submitCourt(request, env, scope.key);
  }
  return json({ error: '页面不存在。' }, 404);
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message }, error.status);
      if (error instanceof SyntaxError) return json({ error: '无法读取请求。' }, 400);
      console.error('Request failed', new URL(request.url).pathname, error);
      return json({ error: '服务暂时不可用，请稍后重试。' }, 500);
    }
  },
};
