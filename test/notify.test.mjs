// Email notification test. Starts its own worker on a fresh database and a fake mail server.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
const RELAY = process.argv[2] === 'relay';
const PORT = 8798, MAILP = 8797, B = 'http://127.0.0.1:' + PORT;
rmSync('/tmp/sl-notify', { recursive: true, force: true });
const mails = [];
const srv = http.createServer((q, r) => { let d = ''; q.on('data', (x) => (d += x)); q.on('end', () => { mails.push({ auth: q.headers.authorization, body: JSON.parse(d) }); r.end('{}'); }); }).listen(MAILP);
const w = spawn('npx', ['wrangler', 'dev', '--port', PORT, '--ip', '127.0.0.1', '--persist-to', '/tmp/sl-notify', '--var', 'INVITE_CODE:testcode', ...(RELAY ? ['--var', 'MAIL_RELAY_URL:http://127.0.0.1:' + MAILP + '/', '--var', 'MAIL_RELAY_KEY:secretphrase'] : ['--var', 'RESEND_API_KEY:rk_test', '--var', 'MAIL_API:http://127.0.0.1:' + MAILP + '/', '--var', 'MAIL_FROM:Speckle Lab <lab@example.com>'])], { stdio: 'ignore' });
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const call = async (path, { method = 'GET', body, cookie } = {}) => { const h = { 'X-SL': '1' }; if (cookie) h.cookie = cookie; if (body !== undefined) h['Content-Type'] = 'application/json'; const r = await fetch(B + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }); const sc = r.headers.get('set-cookie'); return { s: r.status, j: await r.json().catch(() => null), ck: sc ? sc.split(';')[0] : '' }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  for (let i = 0; i < 60; i++) { try { await fetch(B + '/api/me'); break; } catch (e) { await sleep(500); } }
  const reg = (email, name, invite) => call('/api/register', { method: 'POST', body: { email, name, password: 'password123', invite } });
  const O = (await reg('owner@x.com', 'Owner', 'testcode')).ck;
  const inv = await call('/api/invites', { method: 'POST', body: { label: 'e', role: 'editor', max: 3 }, cookie: O });
  const code = inv.j.code;
  const E = (await reg('ed@x.com', 'Editor', code)).ck, V = (await reg('vi@x.com', 'Viewer', code)).ck;
  ok((await call('/api/notify', { cookie: E })).j.configured === true, 'notify endpoint reports configured');
  await call('/api/doc/tests/n1', { method: 'PUT', body: { name: 'Test 99', sessionId: 's1', baseA: 'Nile Clay', baseKg: 1, speckles: [{ name: 'Black', g: 15 }] }, cookie: O });
  await sleep(1500);
  ok(mails.length === 1, 'one email sent for a new test');
  const m = mails[0] || { body: {} };
  ok(RELAY ? m.body.key === 'secretphrase' && !m.auth : m.auth === 'Bearer rk_test' && m.body.from.includes('lab@example.com'), RELAY ? 'relay gets the shared key' : 'uses the key and sender');
  ok(m.body.to && m.body.to.includes('ed@x.com') && m.body.to.includes('vi@x.com') && !m.body.to.includes('owner@x.com'), 'sent to the other members, not the creator');
  ok(/#\/test\/n1/.test(m.body.html) && /Owner created/.test(m.body.html), 'email links to the test and names the creator');
  await call('/api/doc/tests/n1', { method: 'PUT', body: { name: 'Test 99 edited', sessionId: 's1' }, cookie: O });
  await sleep(700);
  ok(mails.length === 1, 'editing an existing test sends nothing');
  ok((await call('/api/notify', { method: 'POST', body: { on: false }, cookie: V })).s === 200, 'viewer turns alerts off');
  ok((await call('/api/notify', { cookie: V })).j.on === false, 'setting is remembered');
  await call('/api/doc/tests/n2', { method: 'PUT', body: { name: 'Test 100', sessionId: 's1' }, cookie: E });
  await sleep(1500);
  ok(mails.length === 2 && mails[1].body.to.includes('owner@x.com') && !mails[1].body.to.includes('vi@x.com') && !mails[1].body.to.includes('ed@x.com'), 'opted out member and creator are skipped');
} finally { w.kill('SIGTERM'); srv.close(); }
console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
