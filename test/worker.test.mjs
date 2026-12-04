// API tests. Run against `npx wrangler dev` with INVITE_CODE=testcode in .dev.vars on a fresh local database.
const B = process.env.BASE || 'http://localhost:8799';
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
async function call(path, { method = 'GET', body, cookie, raw, type, nohdr } = {}) {
  const h = nohdr ? {} : { 'X-SL': '1' };
  if (cookie) h.cookie = cookie;
  if (body !== undefined && !raw) h['Content-Type'] = 'application/json';
  if (type) h['Content-Type'] = type;
  const r = await fetch(B + path, { method, headers: h, body: raw ? body : body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const sc = r.headers.get('set-cookie'), ct = r.headers.get('content-type') || '';
  return { s: r.status, j: ct.includes('json') ? await r.json() : null, ck: sc ? sc.split(';')[0] : '', r };
}
const reg = (email, name, invite) => call('/api/register', { method: 'POST', body: { email, name, password: 'password123', invite } });

let r = await call('/api/me');
ok(r.s === 401 && r.j.needsSetup, 'fresh site asks for setup');
ok((await call('/seed/t7-ext.jpg')).s === 404, 'seed photos are not public');
ok((await call('/_blob/seed-t7-ext.jpg')).s === 401, 'blob needs sign in');
ok((await reg('a@x.com', 'Owner', 'nope')).s === 403, 'wrong setup code rejected');
r = await reg('a@x.com', 'Owner', 'testcode');
ok(r.s === 200 && r.ck.startsWith('sl_s='), 'owner registers');
const O = r.ck;
r = await call('/api/sync', { cookie: O });
ok(r.j.me.admin && r.j.tests.length === 24 && r.j.sessions.length === 4 && r.j.samples.length >= 20, 'seed loaded: ' + r.j.tests.length + ' tests, ' + r.j.samples.length + ' samples');
ok(r.j.samples.find((s) => s.id === 't11-3d-mixed').measure.total > 12, 'seed measurement present');
const stamp = r.j.stamp;
ok((await call('/api/sync?v=' + stamp, { cookie: O })).j.same === true, 'sync short-circuits when unchanged');
r = await call('/_blob/seed-t7-ext.jpg', { cookie: O });
ok(r.s === 200 && r.r.headers.get('content-type') === 'image/jpeg', 'seed photo served after sign in');
ok((await call('/api/doc/tests/zz', { method: 'PUT', body: { name: 'x' }, cookie: O, nohdr: true })).s === 403, 'writes need the X-SL header');

// invites and roles
r = await call('/api/invites', { method: 'POST', body: { role: 'viewer', max: 1 }, cookie: O });
const vcode = r.j.code; ok(/^SPK-/.test(vcode), 'viewer invite created');
r = await call('/api/invites', { method: 'POST', body: { role: 'editor', max: 2 }, cookie: O });
const ecode = r.j.code;
ok((await reg('b@x.com', 'Bob', 'SPK-XXXX-XXXX')).s === 403, 'bad invite rejected');
r = await reg('v@x.com', 'Vera', vcode.toLowerCase()); const V = r.ck;
ok(r.s === 200, 'viewer joins with lower-case code');
ok((await reg('v2@x.com', 'Vic', vcode)).s === 403, 'single-use code used up');
r = await reg('e@x.com', 'Ed', ecode); const E = r.ck;
ok((await call('/api/me', { cookie: V })).j.role === 'viewer', 'viewer role applied');
ok((await call('/api/doc/tests/t1', { method: 'PUT', body: { name: 'hack' }, cookie: V })).s === 403, 'viewer cannot edit');
ok((await call('/api/doc/tests/tnew', { method: 'PUT', body: { name: 'Test X', sessionId: 's3', baseA: 'Nile Clay', speckles: [] }, cookie: E })).s === 200, 'editor can add a test');
ok((await call('/api/doc/settings/main', { method: 'PUT', body: {}, cookie: E })).s === 403, 'editor cannot change settings');
ok((await call('/api/members', { cookie: E })).s === 403, 'editor cannot see members');
ok((await call('/api/sync', { cookie: E })).j.team.length === 0, 'team docs hidden from non-admins');

// photos
const jpg = new Uint8Array(1500000); jpg[0] = 0xff; jpg[1] = 0xd8;
r = await call('/api/asset', { method: 'POST', raw: true, body: jpg, type: 'image/jpeg', cookie: E });
ok(r.s === 200 && r.j.id, 'large photo stored in chunks');
r = await call('/_blob/' + r.j.id, { cookie: V });
ok(r.s === 200 && (await r.r.arrayBuffer()).byteLength === 1500000, 'viewer can load the chunked photo intact');
ok((await call('/api/asset', { method: 'POST', raw: true, body: jpg, type: 'image/jpeg', cookie: V })).s === 403, 'viewer cannot upload');
ok((await call('/api/asset', { method: 'POST', raw: true, body: 'x', type: 'text/html', cookie: E })).s === 400, 'non-image rejected');

// members
const mem = (await call('/api/members', { cookie: O })).j;
const ed = mem.find((m) => m.email === 'e@x.com');
ok((await call('/api/members/' + ed.id, { method: 'PUT', body: { role: 'viewer' }, cookie: O })).s === 200, 'admin changes a role');
ok((await call('/api/doc/tests/tnew', { method: 'PUT', body: { name: 'y' }, cookie: E })).s === 403, 'demoted editor can no longer edit');
ok((await call('/api/members/' + ed.id, { method: 'DELETE', cookie: O })).s === 200, 'admin removes access');
ok((await call('/api/sync', { cookie: E })).s === 401, 'removed member is signed out');
const own = mem.find((m) => m.owner);
ok((await call('/api/members/' + own.id, { method: 'PUT', body: { role: 'viewer' }, cookie: O })).s === 400, 'owner cannot be demoted');

// password + logout
ok((await call('/api/password', { method: 'POST', body: { current: 'wrong', next: 'newpassword1' }, cookie: V })).s === 401, 'password change checks current');
ok((await call('/api/password', { method: 'POST', body: { current: 'password123', next: 'newpassword1' }, cookie: V })).s === 200, 'password changed');
ok((await call('/api/login', { method: 'POST', body: { email: 'v@x.com', password: 'newpassword1' } })).s === 200, 'new password works');
await call('/api/logout', { method: 'POST', body: {}, cookie: O });
ok((await call('/api/sync', { cookie: O })).s === 401, 'logout ends the session');
console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
