// Núcleo do backend: banco, login, permissões, regras de agenda e acesso aos dados.
import { neon } from '@neondatabase/serverless';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

export class HttpError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}
const bad = (m) => new HttpError(400, 'invalid', m);

/* ---------------------------------------------------------------- banco */
let _sql = null;
export function setSql(s) { _sql = s; }               // usado nos testes
function getSql() {
  if (!_sql) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL_UNPOOLED;
    if (!url) throw new HttpError(500, 'db_not_configured', 'A variável DATABASE_URL não está configurada na Vercel.');
    _sql = neon(url);
  }
  return _sql;
}
export const q = (s, ...v) => getSql()(s, ...v);
q.query = (t, p) => getSql().query(t, p);

/* ----------------------------------------------------------- segurança */
function secret() {
  return process.env.SESSION_SECRET ||
    crypto.createHash('sha256').update('agenda-session:' + (process.env.DATABASE_URL || process.env.POSTGRES_URL || 'dev')).digest('hex');
}
export function signSession(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return body + '.' + sig;
}
export function readSession(token) {
  if (!token) return null;
  const [body, sig] = String(token).split('.');
  if (!body || !sig) return null;
  const exp = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(exp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp && p.exp > Date.now() ? p : null;
  } catch { return null; }
}
export function parseCookies(req) {
  const o = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) { try { o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { /* ignora */ } }
  });
  return o;
}
export function setSessionCookie(req, res, token, maxAge) {
  const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') || !!process.env.VERCEL;
  res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = (await scrypt(pw, salt, 64)).toString('hex');
  return `scrypt$${salt}$${h}`;
}
export async function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const h = await scrypt(pw, salt, 64);
  const e = Buffer.from(hash, 'hex');
  return e.length === h.length && crypto.timingSafeEqual(e, h);
}
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
export const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 64);
export function csrfCheck(req) {
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* ignora */ }
    if (host !== req.headers.host) throw new HttpError(403, 'forbidden', 'Origem não permitida.');
  }
}
export async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) { try { return JSON.parse(req.body.toString('utf8') || '{}'); } catch { throw bad('JSON inválido'); } }
    if (typeof req.body === 'string') { try { return JSON.parse(req.body || '{}'); } catch { throw bad('JSON inválido'); } }
    return req.body;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw bad('JSON inválido'); }
}
let migrated = null;
export function ensureMigrations() {
  if (!migrated) {
    migrated = (async () => {
      await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text`);
      await q.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ddi text NOT NULL DEFAULT '55'`);
      await q.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS user_id text`);
      await q.query(`ALTER TABLE services ADD COLUMN IF NOT EXISTS card_url text NOT NULL DEFAULT ''`);
      await q.query(`DO $$ DECLARE c record; BEGIN
        FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%role%' AND pg_get_constraintdef(oid) NOT LIKE '%client%' LOOP
          EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', c.conname);
          ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','professional','client'));
        END LOOP; END $$`);
    })().catch((e) => { migrated = null; throw e; });
  }
  return migrated;
}

export async function currentUser(req) {
  const s = readSession(parseCookies(req).sid);
  if (!s) return null;
  await ensureMigrations();
  const rows = await q`SELECT id, name, email, role, theme, active, phone, ddi FROM users WHERE id = ${s.uid}`;
  const u = rows[0];
  return u && u.active ? u : null;
}
export const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, theme: u.theme, active: u.active, phone: u.phone || '', ddi: u.ddi || '55' });
export const requireUser = (u) => { if (!u) throw new HttpError(401, 'auth', 'Faça login para continuar.'); return u; };
export const requireStaff = (u) => { requireUser(u); if (u.role === 'client') throw new HttpError(403, 'forbidden', 'Sem permissão.'); return u; };
export const requireAdmin = (u) => { requireStaff(u); if (u.role !== 'admin') throw new HttpError(403, 'forbidden', 'Apenas o administrador pode fazer isso.'); return u; };
export const newId = () => crypto.randomBytes(8).toString('hex');

/* ------------------------------------------------------------ coleções */
// [chaveNoSite, colunaNoBanco, tipo]
const COLL = {
  services: { table: 'services', upd: true, order: 'sort_order, created_at', cols: [
    ['id','id','id'],['name','name','text'],['category','category','text'],['price','price','num'],['deposit','deposit','num'],
    ['duration','duration','dur'],['short','short','text'],['desc','description','text'],['includes','includes','json:[]'],
    ['photos','photos','json:[]'],['active','active','bool'],['sort','sort_order','int'],['cardUrl','card_url','url']] },
  clients: { table: 'clients', upd: true, order: 'name', cols: [
    ['id','id','id'],['name','name','text'],['ddi','ddi','text'],['phone','phone','text'],['email','email','text'],
    ['birthday','birthday','daten'],['notes','notes','text'],['photo','photo','jsonn'],['files','files','json:[]']] },
  appts: { table: 'appointments', upd: true, order: 'date, start_min', cols: [
    ['id','id','id'],['clientId','client_id','fk:clients'],['serviceId','service_id','fk:services'],['serviceName','service_name','text'],
    ['name','name','text'],['ddi','ddi','text'],['phone','phone','text'],['email','email','text'],['note','note','text'],
    ['internal','internal_note','text'],['date','date','date'],['start','start_min','min'],['duration','duration','dur'],
    ['price','price','num'],['deposit','deposit','num'],['depositPaid','deposit_paid','bool'],
    ['status','status','enum:pendente,confirmado,concluido,cancelado,faltou'],['source','source','text'],['files','files','json:[]']] },
  blocks: { table: 'blocks', cols: [
    ['id','id','id'],['date','date','date'],['dateEnd','date_end','daten'],['allDay','all_day','bool'],
    ['start','start_min','min2'],['end','end_min','min2'],['reason','reason','text']] },
  gallery: { table: 'gallery', order: 'sort_order, created_at', cols: [
    ['id','id','id'],['file','file','json'],['caption','caption','text'],['sort','sort_order','int']] },
  finance: { table: 'finance_entries', order: 'date', cols: [
    ['id','id','id'],['type','type','enum:in,out'],['desc','description','text'],['amount','amount','num'],
    ['date','date','date'],['category','category','text'],['files','files','json:[]']] },
};
const SYNC_ORDER = ['services', 'clients', 'blocks', 'gallery', 'finance', 'appts'];
const SETTINGS_KEYS = { professional: ['profile', 'schedule', 'msgs'], admin: ['profile', 'schedule', 'msgs', 'site', 'site_draft'] };

const clampInt = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
function norm(spec, v, key) {
  const [kind, arg] = spec.split(':');
  switch (kind) {
    case 'id': if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{4,40}$/.test(v)) throw bad('ID inválido em ' + key); return v;
    case 'text': return String(v ?? '').slice(0, 6000);
    case 'num': { const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1e7 ? Math.round(n * 100) / 100 : 0; }
    case 'int': return clampInt(v, -1e6, 1e6);
    case 'dur': return clampInt(v, 5, 1440);
    case 'min': return clampInt(v, 0, 1439);
    case 'min2': return clampInt(v, 0, 1440);
    case 'url': { const u = String(v ?? '').trim().slice(0, 600); return /^https:\/\/[^\s<>"']+$/i.test(u) ? u : ''; }
    case 'bool': return !!v;
    case 'json': case 'jsonn': {
      if (v == null) return kind === 'jsonn' ? null : (arg ? arg : '{}');
      const s = JSON.stringify(v);
      if (s.length > 200000) throw bad('Dado muito grande em ' + key);
      return s;
    }
    case 'date': if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad('Data inválida em ' + key); return v;
    case 'daten': if (!v) return null; if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad('Data inválida em ' + key); return v;
    case 'fk': return v ? String(v).slice(0, 40) : null;
    case 'enum': if (!arg.split(',').includes(v)) throw bad('Valor inválido em ' + key); return v;
    default: return v;
  }
}
const selectList = (cfg) => cfg.cols.map(([k, c, spec]) => {
  const kind = spec.split(':')[0];
  if (kind === 'date' || kind === 'daten') return `to_char(${c}, 'YYYY-MM-DD') AS "${k}"`;
  if (kind === 'num') return `${c}::float8 AS "${k}"`;
  if (kind === 'fk') return `coalesce(${c}, '') AS "${k}"`;
  return `${c} AS "${k}"`;
}).join(', ');
async function listColl(name) {
  const cfg = COLL[name];
  const rows = await q.query(`SELECT ${selectList(cfg)} FROM ${cfg.table}${cfg.order ? ' ORDER BY ' + cfg.order : ''}`, []);
  return rows.map((r) => { cfg.cols.forEach(([k, , spec]) => { if (spec.startsWith('daten') && r[k] == null) r[k] = ''; }); return r; });
}
async function upsert(name, rec) {
  const cfg = COLL[name];
  const vals = [], cols = [], ph = [], sets = [];
  for (const [k, c, spec] of cfg.cols) {
    const [kind, arg] = spec.split(':');
    vals.push(norm(spec, rec[k], k));
    const n = vals.length;
    cols.push(c);
    ph.push(kind === 'json' || kind === 'jsonn' ? `$${n}::jsonb` : kind === 'date' || kind === 'daten' ? `$${n}::date` : kind === 'fk' ? `(SELECT id FROM ${arg} WHERE id = $${n})` : `$${n}`);
    if (c !== 'id') sets.push(`${c} = EXCLUDED.${c}`);
  }
  if (cfg.upd) sets.push('updated_at = now()');
  await q.query(`INSERT INTO ${cfg.table} (${cols.join(', ')}) VALUES (${ph.join(', ')}) ON CONFLICT (id) DO UPDATE SET ${sets.join(', ')}`, vals);
}
async function removeIds(name, ids) {
  const cfg = COLL[name];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    await q.query(`DELETE FROM ${cfg.table} WHERE id IN (${part.map((_, j) => '$' + (j + 1)).join(',')})`, part);
  }
}

/* ----------------------------------------------------- regras de agenda */
export const DEFAULT_SCHEDULE = (() => {
  const days = {};
  for (let i = 0; i < 7; i++) days[i] = { on: i >= 1 && i <= 6, start: 540, end: 1080, brk: false, bs: 720, be: 780 };
  return { days, interval: 60, buffer: 0, notice: 12, ahead: 90, auto: false, tz: 'America/Sao_Paulo' };
})();
const pad = (n) => String(n).padStart(2, '0');
const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
function bizNow(tz) { try { return new Date(new Date().toLocaleString('en-US', { timeZone: tz || 'America/Sao_Paulo' })); } catch { return new Date(); } }
export function slotsFor(iso, svc, S, blocks, busyList, now = bizNow(S.tz)) {
  const d = fromISO(iso), cfg = S.days[d.getDay()];
  if (!cfg || !cfg.on) return [];
  const today = toISO(now);
  const diffDays = Math.round((fromISO(iso) - fromISO(today)) / 86400000);
  if (diffDays < 0 || diffDays > S.ahead) return [];
  if (blocks.some((b) => b.allDay && iso >= b.date && iso <= (b.dateEnd || b.date))) return [];
  const dur = svc.duration || 60, out = [], limit = now.getTime() + S.notice * 3600000;
  const busy = busyList.filter((a) => a.date === iso).map((a) => [a.start - S.buffer, a.start + a.duration + S.buffer]);
  blocks.filter((b) => !b.allDay && iso >= b.date && iso <= (b.dateEnd || b.date)).forEach((b) => busy.push([b.start, b.end]));
  if (cfg.brk) busy.push([cfg.bs, cfg.be]);
  for (let t = cfg.start; t + dur <= cfg.end; t += S.interval) {
    if (new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, t).getTime() < limit) continue;
    if (busy.some(([a, b]) => t < b && t + dur > a)) continue;
    out.push(t);
  }
  return out;
}

/* ------------------------------------------------------------ leituras */
const settingsMap = async () => Object.fromEntries((await q`SELECT key, value FROM settings`).map((r) => [r.key, r.value]));
const publicProfile = (p) => { if (!p) return null; const { pin, ...rest } = p; return rest; };
const busyRows = () => q`SELECT id, to_char(date, 'YYYY-MM-DD') AS date, start_min AS start, duration, status
  FROM appointments WHERE date >= current_date - 1 AND status NOT IN ('cancelado', 'faltou')`;

async function loadState(user) {
  const staff = !!user && user.role !== 'client';
  const S = await settingsMap();
  const st = {
    profile: publicProfile(S.profile), schedule: S.schedule || null,
    msgs: staff ? S.msgs || null : S.msgs ? { client: S.msgs.client } : null,
    site: S.site || null,
  };
  if (user?.role === 'admin') st.siteDraft = S.site_draft || null;
  const services = await listColl('services');
  st.gallery = await listColl('gallery');
  const blocks = await listColl('blocks');
  if (staff) {
    st.services = services; st.blocks = blocks;
    st.clients = await listColl('clients'); st.appts = await listColl('appts'); st.finance = await listColl('finance');
  } else {
    st.services = services.filter((s) => s.active);
    st.blocks = blocks.map((b) => ({ ...b, reason: '' }));
    st.clients = []; st.finance = [];
    st.appts = (await busyRows()).map((a) => ({ id: a.id, date: a.date, start: a.start, duration: a.duration, status: a.status, name: '', phone: '', files: [] }));
  }
  return st;
}

/* ---------------------------------------------------------------- ações */
const wrongLogin = () => new HttpError(401, 'login', 'E-mail ou senha incorretos.');
async function doLogin(req, res, b) {
  await ensureMigrations();
  const email = String(b.email || '').trim().toLowerCase(), pw = String(b.password || '');
  if (!email || !pw) throw new HttpError(400, 'missing', 'Informe e-mail e senha.');
  const ip = clientIp(req);
  const f = await q`SELECT count(*)::int AS n FROM login_attempts WHERE ok = false AND created_at > now() - interval '15 minutes' AND (lower(email) = ${email} OR ip = ${ip})`;
  if (f[0].n >= 8) throw new HttpError(429, 'rate', 'Muitas tentativas. Aguarde 15 minutos e tente de novo.');
  const envOk = !!(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD &&
    email === process.env.ADMIN_EMAIL.trim().toLowerCase() && safeEq(pw, process.env.ADMIN_PASSWORD));
  let u = (await q`SELECT * FROM users WHERE lower(email) = ${email}`)[0];
  let ok = false;
  if (envOk) {                                   // administrador definido nas variáveis de ambiente
    const hash = await hashPassword(pw);
    if (!u) {
      const id = newId();
      await q`INSERT INTO users (id, name, email, password_hash, role) VALUES (${id}, 'Administrador', ${email}, ${hash}, 'admin')`;
    } else if (u.role !== 'admin' || !u.active || !(await verifyPassword(pw, u.password_hash))) {
      await q`UPDATE users SET role = 'admin', active = true, password_hash = ${hash} WHERE id = ${u.id}`;
    }
    u = (await q`SELECT * FROM users WHERE lower(email) = ${email}`)[0];
    ok = true;
  } else if (u && u.active) {
    ok = await verifyPassword(pw, u.password_hash);
  } else if (!u) {
    const n = (await q`SELECT count(*)::int AS n FROM users`)[0].n;
    if (n === 0 && !(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD)) {
      throw new HttpError(500, 'no_admin', 'Nenhum administrador configurado. Defina ADMIN_EMAIL e ADMIN_PASSWORD na Vercel e faça um novo deploy.');
    }
  }
  await q`INSERT INTO login_attempts (email, ip, ok) VALUES (${email}, ${ip}, ${ok})`;
  if (!ok) throw wrongLogin();
  await q`UPDATE users SET last_login_at = now() WHERE id = ${u.id}`;
  const maxAge = 7 * 24 * 3600;
  setSessionCookie(req, res, signSession({ uid: u.id, exp: Date.now() + maxAge * 1000 }), maxAge);
  await q`DELETE FROM login_attempts WHERE created_at < now() - interval '30 days'`;
  return { ok: true, me: publicUser(u) };
}

async function doSync(user, b) {
  const ups = b.upserts || {}, dels = b.deletes || {};
  const allowedKeys = SETTINGS_KEYS[user.role];
  let total = 0;
  for (const name of SYNC_ORDER) {
    const list = ups[name];
    if (!Array.isArray(list)) continue;
    if (list.length > 600) throw bad('Lote muito grande');
    for (const rec of list) { await upsert(name, rec); total++; }
  }
  if (Array.isArray(ups.settings)) {
    for (const r of ups.settings) {
      if (!allowedKeys.includes(r.id)) throw new HttpError(403, 'forbidden', 'Sem permissão para alterar "' + r.id + '".');
      const s = JSON.stringify(r.value ?? {});
      if (s.length > 400000) throw bad('Configuração muito grande');
      await q`INSERT INTO settings (key, value) VALUES (${r.id}, ${s}::jsonb)
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
      total++;
    }
  }
  for (const name of [...SYNC_ORDER].reverse()) {
    const ids = dels[name];
    if (Array.isArray(ids) && ids.length) {
      ids.forEach((i) => norm('id', i, name));
      await removeIds(name, ids); total += ids.length;
    }
  }
  const apIds = [...(Array.isArray(ups.appts) ? ups.appts.map((x) => x?.id) : []), ...(Array.isArray(dels.appts) ? dels.appts : [])].filter(Boolean);
  if (apIds.length) await gcalPush(apIds);
  if (total) await q`INSERT INTO activity_log (user_id, user_name, action, entity, detail) VALUES (${user.id}, ${user.name}, 'sync', 'dados', ${JSON.stringify({ alterados: total })}::jsonb)`;
  return { ok: true, total };
}

const INLINE_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
const MAX_FILE = 3.2 * 1024 * 1024;
async function saveFile({ name, mime, data, pub }) {
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length) throw bad('Arquivo vazio');
  if (buf.length > MAX_FILE) throw new HttpError(413, 'too_big', 'Arquivo muito grande (máximo 3 MB).');
  const id = newId() + newId().slice(0, 4);
  const type = INLINE_MIME.includes(mime) ? mime : 'application/octet-stream';
  const nm = String(name || 'arquivo').replace(/[\r\n"]/g, '').slice(0, 120);
  await q`INSERT INTO files (id, name, mime, size, data, is_public) VALUES (${id}, ${nm}, ${type}, ${buf.length}, decode(${buf.toString('base64')}, 'base64'), ${!!pub})`;
  return { id, name: nm, type, size: buf.length };
}

async function doRegister(req, res, b) {
  if (b.website) throw bad('Requisição inválida.');
  await ensureMigrations();
  const ip = clientIp(req);
  const recent = await q`SELECT count(*)::int AS n FROM activity_log WHERE action = 'register' AND created_at > now() - interval '1 hour' AND detail->>'ip' = ${ip}`;
  if (recent[0].n >= 10) throw new HttpError(429, 'rate', 'Muitas contas criadas deste aparelho. Tente mais tarde.');
  const first = String(b.firstName || '').trim().replace(/\s+/g, ' '), last = String(b.lastName || '').trim().replace(/\s+/g, ' ');
  const ddi = digitsOnly(b.ddi || '55').slice(0, 4) || '55', phone = String(b.phone || '').trim().slice(0, 25), pd = digitsOnly(phone);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 160), pw = String(b.password || '');
  if (first.length < 2) throw bad('Informe seu nome.');
  if (last.length < 2) throw bad('Informe seu sobrenome.');
  if (pd.length < (ddi === '55' ? 10 : 6)) throw bad('Informe um número de WhatsApp válido, com DDD.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('Informe um e-mail válido.');
  if (pw.length < 8) throw bad('A senha precisa ter 8 ou mais caracteres.');
  const dup = await q`SELECT 1 FROM users WHERE lower(email) = ${email}`;
  if (dup.length) throw new HttpError(409, 'exists', 'Já existe uma conta com este e-mail. Entre com a sua senha.');
  const id = newId(), name = (first + ' ' + last).slice(0, 120);
  await q`INSERT INTO users (id, name, email, password_hash, role, phone, ddi) VALUES (${id}, ${name}, ${email}, ${await hashPassword(pw)}, 'client', ${phone}, ${ddi})`;
  await q`INSERT INTO activity_log (action, entity, detail) VALUES ('register', 'cliente', ${JSON.stringify({ ip, id })}::jsonb)`;
  await q`UPDATE users SET last_login_at = now() WHERE id = ${id}`;
  const maxAge = 7 * 24 * 3600;
  setSessionCookie(req, res, signSession({ uid: id, exp: Date.now() + maxAge * 1000 }), maxAge);
  return { ok: true, me: publicUser({ id, name, email, role: 'client', theme: 'auto', active: true, phone, ddi }) };
}

async function doBook(req, b, user) {
  if (b.website) throw bad('Requisição inválida.');                       // isca para robôs
  if (!user) throw new HttpError(401, 'auth', 'Entre ou crie uma conta para reservar um horário.');
  const ip = clientIp(req);
  const recent = await q`SELECT count(*)::int AS n FROM activity_log WHERE action = 'book' AND created_at > now() - interval '1 hour' AND detail->>'ip' = ${ip}`;
  if (recent[0].n >= 8) throw new HttpError(429, 'rate', 'Muitos pedidos em pouco tempo. Tente mais tarde.');
  const isClient = user.role === 'client';
  const src = isClient ? { name: user.name, ddi: user.ddi, phone: user.phone, email: user.email } : b;   // cliente usa os dados da conta
  const name = String(src.name || '').trim(), ddi = digitsOnly(src.ddi || '55').slice(0, 4) || '55';
  const phone = String(src.phone || '').trim().slice(0, 25), email = String(src.email || '').trim().slice(0, 160), note = String(b.note || '').trim().slice(0, 500);
  if (name.length < 3 || name.length > 120) throw bad('Informe seu nome completo.');
  if (digitsOnly(phone).length < 8) throw bad('Informe um telefone válido.');
  if (email && !/^\S+@\S+\.\S+$/.test(email)) throw bad('E-mail inválido.');
  if (typeof b.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) throw bad('Data inválida.');
  const start = Number(b.start);
  if (!Number.isInteger(start)) throw bad('Horário inválido.');
  const svc = (await q`SELECT id, name, price::float8 AS price, deposit::float8 AS deposit, duration FROM services WHERE id = ${String(b.serviceId || '')} AND active = true`)[0];
  if (!svc) throw new HttpError(404, 'service', 'Serviço não encontrado.');
  const S = { ...DEFAULT_SCHEDULE, ...((await q`SELECT value FROM settings WHERE key = 'schedule'`)[0]?.value || {}) };
  const blocks = (await listColl('blocks'));
  const busy = (await busyRows());
  if (!slotsFor(b.date, svc, S, blocks, busy).includes(start)) throw new HttpError(409, 'slot_taken', 'Esse horário não está mais disponível. Escolha outro.');
  const dig = digitsOnly(phone);
  let client = (await q`SELECT id FROM clients WHERE regexp_replace(phone, '\\D', '', 'g') = ${dig} AND ddi = ${ddi} LIMIT 1`)[0];
  if (!client) {
    const id = newId();
    await q`INSERT INTO clients (id, name, ddi, phone, email) VALUES (${id}, ${name}, ${ddi}, ${phone}, ${email})`;
    client = { id };
  }
  const id = String(b.id && /^[A-Za-z0-9_-]{4,40}$/.test(b.id) ? b.id : newId()), token = newId() + newId();
  const status = S.auto ? 'confirmado' : 'pendente';
  const uid = isClient ? user.id : null;
  const ins = await q`INSERT INTO appointments (id, client_id, service_id, service_name, name, ddi, phone, email, note, date, start_min, duration, price, deposit, status, source, public_token, user_id)
    SELECT ${id}, ${client.id}, ${svc.id}, ${svc.name}, ${name}, ${ddi}, ${phone}, ${email}, ${note}, ${b.date}::date, ${start}, ${svc.duration}, ${svc.price}, ${svc.deposit}, ${status}, 'site', ${token}, ${uid}
    WHERE NOT EXISTS (SELECT 1 FROM appointments WHERE date = ${b.date}::date AND status NOT IN ('cancelado', 'faltou')
      AND ${start} < start_min + duration + ${S.buffer} AND ${start + svc.duration} > start_min - ${S.buffer})
    RETURNING id`;
  if (!ins.length) throw new HttpError(409, 'slot_taken', 'Esse horário acabou de ser ocupado. Escolha outro.');
  await q`INSERT INTO activity_log (action, entity, detail) VALUES ('book', 'agendamento', ${JSON.stringify({ ip, id })}::jsonb)`;
  await gcalPush([id]);
  return { ok: true, appt: { id, clientId: client.id, serviceId: svc.id, serviceName: svc.name, name, ddi, phone, email, note, date: b.date, start, duration: svc.duration, price: svc.price, deposit: svc.deposit, depositPaid: false, status, files: [], internal: '', source: 'site' }, token };
}

async function cancelMy(user, b) {
  const a = (await q`SELECT id, service_name AS "serviceName", to_char(date, 'YYYY-MM-DD') AS date, start_min AS start, duration, price::float8 AS price, deposit::float8 AS deposit, status, user_id,
      extract(epoch FROM ((date + start_min * interval '1 minute') AT TIME ZONE 'America/Sao_Paulo' - now())) / 3600 AS hours
    FROM appointments WHERE id = ${String(b.id || '')}`)[0];
  if (!a || a.user_id !== user.id) throw new HttpError(404, 'nf', 'Agendamento não encontrado.');
  if (!['pendente', 'confirmado'].includes(a.status)) throw bad('Este agendamento não pode mais ser cancelado.');
  const hours = Number(a.hours);
  if (!(hours > 0)) throw bad('Esse horário já passou.');
  const late = hours < 24, refundable = !late && a.deposit > 0;
  const note = 'Cancelado pela cliente (' + Math.floor(hours) + 'h antes' + (late ? ', sem direito a reembolso do sinal' : '') + ')';
  await q`UPDATE appointments SET status = 'cancelado', internal_note = trim(both E'\n' from coalesce(internal_note, '') || E'\n' || ${note}), updated_at = now() WHERE id = ${a.id}`;
  await q`INSERT INTO activity_log (user_name, action, entity, detail) VALUES (${user.name}, 'cancelou agendamento', ${a.serviceName}, ${JSON.stringify({ id: a.id, hours: Math.floor(hours), late })}::jsonb)`;
  await gcalPush([a.id]);
  const { user_id, hours: _h, ...appt } = a;
  return { ok: true, late, refundable, hours: Math.floor(hours), appt: { ...appt, status: 'cancelado' } };
}

async function myAppts(user) {
  const rows = await q`SELECT id, service_name AS "serviceName", to_char(date, 'YYYY-MM-DD') AS date, start_min AS start, duration, price::float8 AS price, deposit::float8 AS deposit, status, public_token AS token, jsonb_array_length(files)::int AS nfiles
    FROM appointments WHERE user_id = ${user.id} ORDER BY date DESC, start_min DESC LIMIT 50`;
  return { ok: true, items: rows };
}
const digitsOnly = (s) => String(s || '').replace(/\D/g, '');


/* ------------------------------------- Google Agenda em tempo real (API) */
let _gTok = null;
function gcalCfg() {
  let email = process.env.GOOGLE_CLIENT_EMAIL, key = process.env.GOOGLE_PRIVATE_KEY;
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    try { const j = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON); email = j.client_email || email; key = j.private_key || key; } catch { /* ignora */ }
  }
  const cal = String(process.env.GOOGLE_CALENDAR_ID || '').trim();
  if (!email || !key || !cal) return null;
  return { email, key: String(key).replace(/\\n/g, '\n'), cal };
}
async function gcalToken(c) {
  if (_gTok && _gTok.exp > Date.now() + 60000) return _gTok.v;
  const now = Math.floor(Date.now() / 1000), b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const tokenUrl = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
  const head = b64({ alg: 'RS256', typ: 'JWT' }), claim = b64({ iss: c.email, scope: 'https://www.googleapis.com/auth/calendar.events', aud: tokenUrl, iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + claim).sign(c.key, 'base64url');
  const r = await fetch(tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + claim + '.' + sig }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Google recusou a chave: ' + (j.error_description || j.error || r.status));
  _gTok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return _gTok.v;
}
const gEventId = (id) => 'a' + crypto.createHash('sha1').update(String(id)).digest('hex');
function gDT(iso, min) {
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCMinutes(min);
  return d.toISOString().slice(0, 19);
}
async function gcalCall(c, method, path, body) {
  const base = process.env.GOOGLE_API_BASE || 'https://www.googleapis.com/calendar/v3';
  const r = await fetch(base + '/calendars/' + encodeURIComponent(c.cal) + '/events' + path, { method, signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + await gcalToken(c), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204) return { status: 204 };
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j };
}
async function gcalPushOne(c, a, prof) {
  const eid = gEventId(a.id);
  if (!a || !['pendente', 'confirmado', 'concluido'].includes(a.status)) {
    const r = await gcalCall(c, 'DELETE', '/' + eid);
    if (![200, 204, 404, 410].includes(r.status)) throw new Error('Google (' + r.status + '): ' + (r.j?.error?.message || ''));
    return;
  }
  const brl = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');
  const wa = digitsOnly((a.ddi || '55') + digitsOnly(a.phone));
  const desc = ['Cliente: ' + a.name, 'WhatsApp: +' + (a.ddi || '55') + ' ' + a.phone + (wa ? ' (https://wa.me/' + wa + ')' : ''),
    'Valor: ' + brl(a.price) + (a.deposit > 0 ? ' · sinal ' + brl(a.deposit) + (a.depositPaid ? ' (pago)' : ' (a confirmar)') : ''),
    a.status === 'pendente' ? 'Status: pendente de confirmação' : 'Status: ' + a.status];
  if (a.note) desc.push('Observação da cliente: ' + a.note);
  const ev = { id: eid, summary: (a.status === 'pendente' ? '⏳ ' : '') + a.serviceName + ' – ' + a.name, description: desc.join('\n'),
    start: { dateTime: gDT(a.date, a.start), timeZone: 'America/Sao_Paulo' }, end: { dateTime: gDT(a.date, a.start + a.duration), timeZone: 'America/Sao_Paulo' },
    status: a.status === 'pendente' ? 'tentative' : 'confirmed', reminders: { useDefault: true } };
  if (prof?.address) ev.location = prof.address;
  let r = await gcalCall(c, 'PUT', '/' + eid, ev);
  if (r.status === 404) { r = await gcalCall(c, 'POST', '', ev); if (r.status === 409) r = await gcalCall(c, 'PUT', '/' + eid, ev); }
  if (r.status < 200 || r.status >= 300) throw new Error('Google (' + r.status + '): ' + (r.j?.error?.message || 'falha'));
}
/** Envia ao Google (criar/atualizar/apagar). Nunca derruba a ação principal. */
async function gcalPush(ids) {
  const c = gcalCfg();
  if (!c || !ids?.length) return { sent: 0, failed: 0 };
  let sent = 0, failed = 0, err = '';
  try {
    const list = [...new Set(ids.map(String))].slice(0, 500);
    const rows = await q`SELECT id, service_name AS "serviceName", name, ddi, phone, note, to_char(date, 'YYYY-MM-DD') AS date, start_min AS start, duration, price::float8 AS price, deposit::float8 AS deposit, deposit_paid AS "depositPaid", status
      FROM appointments WHERE id = ANY(${list})`;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const prof = (await q`SELECT value FROM settings WHERE key = 'profile'`)[0]?.value;
    const jobs = list.map((id) => async () => {
      try { await gcalPushOne(c, byId.get(id) || { id, status: 'cancelado' }, prof); sent++; }
      catch (e) { failed++; err = String(e.message || e).slice(0, 200); }
    });
    for (let i = 0; i < jobs.length; i += 5) await Promise.all(jobs.slice(i, i + 5).map((f) => f()));
  } catch (e) { failed++; err = String(e.message || e).slice(0, 200); }
  try {
    const v = JSON.stringify({ at: new Date().toISOString(), ok: !failed, sent, failed, error: err });
    await q`INSERT INTO settings (key, value) VALUES ('gcal_last', ${v}::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  } catch { /* ignora */ }
  if (err) console.error('gcal:', err);
  return { sent, failed, error: err };
}
async function gcalStatus() {
  const c = gcalCfg();
  const last = (await q`SELECT value FROM settings WHERE key = 'gcal_last'`)[0]?.value || null;
  return { ok: true, enabled: !!c, email: c ? c.email : '', last };
}
async function gcalSyncAll() {
  if (!gcalCfg()) throw bad('Google Agenda em tempo real ainda não foi configurado na Vercel.');
  const ids = (await q`SELECT id FROM appointments WHERE date >= current_date - 7 ORDER BY date, start_min LIMIT 500`).map((r) => r.id);
  const r = await gcalPush(ids);
  return { ok: !r.failed, total: ids.length, sent: r.sent, failed: r.failed, error: r.error };
}

/* ------------------------------------------------- Google Agenda (feed .ics) */
async function icsToken() {
  const rev = (await q`SELECT value FROM settings WHERE key = 'ics_rev'`)[0]?.value?.n || 1;
  return crypto.createHmac('sha256', secret()).update('ics-feed:' + rev).digest('base64url').slice(0, 32);
}
const icsEsc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, (m) => '\\' + m);
function icsFold(line) {
  const out = []; let cur = '', bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > 74) { out.push(cur); cur = ' ' + ch; bytes = 1 + n; } else { cur += ch; bytes += n; }
  }
  out.push(cur);
  return out.join('\r\n');
}
const icsLocal = (iso, min) => iso.replace(/-/g, '') + 'T' + String(Math.floor(min / 60)).padStart(2, '0') + String(min % 60).padStart(2, '0') + '00';
export async function serveCal(req, res, t) {
  const exp = await icsToken();
  const a = Buffer.from(String(t || '')), b = Buffer.from(exp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(404, 'not_found', 'Link inválido.');
  const S = await settingsMap();
  const prof = S.profile || {};
  const rows = await q`SELECT id, service_name AS "serviceName", name, ddi, phone, note, internal_note AS internal, to_char(date, 'YYYY-MM-DD') AS date, start_min AS start, duration, price::float8 AS price, deposit::float8 AS deposit, deposit_paid AS "depositPaid", status,
      to_char(coalesce(updated_at, created_at) AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS"Z"') AS stamp
    FROM appointments WHERE date >= current_date - 60 AND status IN ('pendente', 'confirmado', 'concluido') ORDER BY date, start_min LIMIT 2000`;
  const brl = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'agenda').split(',')[0].trim();
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Agenda Maquiagem//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:' + icsEsc('Agenda' + (prof.name ? ' – ' + prof.name : '')), 'X-WR-TIMEZONE:America/Sao_Paulo',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    'BEGIN:VTIMEZONE', 'TZID:America/Sao_Paulo', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:-0300', 'TZOFFSETTO:-0300', 'TZNAME:-03', 'END:STANDARD', 'END:VTIMEZONE'];
  for (const r of rows) {
    const wa = digitsOnly((r.ddi || '55') + digitsOnly(r.phone));
    const desc = ['Cliente: ' + r.name, 'WhatsApp: +' + (r.ddi || '55') + ' ' + r.phone + (wa ? ' (https://wa.me/' + wa + ')' : ''),
      'Valor: ' + brl(r.price) + (r.deposit > 0 ? ' · sinal ' + brl(r.deposit) + (r.depositPaid ? ' (pago)' : ' (a confirmar)') : ''),
      r.status === 'pendente' ? 'Status: pendente de confirmação' : 'Status: ' + r.status];
    if (r.note) desc.push('Observação da cliente: ' + r.note);
    L.push('BEGIN:VEVENT', 'UID:' + r.id + '@' + host, 'DTSTAMP:' + r.stamp, 'LAST-MODIFIED:' + r.stamp,
      'DTSTART;TZID=America/Sao_Paulo:' + icsLocal(r.date, r.start), 'DTEND;TZID=America/Sao_Paulo:' + icsLocal(r.date, r.start + r.duration),
      'SUMMARY:' + icsEsc((r.status === 'pendente' ? '⏳ ' : '') + r.serviceName + ' – ' + r.name),
      'DESCRIPTION:' + icsEsc(desc.join('\n')), ...(prof.address ? ['LOCATION:' + icsEsc(prof.address)] : []),
      'STATUS:' + (r.status === 'pendente' ? 'TENTATIVE' : 'CONFIRMED'), 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="agenda.ics"');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.end(L.map(icsFold).join('\r\n') + '\r\n');
}

async function doProof(b) {
  const a = (await q`SELECT id, public_token, jsonb_array_length(files) AS n FROM appointments WHERE id = ${String(b.id || '')}`)[0];
  if (!a || !a.public_token || !safeEq(a.public_token, String(b.token || ''))) throw new HttpError(403, 'forbidden', 'Agendamento não encontrado.');
  if (a.n >= 5) throw bad('Limite de anexos atingido.');
  const meta = await saveFile({ ...b, pub: false });
  await q`UPDATE appointments SET files = files || ${JSON.stringify([meta])}::jsonb, updated_at = now() WHERE id = ${a.id}`;
  return { ok: true, file: meta };
}

async function doGc(user) {
  const txt = (await q`SELECT
    (SELECT coalesce(string_agg(photos::text, ' '), '') FROM services) || ' ' ||
    (SELECT coalesce(string_agg(coalesce(photo::text, '') || ' ' || files::text, ' '), '') FROM clients) || ' ' ||
    (SELECT coalesce(string_agg(files::text, ' '), '') FROM appointments) || ' ' ||
    (SELECT coalesce(string_agg(file::text, ' '), '') FROM gallery) || ' ' ||
    (SELECT coalesce(string_agg(files::text, ' '), '') FROM finance_entries) || ' ' ||
    (SELECT coalesce(string_agg(value::text, ' '), '') FROM settings) AS txt`)[0].txt;
  const old = await q`SELECT id FROM files WHERE created_at < now() - interval '15 minutes'`;
  const dead = old.map((r) => r.id).filter((id) => !txt.includes(id));
  for (let i = 0; i < dead.length; i += 200) {
    const part = dead.slice(i, i + 200);
    await q.query(`DELETE FROM files WHERE id IN (${part.map((_, j) => '$' + (j + 1)).join(',')})`, part);
  }
  return { ok: true, removed: dead.length };
}

async function saveUser(me, b) {
  const name = String(b.name || '').trim().slice(0, 120), email = String(b.email || '').trim().toLowerCase().slice(0, 160);
  const role = b.role === 'admin' ? 'admin' : b.role === 'client' ? 'client' : 'professional', active = b.active !== false;
  if (!name) throw bad('Informe o nome.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('E-mail inválido.');
  if (b.password && String(b.password).length < 8) throw bad('A senha precisa ter 8 ou mais caracteres.');
  if (b.id) {
    const cur = (await q`SELECT * FROM users WHERE id = ${b.id}`)[0];
    if (!cur) throw new HttpError(404, 'nf', 'Usuário não encontrado.');
    if (cur.role === 'admin' && (role !== 'admin' || !active)) {
      const n = (await q`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND active = true AND id <> ${cur.id}`)[0].n;
      if (n === 0) throw bad('É preciso manter pelo menos um administrador ativo.');
    }
    const dup = await q`SELECT 1 FROM users WHERE lower(email) = ${email} AND id <> ${cur.id}`;
    if (dup.length) throw bad('Já existe um usuário com este e-mail.');
    await q`UPDATE users SET name = ${name}, email = ${email}, role = ${role}, active = ${active} WHERE id = ${cur.id}`;
    if (b.password) await q`UPDATE users SET password_hash = ${await hashPassword(String(b.password))} WHERE id = ${cur.id}`;
    return { ok: true, id: cur.id };
  }
  if (!b.password) throw bad('Defina uma senha para o novo usuário.');
  const dup = await q`SELECT 1 FROM users WHERE lower(email) = ${email}`;
  if (dup.length) throw bad('Já existe um usuário com este e-mail.');
  const id = newId();
  await q`INSERT INTO users (id, name, email, password_hash, role, active) VALUES (${id}, ${name}, ${email}, ${await hashPassword(String(b.password))}, ${role}, ${active})`;
  return { ok: true, id };
}

export async function route(r, req, res) {
  const get = req.method === 'GET';
  if (r !== 'health') await ensureMigrations();
  switch (r) {
    case 'health': {
      const out = { ok: true, db: false, tables: false, admin: false, envAdmin: !!(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) };
      try { await q`SELECT 1`; out.db = true; const n = (await q`SELECT count(*)::int AS n FROM users`)[0].n; out.tables = true; out.admin = n > 0; } catch (e) { out.error = String(e.message).slice(0, 120); }
      return out;
    }
    case 'bootstrap': { const u = await currentUser(req); return { ok: true, me: u ? publicUser(u) : null, state: await loadState(u) }; }
    case 'me': { const u = await currentUser(req); return { ok: true, me: u ? publicUser(u) : null }; }
    case 'login': if (get) break; return doLogin(req, res, await readBody(req));
    case 'logout': if (get) break; setSessionCookie(req, res, '', 0); return { ok: true };
    case 'register': if (get) break; return doRegister(req, res, await readBody(req));
    case 'book': if (get) break; return doBook(req, await readBody(req), await currentUser(req));
    case 'cancel_appt': if (get) break; return cancelMy(requireUser(await currentUser(req)), await readBody(req));
    case 'my_appts': return myAppts(requireUser(await currentUser(req)));
    case 'gcal_status': { requireStaff(await currentUser(req)); return gcalStatus(); }
    case 'gcal_sync_all': { if (get) break; requireAdmin(await currentUser(req)); return gcalSyncAll(); }
    case 'ics_info': { requireStaff(await currentUser(req)); return { ok: true, token: await icsToken() }; }
    case 'ics_reset': {
      if (get) break; requireAdmin(await currentUser(req));
      const n = ((await q`SELECT value FROM settings WHERE key = 'ics_rev'`)[0]?.value?.n || 1) + 1;
      await q`INSERT INTO settings (key, value) VALUES ('ics_rev', ${JSON.stringify({ n })}::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
      return { ok: true, token: await icsToken() };
    }
    case 'proof': if (get) break; return doProof(await readBody(req));
    case 'sync': { if (get) break; const u = requireStaff(await currentUser(req)); return doSync(u, await readBody(req)); }
    case 'upload': { if (get) break; requireStaff(await currentUser(req)); return { ok: true, file: await saveFile(await readBody(req)) }; }
    case 'gc': { if (get) break; return doGc(requireStaff(await currentUser(req))); }
    case 'me_update': {
      if (get) break;
      const u = requireUser(await currentUser(req)), b = await readBody(req);
      if (u.role === 'client' && b.phone !== undefined) {
        const pd = digitsOnly(b.phone), dd = digitsOnly(b.ddi || '55').slice(0, 4) || '55';
        if (pd.length < (dd === '55' ? 10 : 6)) throw bad('Informe um número de WhatsApp válido, com DDD.');
        await q`UPDATE users SET phone = ${String(b.phone).trim().slice(0, 25)}, ddi = ${dd} WHERE id = ${u.id}`;
      }
      if (b.theme && ['auto', 'light', 'dark'].includes(b.theme)) await q`UPDATE users SET theme = ${b.theme} WHERE id = ${u.id}`;
      if (b.name && String(b.name).trim()) await q`UPDATE users SET name = ${String(b.name).trim().slice(0, 120)} WHERE id = ${u.id}`;
      if (b.newPassword) {
        if (String(b.newPassword).length < 8) throw bad('A nova senha precisa ter 8 ou mais caracteres.');
        const full = (await q`SELECT password_hash FROM users WHERE id = ${u.id}`)[0];
        if (!(await verifyPassword(String(b.currentPassword || ''), full.password_hash))) throw new HttpError(401, 'login', 'Senha atual incorreta.');
        await q`UPDATE users SET password_hash = ${await hashPassword(String(b.newPassword))} WHERE id = ${u.id}`;
      }
      const nu = (await q`SELECT id, name, email, role, theme, active, phone, ddi FROM users WHERE id = ${u.id}`)[0];
      return { ok: true, me: publicUser(nu) };
    }
    case 'users': { requireAdmin(await currentUser(req)); return { ok: true, users: (await q`SELECT id, name, email, role, theme, active, phone, ddi, to_char(last_login_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS "lastLogin" FROM users ORDER BY (role = 'client'), created_at LIMIT 500`) }; }
    case 'user_save': { if (get) break; const me = requireAdmin(await currentUser(req)); return saveUser(me, await readBody(req)); }
    case 'user_delete': {
      if (get) break;
      const me = requireAdmin(await currentUser(req)), b = await readBody(req);
      if (b.id === me.id) throw bad('Você não pode excluir o próprio usuário.');
      const t = (await q`SELECT role, active FROM users WHERE id = ${String(b.id || '')}`)[0];
      if (t && t.role === 'admin' && t.active) {
        const n = (await q`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND active = true AND id <> ${b.id}`)[0].n;
        if (n === 0) throw bad('É preciso manter pelo menos um administrador ativo.');
      }
      await q`DELETE FROM users WHERE id = ${String(b.id || '')}`;
      return { ok: true };
    }
    case 'activity': { requireAdmin(await currentUser(req)); return { ok: true, items: await q`SELECT coalesce(user_name, '—') AS "user", action, entity, detail, to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI') AS "at" FROM activity_log WHERE action <> 'book' OR true ORDER BY id DESC LIMIT 60` }; }
    default: throw new HttpError(404, 'not_found', 'Rota desconhecida.');
  }
  throw new HttpError(405, 'method', 'Método não permitido.');
}

/* ------------------------------------------------------------- arquivos */
export async function serveFile(req, res, id) {
  const row = (await q`SELECT name, mime, is_public, encode(data, 'base64') AS b64 FROM files WHERE id = ${String(id || '')}`)[0];
  if (!row) throw new HttpError(404, 'not_found', 'Arquivo não encontrado.');
  if (!row.is_public) requireStaff(await currentUser(req));
  const inline = INLINE_MIME.includes(row.mime);
  res.statusCode = 200;
  res.setHeader('Content-Type', row.mime);
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', row.is_public ? 'public, max-age=31536000, immutable' : 'private, max-age=3600');
  res.end(Buffer.from(row.b64, 'base64'));
}
