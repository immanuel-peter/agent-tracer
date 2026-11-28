import { hostname } from 'node:os';
import { parseArgs } from 'node:util';
import { discover } from './harness/index.js';
import { redact } from './redact.js';
import { HARNESSES, type Candidate, type Harness, type Session } from './types.js';

const USAGE = `agent-tracer — upload local agent traces to an agent-tracer server

Usage:
  agent-tracer push   [--host URL] [--token TOKEN] [options]
  agent-tracer export [options] > sessions.json

Options:
  --harness LIST   comma-separated subset of ${HARNESSES.join(',')} (default: all)
  --since AGE      only sessions updated within AGE, e.g. 30m, 12h, 7d
  --limit N        newest N sessions per harness
  --machine NAME   label for this machine (default: hostname)
  --dry-run        show what push would upload without sending

Environment:
  AGENT_TRACER_HOST, AGENT_TRACER_TOKEN  defaults for --host and --token`;

const MAX_DOC = 12 * 1024 * 1024;
const MAX_BATCH = 8 * 1024 * 1024;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    host: { type: 'string' }, token: { type: 'string' }, harness: { type: 'string' }, since: { type: 'string' },
    limit: { type: 'string' }, machine: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  },
});

const log = (msg: string) => process.stderr.write(msg + '\n');
const fail = (msg: string): never => { log(msg); process.exit(1); };

function since(s: string | undefined): number {
  if (!s) return 0;
  const m = /^(\d+)([mhd])$/.exec(s) ?? fail(`--since must look like 30m, 12h or 7d`);
  return Date.now() - Number(m[1]) * { m: 6e4, h: 3.6e6, d: 8.64e7 }[m[2] as 'm' | 'h' | 'd'];
}

function selected(): Harness[] {
  if (!opt.harness) return [...HARNESSES];
  const hs = opt.harness.split(',').map(s => s.trim());
  for (const h of hs) if (!HARNESSES.includes(h as Harness)) fail(`unknown harness "${h}"; expected one of ${HARNESSES.join(', ')}`);
  return hs as Harness[];
}

function candidates(): Candidate[] {
  const min = since(opt.since);
  return discover(selected(), log).filter(c => c.updated >= min).sort((a, b) => b.updated - a.updated);
}

function* sessions(cs: Candidate[], need: (c: Candidate) => boolean): Generator<Session> {
  const limit = opt.limit ? Number(opt.limit) : Infinity, machine = opt.machine ?? hostname();
  const taken: Record<string, number> = {};
  for (const c of cs) {
    if ((taken[c.harness] ?? 0) >= limit) continue;
    if (!need(c)) { taken[c.harness] = (taken[c.harness] ?? 0) + 1; continue; }
    let s: Session | null;
    try { s = c.load(); } catch (e) { log(`skip ${c.harness}/${c.id}: ${(e as Error).message}`); continue; }
    if (!s) continue;
    taken[c.harness] = (taken[c.harness] ?? 0) + 1;
    yield redact({ ...s, title: s.title || 'Untitled', updated: c.updated, machine });
  }
}

async function api(host: string, token: string, path: string, body: string) {
  const res = await fetch(new URL(path, host), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body,
  });
  if (!res.ok) fail(`${path}: HTTP ${res.status} ${await res.text()}`);
  return res.json() as Promise<any>;
}

async function push() {
  const host = opt.host ?? process.env.AGENT_TRACER_HOST ?? fail('missing --host or AGENT_TRACER_HOST');
  const token = opt.token ?? process.env.AGENT_TRACER_TOKEN ?? fail('missing --token or AGENT_TRACER_TOKEN');
  const cs = candidates();
  const need = new Set<string>();
  for (let i = 0; i < cs.length; i += 2000) {
    const items = cs.slice(i, i + 2000).map(c => ({ harness: c.harness, id: c.id, updated: c.updated }));
    for (const k of (await api(host, token, '/api/manifest', JSON.stringify({ items }))).need) need.add(k);
  }

  let batch: string[] = [], size = 0, sent = 0;
  const flush = async () => {
    if (!batch.length) return;
    if (!opt['dry-run']) await api(host, token, '/api/ingest', `{"sessions":[${batch.join(',')}]}`);
    sent += batch.length; batch = []; size = 0;
  };
  for (const s of sessions(cs, c => need.has(`${c.harness}:${c.id}`))) {
    const json = JSON.stringify(s);
    if (json.length > MAX_DOC) { log(`skip ${s.harness}/${s.id}: ${(json.length / 1048576).toFixed(1)} MB is over the limit`); continue; }
    if (size + json.length > MAX_BATCH) await flush();
    batch.push(json); size += json.length;
    if (opt['dry-run']) log(`would upload ${s.harness}/${s.id} ${s.title.slice(0, 60)}`);
  }
  await flush();
  log(`${cs.length} sessions found, ${opt['dry-run'] ? 'would upload' : 'uploaded'} ${sent} new or changed`);
}

function exportAll() {
  const out = [...sessions(candidates(), () => true)];
  process.stdout.write(JSON.stringify(out));
  log(`exported ${out.length} sessions`);
}

const cmd = positionals[0];
if (opt.help || !cmd) { log(USAGE); process.exit(cmd || opt.help ? 0 : 1); }
if (cmd === 'push') await push();
else if (cmd === 'export') exportAll();
else fail(`unknown command "${cmd}"\n\n${USAGE}`);
