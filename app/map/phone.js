const accountDuration = 30 * 86_400;
const codeDuration = 5 * 60;
const accountCookie = '__Host-account';
const phoneRoutes = ['/api/phone/send', '/api/phone/verify', '/api/phone/logout', '/api/phone/claim'];

function phoneLoginEnabled(env) {
  return env.PHONE_LOGIN_ENABLED === '1' && Boolean(env.PHONE_AUTH_SECRET &&
    env.TENCENT_SMS_SECRET_ID && env.TENCENT_SMS_SECRET_KEY &&
    env.TENCENT_SMS_APP_ID && env.TENCENT_SMS_SIGN && env.TENCENT_SMS_TEMPLATE_ID);
}

function accountToken(request) {
  return request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-account=([a-f0-9]{64})(?:;|$)/)?.[1] || '';
}

async function resolveAccount(request, env) {
  const token = accountToken(request);
  if (!token) return null;
  return await env.DB.prepare(`SELECT a.id,a.phone_tail,a.leaderboard_visible
    FROM account_sessions s JOIN accounts a ON a.id=s.account_id
    WHERE s.token_hash=? AND s.expires_at>?`)
    .bind(await digest(token), Math.floor(Date.now() / 1000)).first() || null;
}

function accountContributor(id) {
  return 'account:' + id;
}

function contributorScope(account, legacy, enabled) {
  return { key: account ? accountContributor(account.id) : enabled ? null : legacy, accountId: account?.id ?? null };
}

function ownedBy(column, owner = '?', accountId = '?') {
  return `(${column}=${owner} OR ${column} IN (SELECT legacy_contributor FROM legacy_account_claims WHERE account_id=${accountId}))`;
}

function contributorLabel(accountId, legacy) {
  if (accountId) return '扣友 ' + String(accountId).padStart(6, '0');
  return legacy ? '旧上传者 ' + legacy.slice(0, 8) : null;
}

function phoneNumber(form) {
  const value = field(form, 'phone', 24).replace(/[\s-]/g, '');
  const national = value.replace(/^(?:\+86|0086|86)/, '');
  if (!/^1[3-9]\d{9}$/.test(national)) throw new RequestError('请输入有效的中国大陆手机号。');
  return '+86' + national;
}

async function signSha256(secret, value) {
  const key = await crypto.subtle.importKey('raw', typeof secret === 'string' ? encoder.encode(secret) : secret,
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

async function phoneHash(env, message) {
  return hex(await signSha256(env.PHONE_AUTH_SECRET, message));
}

function verificationCode() {
  const word = new Uint32Array(1);
  do { crypto.getRandomValues(word); } while (word[0] >= 4_294_000_000);
  return String(word[0] % 1_000_000).padStart(6, '0');
}

async function sendTencentCode(env, phone, code, now) {
  const host = 'sms.tencentcloudapi.com';
  const date = new Date(now * 1000).toISOString().slice(0, 10);
  const scope = date + '/sms/tc3_request';
  const contentType = 'application/json; charset=utf-8';
  const signedHeaders = 'content-type;host';
  const body = JSON.stringify({
    PhoneNumberSet: [phone], SmsSdkAppId: env.TENCENT_SMS_APP_ID, TemplateId: env.TENCENT_SMS_TEMPLATE_ID,
    SignName: env.TENCENT_SMS_SIGN,
    TemplateParamSet: env.TENCENT_SMS_TEMPLATE_INCLUDES_MINUTES === '1' ? [code, String(codeDuration / 60)] : [code],
  });
  const canonical = 'POST\n/\n\ncontent-type:' + contentType + '\nhost:' + host + '\n\n' + signedHeaders + '\n' + await digest(body);
  const stringToSign = 'TC3-HMAC-SHA256\n' + now + '\n' + scope + '\n' + await digest(canonical);
  const dateKey = await signSha256('TC3' + env.TENCENT_SMS_SECRET_KEY, date);
  const serviceKey = await signSha256(dateKey, 'sms');
  const signingKey = await signSha256(serviceKey, 'tc3_request');
  const signature = hex(await signSha256(signingKey, stringToSign));
  const response = await fetch('https://' + host + '/', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: {
      'Content-Type': contentType,
      'X-TC-Action': 'SendSms', 'X-TC-Version': '2021-01-11', 'X-TC-Region': 'ap-guangzhou',
      'X-TC-Timestamp': String(now),
      Authorization: 'TC3-HMAC-SHA256 Credential=' + env.TENCENT_SMS_SECRET_ID + '/' + scope +
        ', SignedHeaders=' + signedHeaders + ', Signature=' + signature,
    },
    body,
  });
  const result = await response.json();
  if (!response.ok || result.Response?.SendStatusSet?.[0]?.Code !== 'Ok') {
    throw new RequestError('暂时无法发送验证码，请稍后重试。', 503);
  }
}

async function limitPhoneSend(request, env, phoneKey, now) {
  const day = Math.floor((now + 8 * 3600) / 86_400);
  const configured = Number(env.PHONE_SMS_DAILY_LIMIT);
  const total = Number.isInteger(configured) && configured > 0 ? Math.min(configured, 1000) : 200;
  const ip = request.headers.get('CF-Connecting-IP');
  const buckets = [['phone:' + phoneKey, 5, 60]];
  if (ip) buckets.push(['ip:' + await phoneHash(env, 'ip:' + day + ':' + ip), 20, 0]);
  buckets.push(['global', total, 0]);
  for (const [bucket, limit, cooldown] of buckets) {
    const result = await env.DB.prepare(`INSERT INTO phone_send_limits (bucket,day,count,sent_at) VALUES (?,?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET day=excluded.day,count=CASE WHEN day=excluded.day THEN count+1 ELSE 1 END,sent_at=excluded.sent_at
      WHERE (day<>excluded.day OR count<?) AND sent_at<=?`).bind(bucket, day, now, limit, now - cooldown).run();
    if (!result.meta.changes) throw new RequestError('验证码发送过于频繁，请稍后再试。', 429);
  }
}

async function sendPhoneChallenge(request, env, form) {
  if (form.get('consent') !== 'yes') throw new RequestError('请先确认手机号用途。');
  const phone = phoneNumber(form);
  const key = await phoneHash(env, 'phone:' + phone);
  const now = Math.floor(Date.now() / 1000);
  await limitPhoneSend(request, env, key, now);
  const challenge = crypto.randomUUID();
  const code = verificationCode();
  const hashed = await phoneHash(env, 'code:' + challenge + ':' + code);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM phone_codes WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM phone_send_limits WHERE day<?').bind(Math.floor((now + 8 * 3600) / 86_400) - 1),
    env.DB.prepare(`INSERT INTO phone_codes (phone_key,challenge,code_hash,expires_at) VALUES (?,?,?,?)
      ON CONFLICT(phone_key) DO UPDATE SET challenge=excluded.challenge, code_hash=excluded.code_hash,
      expires_at=excluded.expires_at, attempts=0, consumed_by=NULL`).bind(key, challenge, hashed, now + codeDuration),
  ]);
  try {
    await sendTencentCode(env, phone, code, now);
  } catch {
    await env.DB.prepare('DELETE FROM phone_codes WHERE phone_key=? AND challenge=?').bind(key, challenge).run();
    throw new RequestError('暂时无法发送验证码，请稍后重试。', 503);
  }
  return json({ ok: true, challenge, expiresIn: codeDuration });
}

async function verifyPhoneChallenge(request, env, form) {
  const phone = phoneNumber(form);
  const challenge = field(form, 'challenge', 36);
  const code = field(form, 'code', 6);
  if (!uuid.test(challenge) || !/^\d{6}$/.test(code)) throw new RequestError('请输入六位验证码。');
  const phoneKey = await phoneHash(env, 'phone:' + phone);
  const proof = await phoneHash(env, 'code:' + challenge + ':' + code);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const hashedToken = await digest(token);
  const now = Math.floor(Date.now() / 1000);
  const previous = accountToken(request);
  const [, , created] = await env.DB.batch([
    env.DB.prepare(`UPDATE phone_codes SET attempts=attempts+1,
      consumed_by=CASE WHEN code_hash=? THEN ? ELSE NULL END
      WHERE phone_key=? AND challenge=? AND expires_at>? AND attempts<5 AND consumed_by IS NULL`)
      .bind(proof, hashedToken, phoneKey, challenge, now),
    env.DB.prepare(`INSERT INTO accounts (phone_key, phone_tail)
      SELECT phone_key,? FROM phone_codes WHERE phone_key=? AND consumed_by=?
      ON CONFLICT(phone_key) DO UPDATE SET phone_tail=excluded.phone_tail`)
      .bind(phone.slice(-4), phoneKey, hashedToken),
    env.DB.prepare(`INSERT INTO account_sessions (token_hash,account_id,expires_at)
      SELECT ?,a.id,? FROM accounts a JOIN phone_codes c ON c.phone_key=a.phone_key
      WHERE c.phone_key=? AND c.consumed_by=?`).bind(hashedToken, now + accountDuration, phoneKey, hashedToken),
    env.DB.prepare('DELETE FROM account_sessions WHERE (token_hash=? AND EXISTS (SELECT 1 FROM account_sessions WHERE token_hash=?)) OR expires_at<=?')
      .bind(previous ? await digest(previous) : null, hashedToken, now),
  ]);
  if (!created.meta.changes) throw new RequestError('验证码错误、已过期或已使用，请重新获取。');
  const account = await env.DB.prepare('SELECT id FROM accounts WHERE phone_key=?').bind(phoneKey).first();
  return json({ ok: true, account: { label: contributorLabel(account.id) } },
    200, { 'Set-Cookie': accountCookie + '=' + token + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + accountDuration });
}

const hasLegacyRecords = `EXISTS (SELECT 1 FROM courts WHERE contributor=?) OR
  EXISTS (SELECT 1 FROM checks WHERE contributor=? AND status='approved')`;

async function claimLegacy(request, env, account, legacy) {
  if (!account) throw new RequestError('请先验证手机号并登录。', 401);
  if (!legacy) throw new RequestError('此浏览器没有可认领的旧记录。', 404);
  const body = await readBoundedForm(request, 1024, '认领请求无效。');
  if (body.get('consent') !== 'yes') throw new RequestError('请确认将当前浏览器的旧记录绑定到此账号。');
  await env.DB.prepare(`INSERT OR IGNORE INTO legacy_account_claims (legacy_contributor,account_id)
    SELECT ?,? WHERE ${hasLegacyRecords}`).bind(legacy, account.id, legacy, legacy).run();
  const claim = await env.DB.prepare('SELECT account_id FROM legacy_account_claims WHERE legacy_contributor=?').bind(legacy).first();
  if (!claim) throw new RequestError('此浏览器没有可认领的旧记录。', 404);
  if (claim.account_id !== account.id) throw new RequestError('此浏览器的旧记录已绑定到其他账号。', 409);
  return json({ ok: true });
}

async function handlePhone(request, env, path, account, legacy) {
  if (path === '/api/phone/logout') {
    const token = accountToken(request);
    if (token) await env.DB.prepare('DELETE FROM account_sessions WHERE token_hash=?').bind(await digest(token)).run();
    return json({ ok: true }, 200, { 'Set-Cookie': accountCookie + '=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
  }
  if (path === '/api/phone/claim') return claimLegacy(request, env, account, legacy);
  if (!phoneLoginEnabled(env)) throw new RequestError('手机号登录暂未开放。', 503);
  const form = await readBoundedForm(request, 4096, '验证码请求无效。');
  return path === '/api/phone/send' ? sendPhoneChallenge(request, env, form) : verifyPhoneChallenge(request, env, form);
}
