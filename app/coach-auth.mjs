import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const sessionCookie = '__Host-jl-coach';
const flowCookie = '__Host-jl-google';
const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(32).toString('base64url');
const cookie = (name, value, age) => `${name}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`;

export function coachAuth(secret) {
  const {
    JUMP_LAB_PUBLIC_ORIGIN: origin, GOOGLE_COACH_CLIENT_ID: clientId,
    GOOGLE_COACH_CLIENT_SECRET: clientSecret, GOOGLE_COACH_EMAIL: email, GOOGLE_COACH_SUB: subject,
  } = process.env;
  const ready = Boolean(origin && clientId && clientSecret && email && (subject || email.toLowerCase().endsWith('@gmail.com')));
  const redirectUri = origin + '/coach/google/callback';
  function signed(purpose, value) {
    const data = Buffer.from(JSON.stringify(value)).toString('base64url');
    const signature = createHmac('sha256', secret).update(purpose + ':' + data).digest('hex');
    return data + '.' + signature;
  }
  function read(req, name) {
    const token = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(name + '='))?.slice(name.length + 1);
    if (!token || !/^[\w-]{1,1000}\.[0-9a-f]{64}$/.test(token)) return null;
    const [data, signature] = token.split('.');
    const wanted = createHmac('sha256', secret).update(name + ':' + data).digest();
    if (!timingSafeEqual(Buffer.from(signature, 'hex'), wanted)) return null;
    try {
      const value = JSON.parse(Buffer.from(data, 'base64url'));
      return value.expires > now() ? value : null;
    } catch { return null; }
  }
  function redirect(res, location, cookies = []) {
    res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Set-Cookie': cookies }).end();
  }
  function start(res) {
    if (!ready) return redirect(res, '/coach?login=unavailable');
    const state = random();
    const verifier = random();
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
      scope: 'openid email', state, code_challenge: challenge, code_challenge_method: 'S256',
      login_hint: email, prompt: 'select_account' });
    redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + params,
      [cookie(flowCookie, signed(flowCookie, { state, verifier, expires: now() + 600 }), 600)]);
  }
  async function callback(req, res, params) {
    const flow = read(req, flowCookie);
    const deny = () => redirect(res, '/coach?login=denied', [cookie(flowCookie, '', 0)]);
    if (!ready || !flow || params.get('state') !== flow.state || !params.get('code')) return deny();
    try {
      const token = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({ code: params.get('code'), client_id: clientId, client_secret: clientSecret,
          redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: flow.verifier }),
      });
      if (!token.ok) return deny();
      const { access_token: access } = await token.json();
      if (typeof access !== 'string' || !access) return deny();
      const user = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: 'Bearer ' + access }, redirect: 'error', signal: AbortSignal.timeout(8000),
      });
      if (!user.ok) return deny();
      const profile = await user.json();
      if (profile.email_verified !== true || profile.email?.toLowerCase() !== email.toLowerCase() ||
          typeof profile.sub !== 'string' || !profile.sub || (subject && profile.sub !== subject)) return deny();
      const age = 8 * 60 * 60;
      return redirect(res, '/coach', [
        cookie(flowCookie, '', 0),
        cookie(sessionCookie, signed(sessionCookie, { sub: profile.sub, email: email.toLowerCase(), expires: now() + age }), age),
      ]);
    } catch { return redirect(res, '/coach?login=failed', [cookie(flowCookie, '', 0)]); }
  }
  return {
    ready, start, callback,
    authorized(req) {
      if (!ready) return false;
      const value = read(req, sessionCookie);
      return Boolean(value?.sub && value.email === email.toLowerCase() && (!subject || value.sub === subject));
    },
    logout(res) { redirect(res, '/coach', [cookie(sessionCookie, '', 0)]); },
  };
}
