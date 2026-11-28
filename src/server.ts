import { serve } from '@hono/node-server';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Hono, type Context, type Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { MongoClient, type AnyBulkWriteOperation } from 'mongodb';
import { HARNESSES, type Harness, type Session } from './types.js';

const env = (k: string, d?: string) => process.env[k] || d || (() => { throw new Error(`${k} is not set`); })();
const TOKEN = env('AGENT_TRACER_TOKEN');
const PACKAGE = env('AGENT_TRACER_PACKAGE', 'github:immanuel-peter/agent-tracer');
const VIEW_AUTH = env('VIEW_AUTH', 'password');
const VIEW_PASSWORD = env('VIEW_PASSWORD', TOKEN);
const PORT = Number(env('PORT', '3000'));
const INGEST_PORT = process.env.INGEST_PORT && Number(process.env.INGEST_PORT) !== PORT ? Number(process.env.INGEST_PORT) : null;
const MAX_BODY = 16 * 1024 * 1024;
if (VIEW_AUTH !== 'password' && VIEW_AUTH !== 'none') throw new Error('VIEW_AUTH must be "password" or "none"');

const mongo = new MongoClient(env('MONGODB_URL', 'mongodb://localhost:27017/agent_tracer'));
await mongo.connect();
type Doc = Session & { _id: string; turnCount: number; ingestedAt: Date };
const sessions = mongo.db().collection<Doc>('sessions');
await sessions.createIndex({ harness: 1, updated: -1 });

const file = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const page = file('../public/index.html');
const login = file('../public/login.html');
const vendor: Record<string, string> = {
  'marked.js': file('../node_modules/marked/marked.min.js'),
  'purify.js': file('../node_modules/dompurify/dist/purify.min.js'),
};
const isHarness = (h: unknown): h is Harness => HARNESSES.includes(h as Harness);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const https = (c: Context) => (c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.slice(0, -1)) === 'https';
const html = (c: Context, body: string, status: 200 | 401 = 200) => c.body(body, status, { 'content-type': 'text/html; charset=utf-8' });

const COOKIE = 'agent_tracer_session';
const SESSION = createHmac('sha256', VIEW_PASSWORD).update('agent-tracer-viewer').digest('hex');
const OPEN = new Set(['/health', '/login', '/logout', '/push', '/api/manifest', '/api/ingest']);

const viewerAuth = async (c: Context, next: Next) => {
  if (VIEW_AUTH === 'none' || OPEN.has(c.req.path) || c.req.path.startsWith('/vendor/')) return next();
  const bearer = c.req.header('authorization')?.replace(/^Bearer /, '') ?? '';
  if (same(getCookie(c, COOKIE) ?? '', SESSION) || (bearer && (same(bearer, VIEW_PASSWORD) || same(bearer, TOKEN)))) return next();
  return c.req.path.startsWith('/api/') ? c.json({ error: 'unauthorized' }, 401) : c.redirect('/login');
};

const ingestAuth = async (c: Context, next: Next) => {
  if (!same(c.req.header('authorization') ?? '', `Bearer ${TOKEN}`)) return c.json({ error: 'unauthorized' }, 401);
  if (Number(c.req.header('content-length') ?? 0) > MAX_BODY) return c.json({ error: 'body too large' }, 413);
  await next();
};

function viewerRoutes(app: Hono) {
  app.use('*', viewerAuth);
  app.get('/', c => html(c, page));
  app.get('/login', c => VIEW_AUTH === 'none' ? c.redirect('/') : html(c, login.replace('__ERROR__', '')));
  app.post('/login', async c => {
    const form = await c.req.parseBody();
    if (!same(String(form.password ?? ''), VIEW_PASSWORD)) return html(c, login.replace('__ERROR__', '<p class="err">Wrong password.</p>'), 401);
    setCookie(c, COOKIE, SESSION, { httpOnly: true, secure: https(c), sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 30 });
    return c.redirect('/');
  });
  app.get('/logout', c => { deleteCookie(c, COOKIE, { path: '/' }); return c.redirect('/login'); });
  app.get('/vendor/:name', c => {
    const js = vendor[c.req.param('name')];
    return js ? c.body(js, 200, { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=86400' }) : c.notFound();
  });
  app.get('/api/harnesses', async c => {
    const rows = await sessions.aggregate<{ _id: Harness; n: number }>([{ $group: { _id: '$harness', n: { $sum: 1 } } }]).toArray();
    return c.json(Object.fromEntries(HARNESSES.map(h => [h, rows.find(r => r._id === h)?.n ?? 0])));
  });
  app.get('/api/sessions', async c => {
    const harness = c.req.query('harness');
    if (!isHarness(harness)) return c.json({ error: 'unknown harness' }, 400);
    const limit = Math.min(Number(c.req.query('limit') ?? 500) || 500, 2000);
    const rows = await sessions.find({ harness }, { projection: { turns: 0, usage: 0, ingestedAt: 0 } })
      .sort({ updated: -1 }).limit(limit).toArray();
    return c.json(rows.map(({ _id, ...s }) => s));
  });
  app.get('/api/sessions/:harness/:id', async c => {
    const doc = await sessions.findOne({ _id: `${c.req.param('harness')}:${c.req.param('id')}` }, { projection: { ingestedAt: 0 } });
    if (!doc) return c.json({ error: 'not found' }, 404);
    const { _id, ...s } = doc;
    return c.json(s);
  });
}

function ingestRoutes(app: Hono) {
  app.get('/push', c => {
    const host = process.env.PUBLIC_INGEST_URL ?? `${https(c) ? 'https' : 'http'}://${c.req.header('host')}`;
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    return c.text(`#!/bin/sh
set -eu
if [ -z "\${AGENT_TRACER_TOKEN:-}" ]; then
  echo "agent-tracer: set AGENT_TRACER_TOKEN first" >&2
  exit 1
fi
exec npx -y ${q(PACKAGE)} push --host ${q(host)} "$@"
`, 200, { 'content-type': 'text/x-shellscript; charset=utf-8' });
  });
  app.post('/api/manifest', ingestAuth, async c => {
    const { items } = await c.req.json<{ items: { harness: string; id: string; updated: number }[] }>();
    if (!Array.isArray(items)) return c.json({ error: 'items must be an array' }, 400);
    const ids = items.map(i => `${i.harness}:${i.id}`);
    const have = new Map((await sessions.find({ _id: { $in: ids } }, { projection: { updated: 1 } }).toArray()).map(d => [d._id, d.updated]));
    return c.json({ need: ids.filter((id, n) => (have.get(id) ?? -1) < items[n].updated) });
  });
  app.post('/api/ingest', ingestAuth, async c => {
    const body = await c.req.json<{ sessions: Session[] }>();
    const docs = Array.isArray(body.sessions) ? body.sessions : [];
    const bad = docs.find(s => !isHarness(s.harness) || typeof s.id !== 'string' || !Array.isArray(s.turns));
    if (bad) return c.json({ error: `invalid session ${bad.harness}/${bad.id}` }, 400);
    if (!docs.length) return c.json({ upserted: 0 });
    const ops: AnyBulkWriteOperation<Doc>[] = docs.map(s => {
      const _id = `${s.harness}:${s.id}`;
      return { replaceOne: { filter: { _id }, replacement: { ...s, _id, turnCount: s.turns.length, ingestedAt: new Date() }, upsert: true } };
    });
    await sessions.bulkWrite(ops, { ordered: false });
    return c.json({ upserted: docs.length });
  });
}

const app = new Hono();
app.get('/health', c => c.text('ok'));
viewerRoutes(app);
if (INGEST_PORT) {
  const ingest = new Hono();
  ingest.get('/health', c => c.text('ok'));
  ingestRoutes(ingest);
  serve({ fetch: ingest.fetch, port: INGEST_PORT }, () => console.log(`ingest on :${INGEST_PORT}`));
} else {
  ingestRoutes(app);
}
serve({ fetch: app.fetch, port: PORT }, () => console.log(`${INGEST_PORT ? 'viewer' : 'viewer and ingest'} on :${PORT}, viewer auth: ${VIEW_AUTH}`));
