import SEED from './seed.json';

// Collections stored in the docs table. Editors can change the catalogue; admins also settings and team.
const CAT = ['sessions', 'tests', 'samples'];
const ROLES = ['admin', 'editor', 'viewer'];
const ITER = 100000;
const OKTYPE = /^image\/(jpeg|png|webp)$/;
const enc = new TextEncoder();
let ready = null;

const json = (o, status = 200, h = {}) =>
  new Response(JSON.stringify(o), { status, headers: Object.assign({ 'content-type': 'application/json', 'cache-control': 'no-store' }, h) });
const fail = (status, error, code) => json({ error, code: code || '' }, status);

function ensure(env) {
  if (!ready) {
    ready = env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL, by TEXT)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS docs_coll ON docs(coll)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS sessions(th TEXT PRIMARY KEY, uid TEXT NOT NULL, exp INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL, uid TEXT, created INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS asset_chunks(id TEXT NOT NULL, n INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,n))'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS notify_off(uid TEXT PRIMARY KEY)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, uid TEXT NOT NULL, last INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, by TEXT, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, created INTEGER NOT NULL)'),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'editor', created INTEGER NOT NULL, exp INTEGER, max INTEGER NOT NULL DEFAULT 1, used INTEGER NOT NULL DEFAULT 0, by TEXT)"),
    ]).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

/* ---------- crypto ---------- */
const hex = (b) => Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((x) => parseInt(x, 16)));
const rid = (n = 16) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function pbkdf2(pw, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, k, 256));
}
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); };
const unb64 = (s) => { const bin = atob(s); const o = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; };

/* ---------- auth ---------- */
const COOKIE = 'sl_s';
const cookie = (req, n) => {
  const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + n + '=([^;]+)'));
  return m ? m[1] : '';
};
const CTX_SQL = "SELECT u.id,u.email,u.name,(SELECT v FROM meta WHERE k='owner') AS owner,(SELECT data FROM docs WHERE path='team/'||u.id) AS team FROM sessions s JOIN users u ON u.id=s.uid WHERE s.th=? AND s.exp>?";
function build(r) {
  if (!r) return null;
  const team = r.team ? JSON.parse(r.team) : null;
  const isOwner = r.owner === r.id;
  const role = isOwner ? 'admin' : team && ROLES.includes(team.role) ? team.role : '';
  return { u: { id: r.id, email: r.email, name: r.name }, isOwner, role, member: !!role, admin: role === 'admin', edit: role === 'admin' || role === 'editor' };
}
async function startSession(env, uid) {
  const t = rid(32);
  await env.DB.prepare('INSERT INTO sessions(th,uid,exp) VALUES(?,?,?)').bind(await sha(t), uid, Date.now() + 30 * 864e5).run();
  return COOKIE + '=' + t + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + (30 * 864e5) / 1000;
}
async function ctx(env, req) {
  const t = cookie(req, COOKIE);
  if (!t) return null;
  return build(await env.DB.prepare(CTX_SQL).bind(await sha(t), Date.now()).first());
}
const meOut = (c) => ({ id: c.u.id, name: c.u.name, email: c.u.email, isOwner: c.isOwner, role: c.role, canEdit: c.edit, admin: c.admin });

/* ---------- data ---------- */
async function seedIfEmpty(env) {
  const n = await env.DB.prepare('SELECT COUNT(*) c FROM docs').first();
  if (n.c > 0) return;
  const now = Date.now();
  const st = SEED.map((d) => {
    const [coll, id] = d.path.split('/');
    return env.DB.prepare('INSERT OR IGNORE INTO docs(path,coll,id,data,version,updated) VALUES(?,?,?,?,1,?)').bind(d.path, coll, id, JSON.stringify(d.data), now);
  });
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
}
async function sync(env, c, since) {
  const st = await env.DB.prepare('SELECT COALESCE(MAX(updated),0) m, COUNT(*) n FROM docs').first();
  const stamp = st.m + '.' + st.n;
  if (since && since === stamp) return { same: true, stamp };
  const [rows, us] = await env.DB.batch([
    env.DB.prepare("SELECT coll,id,data,updated,by FROM docs WHERE coll IN ('sessions','tests','samples','settings','team')"),
    env.DB.prepare('SELECT id,name FROM users'),
  ]);
  const out = { stamp, me: meOut(c), settings: {}, sessions: [], tests: [], samples: [], team: [], people: {} };
  rows.results.forEach((r) => {
    const d = JSON.parse(r.data);
    if (r.coll === 'settings') { if (r.id === 'main') out.settings = d; return; }
    if (r.coll === 'team' && !c.admin) return;
    out[r.coll].push(Object.assign(d, { id: r.id, _updated: r.updated, _by: r.by }));
  });
  us.results.forEach((x) => (out.people[x.id] = x.name));
  return out;
}
function canWrite(c, coll, id) {
  if (!c || !c.member) return false;
  if (CAT.includes(coll)) return c.edit;
  if (coll === 'settings') return c.admin && id === 'main';
  if (coll === 'team') return c.admin;
  return false;
}

/* ---------- routes ---------- */
const escH = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
// Emails every team member (except the creator) who has not switched notifications off. Needs RESEND_API_KEY.
/* ---------- browser push (no payload, so no encryption: the service worker asks /api/push/pending what happened) ---------- */
const b64u = (u) => b64(u instanceof Uint8Array ? u : new Uint8Array(u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function vapid(env) {
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k='vapid'").first();
  if (row) return JSON.parse(row.v);
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const priv = await crypto.subtle.exportKey('jwk', kp.privateKey), pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const v = { priv, pub: b64u(pub) };
  await env.DB.prepare("INSERT OR IGNORE INTO meta(k,v) VALUES('vapid',?)").bind(JSON.stringify(v)).run();
  return JSON.parse((await env.DB.prepare("SELECT v FROM meta WHERE k='vapid'").first()).v);
}
async function vapidHeader(env, endpoint) {
  const v = await vapid(env), key = await crypto.subtle.importKey('jwk', v.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:noreply@speckle-lab.invalid' })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + claims)));
  return 'vapid t=' + head + '.' + claims + '.' + b64u(sig) + ', k=' + v.pub;
}
async function pushNewTest(env, c, origin, id, t) {
  const se = await env.DB.prepare('SELECT data FROM docs WHERE path=?').bind('sessions/' + t.sessionId).first();
  const sess = se ? JSON.parse(se.data).name : 'Speckle Lab';
  await env.DB.prepare('INSERT INTO events(by,title,body,url,created) VALUES(?,?,?,?,?)').bind(c.u.id, 'New test: ' + (t.name || 'New test'), (c.u.name || 'A team member') + ' created it in ' + sess, '/#/test/' + id, Date.now()).run();
  const subs = (await env.DB.prepare('SELECT endpoint FROM push_subs WHERE uid!=?').bind(c.u.id).all()).results || [];
  await Promise.all(subs.map(async (sb) => {
    try {
      const r = await fetch(sb.endpoint, { method: 'POST', headers: { authorization: await vapidHeader(env, sb.endpoint), ttl: '3600', urgency: 'normal', 'content-length': '0' } });
      if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(sb.endpoint).run();
      else if (!r.ok) console.error('push failed', r.status);
    } catch (e) { console.error('push error', e && e.message); }
  }));
}
const testKey = (n) => { const full = String(n || '').toLowerCase().replace(/\s+/g, ' ').trim(), m = full.match(/^([a-z]{1,3})\s*-?\s*0*(\d+)\b/); return { full, code: m ? m[1] + m[2] : '' }; };
const mailReady = (env) => !!((env.EMAIL && env.MAIL_FROM) || env.RESEND_API_KEY || env.MAIL_RELAY_URL);
async function notifyNewTest(env, c, origin, id, t) {
  if (!mailReady(env)) return;
  const se = await env.DB.prepare("SELECT data FROM docs WHERE path=?").bind('sessions/' + t.sessionId).first();
  const sess = se ? JSON.parse(se.data).name : 'Noise X Plastic Panel Prototyping';
  const rs = await env.DB.prepare("SELECT u.email,u.name FROM users u JOIN docs d ON d.path='team/'||u.id WHERE u.id!=? AND u.id NOT IN (SELECT uid FROM notify_off) UNION SELECT u.email,u.name FROM users u WHERE u.id=(SELECT v FROM meta WHERE k='owner') AND u.id!=? AND u.id NOT IN (SELECT uid FROM notify_off)").bind(c.u.id, c.u.id).all();
  const to = (rs.results || []).map((r) => r.email); if (!to.length) return;
  const link = origin + '/#/test/' + id, who = c.u.name || 'A team member';
  const sp = (t.speckles || []).map((x) => escH(x.name) + ' ' + escH(x.g) + 'g').join(', ');
  const html = `<div style="font-family:Inter,Arial,sans-serif;max-width:480px;color:#111"><p style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#888;margin:0">Speckle Lab · ${escH(sess)}</p><h2 style="margin:6px 0 10px">${escH(t.name || 'New test')}</h2><p style="margin:0 0 12px">${escH(who)} created a new test.</p><p style="margin:0 0 4px"><b>Base:</b> ${escH(t.baseA || '')}${t.baseB ? ' + ' + escH(t.baseB) : ''} ${escH(t.baseKg || '')}kg</p>${sp ? `<p style="margin:0 0 4px"><b>Speckle:</b> ${sp}</p>` : ''}<p style="margin:16px 0"><a href="${escH(link)}" style="background:#e0177a;color:#fff;padding:9px 16px;text-decoration:none;font-weight:600">Open the test</a></p><p style="font-size:12px;color:#888">Turn these emails off in Speckle Lab under Settings.</p></div>`;
  const text = `${who} created a new test, ${t.name || 'New test'}, in ${sess}.\n\nOpen it: ${link}\n\nTurn these emails off in Speckle Lab under Settings.`;
  const subject = `New test: ${t.name || 'New test'} (${sess})`;
  // Cloudflare Email Service (send_email binding + MAIL_FROM on an onboarded domain): one email per person.
  if (env.EMAIL && env.MAIL_FROM && !env.RESEND_API_KEY && !env.MAIL_RELAY_URL) {
    const mm = String(env.MAIL_FROM).match(/^\s*(.*?)\s*<([^>]+)>\s*$/), from = mm ? { email: mm[2], name: mm[1].replace(/^"|"$/g, '') || 'Speckle Lab' } : { email: String(env.MAIL_FROM).trim(), name: 'Speckle Lab' };
    for (const addr of to) { try { await env.EMAIL.send({ from, to: addr, subject, html, text }); } catch (e) { console.error('email failed', addr, e && e.code, e && e.message); } }
    return;
  }
  // Option A: a Google Apps Script web app that sends from your own Google account (no signup). Option B: Resend.
  const r = env.MAIL_RELAY_URL
    ? await fetch(env.MAIL_RELAY_URL, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ key: env.MAIL_RELAY_KEY || '', to, subject, html, text }) })
    : await fetch(env.MAIL_API || 'https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM || 'Speckle Lab <onboarding@resend.dev>', to, subject, html, text }) });
  if (!r.ok) console.error('email failed', r.status, (await r.text()).slice(0, 300));
}
async function api(env, req, url, xc) {
  await ensure(env);
  const p = url.pathname.replace(/^\/api/, '');
  const m = req.method;
  if (m !== 'GET' && req.headers.get('x-sl') !== '1') return fail(403, 'Bad request');
  const body = async () => { try { return await req.json(); } catch (e) { return {}; } };

  if (p === '/me' && m === 'GET') {
    const c = await ctx(env, req);
    if (c) return json(meOut(c));
    const n = await env.DB.prepare('SELECT COUNT(*) c FROM users').first();
    return json({ needsSetup: n.c === 0, inviteReady: n.c === 0 ? !!env.INVITE_CODE : true }, 401);
  }
  if (p === '/register' && m === 'POST') {
    const b = await body();
    const email = String(b.email || '').trim().toLowerCase();
    const name = String(b.name || '').trim().slice(0, 60);
    const pw = String(b.password || '');
    const given = String(b.invite || '').trim();
    const total = (await env.DB.prepare('SELECT COUNT(*) c FROM users').first()).c;
    if (total === 0) {
      if (!env.INVITE_CODE) return fail(403, 'Sign up is closed until an invite code is set in Cloudflare.', 'closed');
      if (!same(given, String(env.INVITE_CODE))) return fail(403, 'That invite code is not right.', 'invite');
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, 'Enter a valid email address.');
    if (!name) return fail(400, 'Enter your name.');
    if (pw.length < 8) return fail(400, 'Use a password with at least 8 characters.');
    if (await env.DB.prepare('SELECT 1 FROM users WHERE email=?').bind(email).first()) return fail(409, 'That email already has an account. Sign in instead.');
    let role = 'admin';
    if (total > 0) {
      const code = given.toUpperCase().replace(/\s+/g, '');
      const inv = await env.DB.prepare('SELECT role FROM invites WHERE code=? AND used<max AND (exp IS NULL OR exp>?)').bind(code, Date.now()).first();
      if (!inv) return fail(403, 'That invite code is not right, has expired or has been used up.', 'invite');
      const used = await env.DB.prepare('UPDATE invites SET used=used+1 WHERE code=? AND used<max').bind(code).run();
      if (!used.meta.changes) return fail(403, 'That invite code has been used up.', 'invite');
      role = ROLES.includes(inv.role) ? inv.role : 'viewer';
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const id = rid(8);
    await env.DB.prepare('INSERT INTO users(id,email,name,salt,hash,created) VALUES(?,?,?,?,?,?)').bind(id, email, name, hex(salt), await pbkdf2(pw, salt), Date.now()).run();
    const first = await env.DB.prepare("INSERT OR IGNORE INTO meta(k,v) VALUES('owner',?)").bind(id).run();
    if (first.meta.changes) await seedIfEmpty(env);
    else await env.DB.prepare('INSERT INTO docs(path,coll,id,data,version,updated) VALUES(?,?,?,?,1,?)').bind('team/' + id, 'team', id, JSON.stringify({ role, joined: Date.now() }), Date.now()).run();
    return json({ ok: true }, 200, { 'set-cookie': await startSession(env, id) });
  }
  if (p === '/login' && m === 'POST') {
    const b = await body();
    const email = String(b.email || '').trim().toLowerCase();
    const u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
    const h = u ? await pbkdf2(String(b.password || ''), unhex(u.salt)) : '';
    if (!u || !same(h, u.hash)) return fail(401, 'Email or password is not right.');
    return json({ ok: true }, 200, { 'set-cookie': await startSession(env, u.id) });
  }
  if (p === '/logout' && m === 'POST') {
    const t = cookie(req, COOKIE);
    if (t) await env.DB.prepare('DELETE FROM sessions WHERE th=?').bind(await sha(t)).run();
    return json({ ok: true }, 200, { 'set-cookie': COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
  }

  const c = await ctx(env, req);
  if (!c) return fail(401, 'Sign in to continue.', 'auth');
  if (!c.member) return fail(403, 'Your access has been removed. Ask an admin for a new invite.', 'noaccess');

  if (p === '/push/key' && m === 'GET') return json({ key: (await vapid(env)).pub });
  if (p === '/push/sub') {
    const b = await body();
    if (typeof b.endpoint !== 'string' || !(/^https:\/\//.test(b.endpoint) || (env.PUSH_TEST && /^http:\/\/127\.0\.0\.1[:/]/.test(b.endpoint))) || b.endpoint.length > 1000) return fail(400, 'Bad subscription.');
    if (m === 'POST') {
      const last = (await env.DB.prepare('SELECT COALESCE(MAX(id),0) m FROM events').first()).m;
      await env.DB.prepare('INSERT INTO push_subs(endpoint,uid,last,created) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET uid=excluded.uid').bind(b.endpoint, c.u.id, last, Date.now()).run();
      return json({ ok: true });
    }
    if (m === 'DELETE') { await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=? AND uid=?').bind(b.endpoint, c.u.id).run(); return json({ ok: true }); }
  }
  if (p === '/push/pending' && m === 'POST') {
    const b = await body();
    const sb = await env.DB.prepare('SELECT last FROM push_subs WHERE endpoint=? AND uid=?').bind(String(b.endpoint || ''), c.u.id).first();
    if (!sb) return json({ events: [] });
    const ev = ((await env.DB.prepare('SELECT id,title,body,url FROM events WHERE id>? AND by!=? ORDER BY id LIMIT 5').bind(sb.last, c.u.id).all()).results) || [];
    const top = (await env.DB.prepare('SELECT COALESCE(MAX(id),0) m FROM events').first()).m;
    await env.DB.prepare('UPDATE push_subs SET last=? WHERE endpoint=?').bind(top, String(b.endpoint)).run();
    await env.DB.prepare('DELETE FROM events WHERE created<?').bind(Date.now() - 7 * 864e5).run();
    return json({ events: ev });
  }
  if (p === '/notify') {
    if (m === 'GET') return json({ on: !(await env.DB.prepare('SELECT 1 FROM notify_off WHERE uid=?').bind(c.u.id).first()), configured: mailReady(env) });
    if (m === 'POST') {
      const b = await body();
      await (b.on ? env.DB.prepare('DELETE FROM notify_off WHERE uid=?') : env.DB.prepare('INSERT OR IGNORE INTO notify_off(uid) VALUES(?)')).bind(c.u.id).run();
      return json({ ok: true });
    }
  }
  if (p === '/sync' && m === 'GET') return json(await sync(env, c, url.searchParams.get('v')));

  if (p === '/password' && m === 'POST') {
    const b = await body();
    const u = await env.DB.prepare('SELECT salt,hash FROM users WHERE id=?').bind(c.u.id).first();
    if (!same(await pbkdf2(String(b.current || ''), unhex(u.salt)), u.hash)) return fail(401, 'Your current password is not right.');
    if (String(b.next || '').length < 8) return fail(400, 'Use a password with at least 8 characters.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await env.DB.prepare('UPDATE users SET salt=?,hash=? WHERE id=?').bind(hex(salt), await pbkdf2(String(b.next), salt), c.u.id).run();
    return json({ ok: true });
  }

  if (p === '/members' && m === 'GET') {
    if (!c.admin) return fail(403, 'Admins only.');
    const r = await env.DB.prepare("SELECT u.id,u.name,u.email,u.created,(SELECT data FROM docs WHERE path='team/'||u.id) team,(SELECT v FROM meta WHERE k='owner') owner FROM users u ORDER BY u.created").all();
    return json(r.results.map((x) => ({ id: x.id, name: x.name, email: x.email, created: x.created, owner: x.owner === x.id, role: x.owner === x.id ? 'admin' : x.team ? JSON.parse(x.team).role || '' : '' })));
  }
  let mm = p.match(/^\/members\/(\w+)$/);
  if (mm && (m === 'PUT' || m === 'DELETE')) {
    if (!c.admin) return fail(403, 'Admins only.');
    const owner = (await env.DB.prepare("SELECT v FROM meta WHERE k='owner'").first()).v;
    if (mm[1] === owner) return fail(400, 'The owner always stays an admin.');
    if (m === 'DELETE') {
      await env.DB.batch([env.DB.prepare('DELETE FROM docs WHERE path=?').bind('team/' + mm[1]), env.DB.prepare('DELETE FROM sessions WHERE uid=?').bind(mm[1])]);
      return json({ ok: true });
    }
    const role = String((await body()).role || '');
    if (!ROLES.includes(role)) return fail(400, 'Unknown role.');
    await env.DB.prepare('INSERT INTO docs(path,coll,id,data,version,updated,by) VALUES(?,?,?,?,1,?,?) ON CONFLICT(path) DO UPDATE SET data=excluded.data,version=version+1,updated=excluded.updated,by=excluded.by')
      .bind('team/' + mm[1], 'team', mm[1], JSON.stringify({ role }), Date.now(), c.u.id).run();
    return json({ ok: true });
  }

  if (p === '/invites') {
    if (!c.admin) return fail(403, 'Admins only.');
    if (m === 'GET') {
      const r = await env.DB.prepare('SELECT code,label,role,created,exp,max,used FROM invites ORDER BY created DESC LIMIT 100').all();
      return json(r.results);
    }
    if (m === 'POST') {
      const b = await body();
      const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      const pick = () => Array.from(crypto.getRandomValues(new Uint8Array(4))).map((x) => A[x % A.length]).join('');
      const code = 'SPK-' + pick() + '-' + pick();
      const days = Math.max(0, Math.min(365, Math.floor(Number(b.days) || 0)));
      const max = Math.max(1, Math.min(100, Math.floor(Number(b.max) || 1)));
      const role = ROLES.includes(b.role) ? b.role : 'editor';
      await env.DB.prepare('INSERT INTO invites(code,label,role,created,exp,max,used,by) VALUES(?,?,?,?,?,?,0,?)')
        .bind(code, String(b.label || '').trim().slice(0, 40), role, Date.now(), days ? Date.now() + days * 864e5 : null, max, c.u.id).run();
      return json({ code });
    }
  }
  mm = p.match(/^\/invites\/([\w-]+)$/);
  if (mm && m === 'DELETE') {
    if (!c.admin) return fail(403, 'Admins only.');
    await env.DB.prepare('DELETE FROM invites WHERE code=?').bind(mm[1].toUpperCase()).run();
    return json({ ok: true });
  }

  if (p === '/asset' && m === 'POST') {
    if (!c.edit) return fail(403, 'You cannot add photos.');
    const type = (req.headers.get('content-type') || '').split(';')[0];
    if (!OKTYPE.test(type)) return fail(400, 'Use a JPEG, PNG or WebP photo.');
    const a = new Uint8Array(await req.arrayBuffer());
    if (a.length > 25e6) return fail(413, 'That photo is over 25 MB.');
    const id = rid(12);
    if (a.length <= 1000000) {
      await env.DB.prepare('INSERT INTO assets(id,type,data,uid,created) VALUES(?,?,?,?,?)').bind(id, type, b64(a), c.u.id, Date.now()).run();
    } else {
      const STEP = 750000, n = Math.ceil(a.length / STEP);
      await env.DB.prepare('INSERT INTO assets(id,type,data,uid,created) VALUES(?,?,?,?,?)').bind(id, type, 'chunked:' + n + ':' + a.length, c.u.id, Date.now()).run();
      for (let i = 0; i < n; i += 4) {
        const st = [];
        for (let k = i; k < Math.min(n, i + 4); k++) st.push(env.DB.prepare('INSERT INTO asset_chunks(id,n,data) VALUES(?,?,?)').bind(id, k, b64(a.subarray(k * STEP, (k + 1) * STEP))));
        await env.DB.batch(st);
      }
    }
    return json({ id });
  }
  mm = p.match(/^\/asset\/([\w-]+)$/);
  if (mm && m === 'DELETE') {
    if (!c.edit) return fail(403, 'You cannot remove photos.');
    if (mm[1].startsWith('seed-')) return json({ ok: true });
    await env.DB.batch([env.DB.prepare('DELETE FROM assets WHERE id=?').bind(mm[1]), env.DB.prepare('DELETE FROM asset_chunks WHERE id=?').bind(mm[1])]);
    return json({ ok: true });
  }

  mm = p.match(/^\/doc\/(\w+)\/([\w~-]+)$/);
  if (mm) {
    const [, coll, id] = mm;
    const path = coll + '/' + id;
    if (m === 'PUT' || m === 'DELETE') {
      if (!canWrite(c, coll, id)) return fail(403, 'You do not have access to change this.', 'denied');
      if (m === 'DELETE') {
        await env.DB.prepare('DELETE FROM docs WHERE path=?').bind(path).run();
        return json({ ok: true });
      }
      const d = await body();
      delete d.id; delete d._updated; delete d._by;
      const txt = JSON.stringify(d);
      if (txt.length > 400000) return fail(413, 'Too large.');
      const prev = coll === 'tests' ? await env.DB.prepare('SELECT data FROM docs WHERE path=?').bind(path).first() : null;
      const isNew = coll === 'tests' && !prev;
      // Test names are allocated once: no two tests may share a name or a code like T11 (checked for new tests and renames).
      if (coll === 'tests' && typeof d.name === 'string' && (isNew || JSON.parse(prev.data).name !== d.name)) {
        const mine = testKey(d.name);
        const all = (await env.DB.prepare("SELECT id,data FROM docs WHERE coll='tests'").all()).results || [];
        for (const r of all) { if (r.id === id) continue; const nm = JSON.parse(r.data).name, k = testKey(nm); if (k.full === mine.full) return fail(409, `The name "${d.name}" clashes with "${nm}". Each test needs its own name.`, 'name_taken'); }
      }
      await env.DB.prepare('INSERT INTO docs(path,coll,id,data,version,updated,by) VALUES(?,?,?,?,1,?,?) ON CONFLICT(path) DO UPDATE SET data=excluded.data,version=version+1,updated=excluded.updated,by=excluded.by')
        .bind(path, coll, id, txt, Date.now(), c.u.id).run();
      if (isNew && xc) { xc.waitUntil(notifyNewTest(env, c, url.origin, id, d).catch((e) => console.error('notify', e && e.message))); xc.waitUntil(pushNewTest(env, c, url.origin, id, d).catch((e) => console.error('push', e && e.message))); }
      return json({ ok: true });
    }
  }
  return fail(404, 'Not found');
}

async function blob(env, req, url) {
  await ensure(env);
  const c = await ctx(env, req);
  if (!c || !c.member) return fail(401, 'Sign in to continue.');
  const id = decodeURIComponent(url.pathname.slice(7));
  if (/^seed-[\w.-]+$/.test(id)) {
    const r = await env.ASSETS.fetch(new Request(new URL('/seed/' + id.slice(5), req.url)));
    return new Response(r.body, { status: r.status, headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
  }
  const a = await env.DB.prepare('SELECT type,data FROM assets WHERE id=?').bind(id).first();
  if (!a) return fail(404, 'Not found');
  const hd = { 'content-type': a.type, 'cache-control': 'private, max-age=604800, immutable', 'x-content-type-options': 'nosniff' };
  const cm = /^chunked:(\d+):(\d+)$/.exec(a.data);
  if (!cm) return new Response(unb64(a.data), { headers: hd });
  const n = +cm[1];
  hd['content-length'] = cm[2];
  let k = 0;
  return new Response(new ReadableStream({
    async pull(ctrl) {
      if (k >= n) return ctrl.close();
      const r = await env.DB.prepare('SELECT data FROM asset_chunks WHERE id=? AND n=?').bind(id, k++).first();
      if (!r) return ctrl.error(new Error('missing chunk'));
      ctrl.enqueue(unb64(r.data));
    },
  }), { headers: hd });
}

export default {
  async fetch(req, env, xc) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(env, req, url, xc);
      if (url.pathname.startsWith('/_blob/')) return await blob(env, req, url);
      if (url.pathname.startsWith('/seed/')) return fail(404, 'Not found'); // seed photos only through /_blob after sign in
      return env.ASSETS.fetch(req);
    } catch (e) {
      console.error('server error', (e && e.stack) || e);
      return json({ error: /full|SQLITE_FULL|storage/i.test(String((e && e.message) || e)) ? 'The database is full. Delete unused photos or ask the admin to free up space.' : 'Something went wrong on the server.', code: 'server', detail: String((e && e.message) || e).slice(0, 200) }, 500);
    }
  },
};
