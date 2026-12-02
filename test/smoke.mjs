import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const folder = await mkdtemp(join(tmpdir(), 'jump-lab-combined-'));
const port = Number(process.env.JUMP_LAB_SMOKE_PORT || 18765);
const origin = 'http://127.0.0.1:' + port;
const publicOrigin = 'https://jump-lab.example';
const coachKey = 'test-only-coach-key-for-combined-site';
const googleCoachEmail = 'coach@example.test';
const googleCoachSub = 'test-coach-google-subject';
const server = spawn(process.execPath, [fileURLToPath(new URL('../app/server.mjs', import.meta.url))], {
  env: { ...process.env, JUMP_LAB_DB: join(folder, 'training.db'), JUMP_LAB_PORT: String(port),
    JUMP_LAB_MODE: 'production', JUMP_LAB_COACH_KEY: coachKey, JUMP_LAB_PRIVACY_CONTACT: 'test@example.org',
    PHONE_LOGIN_ENABLED: '0', JUMP_LAB_PUBLIC_ORIGIN: publicOrigin, MAP_SITE_SECRET: 'test-only-map-secret-not-for-real-deployments',
    JUMP_LAB_FFMPEG: '', JUMP_LAB_ASSESSMENT_VIDEO_ENABLED: '1',
    GOOGLE_COACH_CLIENT_ID: 'test-client', GOOGLE_COACH_CLIENT_SECRET: 'test-secret',
    GOOGLE_COACH_EMAIL: googleCoachEmail, GOOGLE_COACH_SUB: googleCoachSub,
    JUMP_LAB_ICP_NUMBER: '京ICP备12345678号-1', JUMP_LAB_PUBLIC_SECURITY_NUMBER: '11000000000000' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const call = (path, options = {}) => fetch(origin + path, {
  ...options, redirect: 'manual', headers: { 'X-Forwarded-Proto': 'https', ...options.headers },
});
const body = data => ({ method: 'POST', headers: { 'Content-Type': 'application/json', Origin: publicOrigin }, body: JSON.stringify(data) });
const fields = data => ({ method: 'POST', headers: { Origin: publicOrigin }, body: new URLSearchParams(data) });
const cookie = result => result.headers.getSetCookie()[0].split(';')[0];
function using(options, ...cookies) {
  return { ...options, headers: { ...options?.headers, Cookie: cookies.join('; ') } };
}

try {
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(([code]) => { throw new Error('Server exited ' + code); })]);
  assert.equal((await fetch(origin + '/healthz')).status, 200);
  assert.equal((await fetch(origin + '/map/')).status, 403);
  const home = await (await call('/')).text();
  assert.match(home, /href="\/map\/"/);
  assert.match(home, /href="#online-coaching"/);
  assert.match(home, /assessmentForm/);
  assert.doesNotMatch(home, /id="training"|12周怎么练/);
  assert.match(home, /京ICP备12345678号-1/);
  assert.match(home, /公安联网备案 11000000000000 号/);
  const previousTrainingPage = await call('/training');
  assert.equal(previousTrainingPage.status, 302);
  assert.equal(previousTrainingPage.headers.get('location'), '/#online-coaching');
  assert.match(await (await call('/manage')).text(), /\/map\/admin/);
  assert.equal((await call('/api/coach/registrations')).status, 401);
  assert.equal((await call('/api/coach/registrations', { headers: { Authorization: 'Bearer ' + coachKey } })).status, 401);
  const googleStart = await call('/coach/google');
  assert.equal(googleStart.status, 303);
  const login = new URL(googleStart.headers.get('location'));
  assert.equal(login.hostname, 'accounts.google.com');
  assert.equal(login.searchParams.get('code_challenge_method'), 'S256');
  assert.equal((await call('/coach/google/callback?state=invalid&code=test', using({}, cookie(googleStart))))
    .headers.get('location'), '/coach?login=denied');
  const registration = await call('/api/register', body({
    name: '测试学员', dataConsent: true, healthConsent: true,
    assessment: { reach: 220, standing: 265, days: '3', equipment: '自重', pain: 'no', history: 'no' },
  }));
  assert.equal(registration.status, 201);
  const { uploadToken, reference, code } = await registration.json();
  assert.equal(code, undefined);
  assert.equal((await call('/api/student', { headers: { Authorization: 'Bearer ' + uploadToken } })).status, 401);
  assert.equal((await call('/api/student', { headers: { Authorization: 'Bearer ' + reference } })).status, 401);
  const sessionPayload = Buffer.from(JSON.stringify({ sub:googleCoachSub, email:googleCoachEmail,
    expires:Math.floor(Date.now()/1000)+600 })).toString('base64url');
  const signature = createHmac('sha256',coachKey).update('__Host-jl-coach:' + sessionPayload).digest('hex');
  const coach = { Cookie: '__Host-jl-coach=' + sessionPayload + '.' + signature };
  const testVideo = Buffer.from('0000ftypisomdata0000000');
  for (const kind of ['arm-swing','hands-on-hips','drop-jump','sprint','approach-reach']) {
    const uploaded = await call('/api/assessment/video/' + kind, { method:'PUT',
      headers:{Authorization:'Bearer '+uploadToken,'X-Video-Consent':'yes'}, body:testVideo });
    assert.equal(uploaded.status,201);
  }
  const registrations = await (await call('/api/coach/registrations', { headers: coach })).json();
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].id,reference);
  assert.equal(registrations[0].queryCode,null);
  assert.deepEqual(registrations[0].videos,['approach-reach','arm-swing','hands-on-hips','sprint']);
  assert.ok(registrations[0].dropJump?.revision);
  const videoPathCoach = '/api/coach/registrations/' + reference + '/video/sprint';
  assert.equal((await call(videoPathCoach)).status,401);
  const selectedClip = await call(videoPathCoach,{headers:{...coach,Range:'bytes=0-7'}});
  assert.equal(selectedClip.status,206);
  assert.equal(selectedClip.headers.get('cache-control'),'private, no-store');
  const plan = body({ draft: '测试训练计划', publish: true });
  const publish = () => call('/api/coach/registrations/' + reference, {
    ...plan, method: 'PUT', headers: { ...plan.headers, ...coach },
  });
  assert.equal((await publish()).status,409);
  const payment = body({ confirmed:true });
  const confirmPayment = () => call('/api/coach/registrations/' + reference + '/payment', {
    ...payment, headers:{...payment.headers,...coach},
  });
  const paid = await (await confirmPayment()).json();
  assert.match(paid.queryCode,/^[\w-]{24}$/);
  assert.equal((await (await confirmPayment()).json()).queryCode,paid.queryCode);
  const student = { Authorization: 'Bearer ' + paid.queryCode };
  assert.equal((await publish()).status,200);
  const studentView = await (await call('/api/student', { headers: student })).json();
  assert.equal(studentView.plan, '测试训练计划');
  assert.equal('assessment' in studentView, false);
  assert.equal((await call('/api/student/feedback',{...body({message:'test'}),headers:student})).status,404);

  assert.match(await (await call('/map/')).text(), /扣篮时严禁抓框/);
  assert.equal((await call('/map/api/courts')).status, 403);
  const notice = await call('/map/training-notice', fields({ version: '2', accepted: 'yes', returnTo: '/' }));
  assert.equal(notice.status, 303);
  assert.equal(notice.headers.get('location'), '/map/');
  const gate = cookie(notice);
  assert.match(await (await call('/map/', using({}, gate))).text(), /\/map\/app.js/);
  assert.match(await (await call('/map/app.js', using({}, gate))).text(), /fetch\('\/map' \+ path/);
  assert.equal((await call('/map/api/review', using({
    headers: { 'oai-authenticated-user-id': 'forged', 'oai-authenticated-user-email': 'map-admin@local.invalid' },
  }, gate))).status, 403);
  const loggedIn = await call('/map/admin-login', fields({ key: coachKey }));
  assert.equal(loggedIn.status, 303);
  const admin = cookie(loggedIn);
  assert.equal((await call('/map/api/review', using({}, gate, admin))).status, 200);
  const contributor = cookie(await call('/map/api/session', using({ method: 'POST', headers: { Origin: publicOrigin } }, gate)));
  const point = new FormData();
  for (const [k, v] of Object.entries({ city: '上海市', name: '合并测试点位', address: '测试路', hoop: '东侧', height: '270', method: '估测', access: '免费', consent: 'yes' })) point.set(k, v);
  point.set('photo', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' }), 'test.png');
  const validPhoto = point.get('photo');
  point.set('photo', new Blob([validPhoto, new Uint8Array(400_001 - validPhoto.size)], { type: 'image/png' }), 'too-large.png');
  const oversizedPhoto = await call('/map/api/courts', using({ method: 'POST', headers: { Origin: publicOrigin }, body: point }, gate, contributor));
  assert.equal(oversizedPhoto.status, 400);
  assert.match((await oversizedPhoto.json()).error, /400 KB/);
  point.set('photo', validPhoto);
  const posted = await call('/map/api/courts', using({ method: 'POST', headers: { Origin: publicOrigin }, body: point }, gate, contributor));
  assert.equal(posted.status, 201, await posted.clone().text());
  const { id } = await posted.json();
  const measurement = new FormData();
  measurement.set('courtId', id);
  measurement.set('height', '267');
  measurement.set('video', new Blob(['0000ftypisomdata0000000'], { type: 'video/mp4' }), 'test.mp4');
  const submitVideo = await call('/map/api/checks', using({ method: 'POST', headers: { Origin: publicOrigin }, body: measurement }, gate, contributor));
  assert.equal(submitVideo.status, 201, await submitVideo.clone().text());
  const { id: measurementId } = await submitVideo.json();
  const videoPath = '/map/media/' + measurementId + '.mp4?play=1';
  assert.equal((await call(videoPath, using({}, gate, contributor))).status, 404);
  const range = await call(videoPath, using({ headers: { Range: 'bytes=0-7' } }, gate, admin));
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 8);
  const approve = using(body({ id: measurementId, action: 'approveMeasurement' }), gate, admin);
  assert.equal((await call('/map/api/review', approve)).status, 200);
  assert.equal((await call('/map/api/review', approve)).status, 409);
  const mine = await (await call('/map/api/me', using({}, gate, contributor))).json();
  assert.equal(mine.points, 10);
  const list = await (await call('/map/api/courts', using({}, gate))).json();
  assert.equal(list.items[0].height, 267);
  assert.equal((await call('/map/media/' + list.items[0].photo, using({}, gate))).status, 200);
  const ranking = async () => (await (await call('/map/api/leaderboard', using({}, gate))).json()).entries;
  assert.deepEqual(await ranking(), []);
  const mapDb = new DatabaseSync(join(folder, 'map.db'));
  try {
    const accountId = mapDb.prepare("INSERT INTO accounts (phone_key,phone_tail) VALUES ('fixture','0042')").run().lastInsertRowid;
    const accountToken = 'a'.repeat(64);
    const tokenHash = createHash('sha256').update(accountToken).digest('hex');
    mapDb.prepare('INSERT INTO account_sessions VALUES (?,?,?)').run(tokenHash, accountId, Math.floor(Date.now() / 1000) + 3600);
    mapDb.prepare('INSERT INTO legacy_account_claims (legacy_contributor,account_id) SELECT contributor,? FROM courts WHERE id=?')
      .run(accountId, id);
    const accountCookie = '__Host-account=' + accountToken;
    const visibility = value => using(fields({ visible: value }), gate, accountCookie);
    assert.equal((await call('/map/api/leaderboard/visibility', using(fields({ visible: 'yes' }), gate))).status, 401);
    assert.equal((await call('/map/api/leaderboard/visibility', visibility('yes'))).status, 200);
    assert.deepEqual(await ranking(), [{ name: '尾号 0042', points: 10, place: 1 }]);
    const authenticatedMine = await (await call('/map/api/me', using({}, gate, accountCookie))).json();
    assert.equal(authenticatedMine.points, 10);
    assert.equal((await call('/map/api/leaderboard/visibility', visibility('no'))).status, 200);
    assert.deepEqual(await ranking(), []);
  } finally {
    mapDb.close();
  }
  console.log('Production routing, coach plan delivery, map notice, uploads, admin-only video, and one-time 10-point award passed.');
} finally {
  if (server.exitCode === null) {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  await rm(folder, { recursive: true, force: true });
}
