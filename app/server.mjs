import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { maxVideoBytes, playableMp4, measureDropJump } from './drop-jump.mjs';
import { byteRange, createMapHandler } from './map-runtime.mjs';
import { coachAuth } from './coach-auth.mjs';

const production = process.env.JUMP_LAB_MODE === 'production';
const contact = process.env.JUMP_LAB_PRIVACY_CONTACT?.trim();
const configuredKey = process.env.JUMP_LAB_COACH_KEY?.trim();
const dbPath = process.env.JUMP_LAB_DB;
if (production && (!dbPath || !contact || !configuredKey || configuredKey.length < 24 || configuredKey.startsWith('REPLACE_WITH_'))) {
  throw new Error('Production requires JUMP_LAB_DB, JUMP_LAB_PRIVACY_CONTACT and a strong JUMP_LAB_COACH_KEY.');
}
const trainingDbPath = dbPath || fileURLToPath(new URL('./jump-lab.db', import.meta.url));
const db = new DatabaseSync(trainingDbPath);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS registrations (
  id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, created TEXT NOT NULL,
  name TEXT NOT NULL, assessment TEXT NOT NULL, draft TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '待审核'
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY, registration TEXT NOT NULL REFERENCES registrations(id),
  created TEXT NOT NULL, message TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drop_jump_videos (
  registration TEXT PRIMARY KEY REFERENCES registrations(id),
  revision TEXT NOT NULL, created TEXT NOT NULL, media BLOB NOT NULL, result TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS assessment_videos (
  registration TEXT NOT NULL REFERENCES registrations(id),
  kind TEXT NOT NULL, created TEXT NOT NULL, media BLOB NOT NULL,
  PRIMARY KEY(registration,kind)
);
`);
const registrationColumns = db.prepare('PRAGMA table_info(registrations)').all();
for (const [name, type] of [['intake_version', 'INTEGER NOT NULL DEFAULT 0'], ['paid_at', 'TEXT'], ['query_code', 'TEXT']]) {
  if (!registrationColumns.some(column => column.name === name)) db.exec('ALTER TABLE registrations ADD COLUMN ' + name + ' ' + type);
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS registrations_query_code ON registrations(query_code)');
const assessmentVideoKinds = new Set(['arm-swing', 'hands-on-hips', 'drop-jump', 'sprint', 'approach-reach']);
const studentVideoUploads = process.env.JUMP_LAB_ASSESSMENT_VIDEO_ENABLED === '1';
const digest = value => createHash('sha256').update(value).digest();
const supplied = configuredKey;
const saved = db.prepare("SELECT value FROM settings WHERE key='coach'").get();
const coachKey = supplied || saved?.value || randomBytes(18).toString('base64url');
if (!saved && !supplied) db.prepare("INSERT INTO settings VALUES ('coach',?)").run(coachKey);
const coachLogin = coachAuth(coachKey);
const mapHandler = await createMapHandler({
  dbPath: join(dirname(trainingDbPath), 'map.db'), mediaPath: join(dirname(trainingDbPath), 'map-media'),
  coachKey, production,
});

function credentials(req) {
  return (req.headers.authorization || '').replace(/^Bearer /, '');
}
function answer(res, code, value) {
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
}
function serveMedia(req, res, bytes, type, cache) {
  const headers = {'Content-Type': type, 'Cache-Control': cache, 'Accept-Ranges': 'bytes'};
  const size = bytes.length;
  const range = byteRange(req.headers.range, size);
  if (req.headers.range && !range) return res.writeHead(416, {...headers, 'Content-Range': 'bytes */' + size}).end();
  const end = range ? range.offset + range.length : size;
  const part = range ? bytes.subarray(range.offset, end) : bytes;
  if (range) headers['Content-Range'] = 'bytes ' + range.offset + '-' + (end - 1) + '/' + size;
  res.writeHead(range ? 206 : 200, {...headers, 'Content-Length': part.length});
  return res.end(req.method === 'HEAD' ? undefined : part);
}
async function readBytes(req, limit) {
  const tooLarge = () => Object.assign(new Error('文件或提交内容过大。'),{status:413});
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function body(req) {
  const bytes = await readBytes(req,100000);
  try { return JSON.parse(bytes); }
  catch { throw Object.assign(new Error('提交格式有误。'),{status:400}); }
}
const short = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
function screeningRecord(a) {
  const fields = {};
  if (a.pain !== 'no' || a.history !== 'no') return fields;
  for (const [key, min, max, integer] of [
    ['longJump',1,400,false], ['reboundCount',0,10,true],
    ['leftControl',0,5,true], ['rightControl',0,5,true]
  ]) {
    const raw = a[key];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw))) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) return null;
    fields[key] = value;
  }
  return fields;
}
function validate(input) {
  const a = input?.assessment;
  const name = short(input?.name, 40);
  if (!name || !a || typeof a !== 'object' || input.dataConsent !== true || input.healthConsent !== true) return;
  const reach = Number(a.reach), standing = Number(a.standing), running = Number(a.running || 0);
  const weight = Number(a.weight || 0), squat = Number(a.squat || 0);
  if (![reach, standing, running, weight, squat].every(Number.isFinite) ||
      reach < 100 || reach > 320 || standing < reach || standing > 450 ||
      (running !== 0 && (running < reach || running > 450)) ||
      (weight !== 0 && (weight < 25 || weight > 300)) || squat < 0 || squat > 550 ||
      !['2','3','4'].includes(String(a.days)) ||
      !['自重','哑铃','杠铃与深蹲架'].includes(a.equipment) ||
      !['no','yes','unknown'].includes(a.pain) || !['no','yes','unknown'].includes(a.history)) return;
  const screening = screeningRecord(a);
  if (screening === null) return;
  return {name, assessment:{reach,standing,running,weight,squat,days:String(a.days),equipment:a.equipment,
    pain:a.pain,history:a.history,goal:short(a.goal,80),experience:short(a.experience,100),
    weekdays:short(a.weekdays,30),movement:short(a.movement,160),...screening}};
}
function dropJumpSummary(id) {
  const row = db.prepare('SELECT revision,created,result FROM drop_jump_videos WHERE registration=?').get(id);
  return row ? {revision:row.revision,created:row.created,report:row.result ? JSON.parse(row.result) : null} : null;
}
const icp = process.env.JUMP_LAB_ICP_NUMBER?.trim();
const publicSecurityNumber = process.env.JUMP_LAB_PUBLIC_SECURITY_NUMBER?.trim();
const filingLinks = [
  icp && /^[\p{Script=Han}\p{Letter}\d -]{1,50}$/u.test(icp)
    ? '<a href="https://beian.miit.gov.cn/" rel="noopener">' + icp + '</a>' : '',
  publicSecurityNumber && /^\d{14,20}$/.test(publicSecurityNumber)
    ? '<a href="https://beian.mps.gov.cn/#/query/webSearch?code=' + publicSecurityNumber +
      '" rel="noopener">公安联网备案 ' + publicSecurityNumber + ' 号</a>' : '',
].filter(Boolean).join(' · ');
const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8').replace('<!--FILING_LINKS-->', filingLinks);
const html = studentVideoUploads ? page : page.replace(/<!-- assessment-videos -->[\s\S]*?<!-- \/assessment-videos -->/g, '');
const coachSection = readFileSync(new URL('./coach-section.html', import.meta.url), 'utf8');
const coachPage = html.replace('</style>', 'body>header, main>section:not(#coach-admin){display:none}</style>').replace('</main>', coachSection + '</main>');
const managementPage = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>弹跳实验室管理</title><link rel="stylesheet" href="/map/style.css"><main class="training"><h1>网站管理</h1>
<div class="card-actions"><a class="primary" href="/coach">教练后台</a><a class="primary" href="/map/admin">点位审核</a>
<a class="secondary" href="/">返回首页</a></div></main></html>`;
const ui = readFileSync(new URL('./workflow.js', import.meta.url));
const publicAssets = new Map([
  ['/assets/reach-before.jpg', { type: 'image/jpeg', bytes: readFileSync(new URL('./assets/reach-before.jpg', import.meta.url)) }],
  ['/assets/reach-326.png', { type: 'image/png', bytes: readFileSync(new URL('./assets/reach-326.png', import.meta.url)) }],
  ['/assets/coach-showcase.mp4', { type: 'video/mp4', bytes: readFileSync(new URL('./assets/coach-showcase.mp4', import.meta.url)) }],
]);
for (let number = 1; number <= 7; number++) {
  const path = '/assets/online-feedback-' + number + '.webp';
  publicAssets.set(path, { type: 'image/webp', bytes: readFileSync(new URL('.' + path, import.meta.url)) });
}
const server = http.createServer(async (req,res) => {
  try {
    const path = new URL(req.url,'http://localhost').pathname;
    const method = req.method;
    if (method === 'GET' && path === '/map') {
      res.writeHead(308, { Location: '/map/' }).end();
      return;
    }
    if (path.startsWith('/map/') || path.startsWith('/_AMapService/')) return await mapHandler(req, res);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (method === 'GET' && path === '/healthz') {
      db.prepare('SELECT 1').get();
      return answer(res,200,{ok:true});
    }
    if (production && req.headers['x-forwarded-proto'] !== 'https') {
      return answer(res,403,{error:'请使用 HTTPS 地址访问。'});
    }
    if (method === 'GET' && path === '/coach/google') return coachLogin.start(res);
    if (method === 'GET' && path === '/coach/google/callback') {
      return await coachLogin.callback(req, res, new URL(req.url, 'http://localhost').searchParams);
    }
    const expectedOrigin = process.env.JUMP_LAB_PUBLIC_ORIGIN || 'http://' + req.headers.host;
    if (method === 'POST' && path === '/coach/logout' && req.headers.origin === expectedOrigin) return coachLogin.logout(res);
    const asset = publicAssets.get(path);
    if ((method === 'GET' || method === 'HEAD') && asset) {
      return serveMedia(req,res,asset.bytes,asset.type,'public, max-age=3600');
    }
    if (method === 'GET' && path === '/api/site') {
      return answer(res,200,{contact:contact || '教练',coachLogin:coachLogin.ready});
    }
    if (method === 'GET' && path === '/training') {
      res.writeHead(302, { Location: '/#online-coaching' });
      return res.end();
    }
    if (method === 'GET' && ['/', '/coach', '/manage', '/workflow.js'].includes(path)) {
      const page = path !== '/workflow.js';
      res.writeHead(200,{'Content-Type':page?'text/html; charset=utf-8':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      return res.end(path === '/coach' ? coachPage : path === '/manage' ? managementPage : page ? html : ui);
    }
    if (method === 'POST' && path === '/api/register') {
      const record = validate(await body(req));
      if (!record) return answer(res,400,{error:'请核对称呼、评估数据和训练选项。'});
      const id = randomUUID();
      const code = randomBytes(18).toString('base64url');
      db.prepare('INSERT INTO registrations(id,token,created,name,assessment,intake_version) VALUES (?,?,?,?,?,1)')
        .run(id,digest(code).toString('hex'),new Date().toISOString(),record.name,JSON.stringify(record.assessment));
      return answer(res,201,{uploadToken:code, reference:id});
    }
    const uploadMatch = path.match(/^\/api\/assessment\/video\/([a-z-]+)$/);
    if (method === 'PUT' && !studentVideoUploads && (uploadMatch || path === '/api/student/drop-jump')) {
      return answer(res,403,{error:'学员评估视频上传已暂停。'});
    }
    if (method === 'PUT' && uploadMatch && assessmentVideoKinds.has(uploadMatch[1])) {
      const registration = db.prepare('SELECT id, assessment FROM registrations WHERE token=? AND intake_version=1')
        .get(digest(credentials(req)).toString('hex'));
      if (!registration) return answer(res,401,{error:'报名上传凭证无效。'});
      if (req.headers['x-video-consent'] !== 'yes') return answer(res,400,{error:'请确认允许教练查看评估视频。'});
      const kind = uploadMatch[1];
      const assessment = JSON.parse(registration.assessment);
      if (kind === 'drop-jump' && (assessment.pain !== 'no' || assessment.history !== 'no')) {
        return answer(res,400,{error:'暂不接收跳深视频，请先让教练复核身体情况。'});
      }
      const media = await playableMp4(await readBytes(req,maxVideoBytes));
      const created = new Date().toISOString();
      const statements = kind === 'drop-jump'
        ? db.prepare("INSERT INTO drop_jump_videos(registration,revision,created,media,result) VALUES (?,?,?,?,'') ON CONFLICT(registration) DO NOTHING")
          .run(registration.id,randomUUID(),created,media)
        : db.prepare('INSERT INTO assessment_videos(registration,kind,created,media) VALUES (?,?,?,?) ON CONFLICT(registration,kind) DO NOTHING')
          .run(registration.id,kind,created,media);
      return answer(res,statements.changes ? 201 : 200,{received:true});
    }
    if (path.startsWith('/api/coach/')) {
      if (!coachLogin.authorized(req)) return answer(res,401,{error:'请使用授权的 Google 教练账号登录。'});
      if (method !== 'GET' && method !== 'HEAD' && req.headers.origin !== expectedOrigin) return answer(res,403,{error:'请从教练后台提交。'});
      if (method === 'GET' && path === '/api/coach/registrations') {
        const rows = db.prepare(`SELECT id,created,name,assessment,draft,plan,status,
          paid_at AS paidAt,query_code AS queryCode,intake_version AS intakeVersion
          FROM registrations ORDER BY created DESC`).all();
        const videos = db.prepare('SELECT kind FROM assessment_videos WHERE registration=? ORDER BY kind');
        return answer(res,200,rows.map(row=>({...row,assessment:JSON.parse(row.assessment),
          videos:videos.all(row.id).map(({kind})=>kind), dropJump:dropJumpSummary(row.id)})));
      }
      const recordRoute = path.match(/^\/api\/coach\/registrations\/([0-9a-f-]+)\/payment$/);
      if (method === 'POST' && recordRoute) {
        if ((await body(req))?.confirmed !== true) return answer(res,400,{error:'请确认已核对真实到账。'});
        const id = recordRoute[1];
        db.prepare('UPDATE registrations SET paid_at=?,query_code=? WHERE id=? AND paid_at IS NULL')
          .run(new Date().toISOString(),randomBytes(18).toString('base64url'),id);
        const row = db.prepare('SELECT paid_at AS paidAt,query_code AS queryCode FROM registrations WHERE id=?').get(id);
        return answer(res,row?200:404,row||{error:'找不到该报名。'});
      }
      const videoRoute = path.match(/^\/api\/coach\/registrations\/([0-9a-f-]+)\/video\/([a-z-]+)$/);
      if ((method === 'GET' || method === 'HEAD') && videoRoute && assessmentVideoKinds.has(videoRoute[2])) {
        const video = db.prepare('SELECT media FROM assessment_videos WHERE registration=? AND kind=?')
          .get(videoRoute[1],videoRoute[2]);
        if (!video) return answer(res,404,{error:'未收到该视频。'});
        return serveMedia(req,res,Buffer.from(video.media),'video/mp4','private, no-store');
      }
      const dropJumpRoute = path.match(/^\/api\/coach\/registrations\/([0-9a-f-]+)\/drop-jump$/);
      if (dropJumpRoute && method === 'GET') {
        const video = db.prepare('SELECT media FROM drop_jump_videos WHERE registration=? AND revision=?')
          .get(dropJumpRoute[1],new URL(req.url,'http://localhost').searchParams.get('revision'));
        if (!video) return answer(res,404,{error:'视频已更新，请刷新此学员的报名记录。'});
        res.writeHead(200,{'Content-Type':'video/mp4','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        return res.end(video.media);
      }
      if (dropJumpRoute && method === 'PUT') {
        const input = await body(req);
        const report = measureDropJump(input);
        if (!report) return answer(res,400,{error:'请核对帧率、台高和三个标记时刻的先后顺序。'});
        const revision = short(input?.revision,36);
        const current = dropJumpSummary(dropJumpRoute[1]);
        if (!current || current.revision !== revision) {
          return answer(res,409,{error:'视频已更新，请刷新学员记录后重测。'});
        }
        const note = short(input?.note,600);
        const {contact,flight,height,rsi,ratio,fps,boxHeight} = report;
        const published = input?.publish === true
          ? {contact,flight,height,rsi,ratio,fps,boxHeight,note,at:new Date().toISOString()}
          : (current.report?.published ?? null);
        const updated = {...report,note,published};
        db.prepare('UPDATE drop_jump_videos SET result=? WHERE registration=? AND revision=?')
          .run(JSON.stringify(updated),dropJumpRoute[1],revision);
        return answer(res,200,{report:updated});
      }
      const route = path.match(/^\/api\/coach\/registrations\/([0-9a-f-]+)$/);
      if (method === 'PUT' && route) {
        const input = await body(req);
        const draft = short(input?.draft,30000);
        if (!draft) return answer(res,400,{error:'请填写计划内容。'});
        const row = input.publish === true
          ? db.prepare("UPDATE registrations SET draft=?,plan=?,status='已交付' WHERE id=? AND (intake_version=0 OR paid_at IS NOT NULL) RETURNING id").get(draft,draft,route[1])
          : db.prepare('UPDATE registrations SET draft=? WHERE id=? AND (intake_version=0 OR paid_at IS NOT NULL) RETURNING id').get(draft,route[1]);
        if (!row && db.prepare('SELECT 1 FROM registrations WHERE id=?').get(route[1])) {
          return answer(res,409,{error:'请先核对到账并发放计划查询码。'});
        }
        return answer(res,row?200:404,row?{ok:true}:{error:'找不到该报名。'});
      }
    }
    if (path === '/api/student' || path === '/api/student/drop-jump') {
      const code = credentials(req);
      const row = db.prepare(`SELECT id,name,status,plan,intake_version FROM registrations
        WHERE (query_code=? AND paid_at IS NOT NULL) OR (intake_version=0 AND token=?)`).get(code,digest(code).toString('hex'));
      if (!row) return answer(res,401,{error:'学员查询码不正确。'});
      if (method === 'PUT' && path === '/api/student/drop-jump') {
        if (row.intake_version !== 0) return answer(res,405,{error:'请在评估阶段上传测试视频。'});
        if (req.headers['x-video-consent'] !== 'yes') return answer(res,400,{error:'请确认允许教练使用此视频进行训练评估。'});
        const bytes = await readBytes(req,maxVideoBytes);
        const media = await playableMp4(bytes);
        db.prepare(`INSERT INTO drop_jump_videos(registration,revision,created,media,result) VALUES (?,?,?,?, '')
          ON CONFLICT(registration) DO UPDATE SET revision=excluded.revision,created=excluded.created,media=excluded.media,result=''`)
          .run(row.id,randomUUID(),new Date().toISOString(),media);
        return answer(res,201,{received:true});
      }
      if (method === 'GET' && path === '/api/student') {
        const dropJump = dropJumpSummary(row.id);
        return answer(res,200,{name:row.name,status:row.status,plan:row.plan,dropJump:dropJump ? {created:dropJump.created,feedback:dropJump.report?.published ?? null} : null});
      }
    }
    return answer(res,404,{error:'页面不存在。'});
  } catch (err) {
    if (!err.status) console.error(err.message);
    if (!res.headersSent) answer(res,err.status||500,{error:err.status?err.message:'服务器暂时无法处理，请重试。'});
  }
});
const port = Number(process.env.JUMP_LAB_PORT || 8765);
server.listen(port,'127.0.0.1',()=>{
  console.log('网站 http://127.0.0.1:'+port+'/');
  console.log('教练后台 http://127.0.0.1:'+port+'/coach#coach-admin');
  if (!production) console.log('教练访问码 '+coachKey);
});

