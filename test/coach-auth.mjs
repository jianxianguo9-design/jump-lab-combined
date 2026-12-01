import assert from 'node:assert/strict';
import { coachAuth } from '../app/coach-auth.mjs';

Object.assign(process.env, {
  JUMP_LAB_PUBLIC_ORIGIN: 'https://jump-lab.example',
  GOOGLE_COACH_CLIENT_ID: 'mock-client',
  GOOGLE_COACH_CLIENT_SECRET: 'mock-secret',
  GOOGLE_COACH_EMAIL: 'coach@example.test',
  GOOGLE_COACH_SUB: 'authorized-subject',
});
const auth = coachAuth('test-only-session-signing-key');
function response() {
  return { writeHead(status, headers) { Object.assign(this, { status, headers }); return this; }, end() {} };
}
const started = response();
auth.start(started);
const redirect = new URL(started.headers.Location);
const flow = started.headers['Set-Cookie'][0].split(';')[0];
const callback = new URLSearchParams({ code: 'one-time-test-code', state: redirect.searchParams.get('state') });
let profile = { email: 'coach@example.test', email_verified: true, sub: 'a-different-subject' };
globalThis.fetch = async (url, options) => {
  if (url === 'https://oauth2.googleapis.com/token') {
    assert.equal(options.body.get('redirect_uri'), 'https://jump-lab.example/coach/google/callback');
    assert.ok(options.body.get('code_verifier'));
    return Response.json({ access_token: 'mock-access-token' });
  }
  assert.equal(url, 'https://openidconnect.googleapis.com/v1/userinfo');
  assert.equal(options.headers.Authorization, 'Bearer mock-access-token');
  return Response.json(profile);
};
const denied = response();
await auth.callback({ headers:{cookie:flow} },denied,callback);
assert.equal(denied.headers.Location, '/coach?login=denied');
profile = {...profile, sub:'authorized-subject'};
const approved = response();
await auth.callback({ headers:{cookie:flow} },approved,callback);
assert.equal(approved.headers.Location, '/coach');
const session = approved.headers['Set-Cookie'][1].split(';')[0];
assert.equal(auth.authorized({ headers:{cookie:session} }),true);
assert.equal(auth.authorized({ headers:{cookie:session + 'changed'} }),false);
console.log('Google callback mock verified identity pinning, session issuance and tamper rejection.');
