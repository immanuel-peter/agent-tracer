import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Candidate, Session } from '../types.js';
import { HOME, bump, chips, count, event, finish, models, newTurn, openDb, parse, readJsonl, stamp, think, tool, toMs, usage, type Draft } from './util.js';

function headers(db: DatabaseSync, cid: string, comp: any): any[] {
  if (comp.fullConversationHeadersOnly?.length) return comp.fullConversationHeadersOnly;
  const kv = db.prepare('select value from cursorDiskKV where key = ?');
  return Array.from({ length: comp.headerLog?.chunkCount ?? 0 }, (_, i) => parse((kv.get(`composerConvHeaders:${cid}:${String(i).padStart(6, '0')}`) as any)?.value))
    .flatMap(c => Array.isArray(c) ? c : []);
}

function load(db: DatabaseSync, cid: string, upd: unknown, head: any): Session | null {
  const kv = db.prepare('select value from cursorDiskKV where key = ?');
  const row = kv.get(`composerData:${cid}`) as any;
  if (!row?.value) return null;
  const comp = parse(row.value);
  const turns: Draft[] = [];
  let cur: Draft | null = null;
  for (const h of headers(db, cid, comp)) {
    const r = kv.get(`bubbleId:${cid}:${h.bubbleId}`) as any;
    if (!r?.value) continue;
    const b = parse(r.value);
    const text = (b.text ?? '').trim();
    if (h.type === 1 && text.includes('<system_notification>')) {
      const m = /^title: (.*)$/m.exec(text);
      if (cur) cur.items.push(event(m ? `task finished · ${m[1]}` : 'task finished'));
      continue;
    }
    if (h.type === 1) { if (cur) turns.push(cur); cur = newTurn(text, h.createdAt ?? b.createdAt); continue; }
    if (!cur) continue;
    const th = b.thinking && typeof b.thinking === 'object' ? b.thinking : {};
    if (th.text?.trim()) cur.items.push(think(th.text));
    if (text) cur.items.push({ k: 'text', t: text });
    const tf = b.toolFormerData;
    if (tf) {
      const it = tool(tf.name, tf.rawArgs || tf.params || '');
      if (!it.args) {
        const ad = tf.additionalData;
        it.args = (typeof ad === 'string' ? /'status': '(\w+)'/.exec(ad)?.[1] : ad?.status) || tf.status || '';
      }
      cur.items.push(it); bump(cur, 'tool');
    }
  }
  if (cur) turns.push(cur);
  const done = finish(turns, t => chips(count(t.c.tool, 'tool call')));
  if (!done.length) return null;
  return {
    harness: 'cursor', id: cid, title: head.name, date: stamp(upd), updated: toMs(upd), machine: '',
    cwd: head.workspaceIdentifier?.uri?.path || head.trackedGitRepos?.[0]?.repoPath || '',
    models: models([comp.modelConfig?.modelName]), usage: null, turns: done,
  };
}

function ide(): Candidate[] {
  const base = process.platform === 'darwin' ? join(HOME, 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME ?? join(HOME, '.config');
  const db = openDb(join(base, 'Cursor', 'User', 'globalStorage', 'state.vscdb'));
  if (!db) return [];
  if (!db.prepare("select 1 from sqlite_master where name = 'composerHeaders'").get()) return [];
  const rows = db.prepare('select composerId, lastUpdatedAt, value from composerHeaders where isSubagent = 0 and isArchived = 0').all() as any[];
  return rows.flatMap(r => {
    const head = parse(r.value);
    if (!head.name) return [];
    return [{ harness: 'cursor' as const, id: r.composerId, updated: toMs(r.lastUpdatedAt), load: () => load(db, r.composerId, r.lastUpdatedAt, head) }];
  });
}

const query = (text: string): string =>
  /<user_query>([\s\S]*)<\/user_query>/.exec(text)?.[1] ?? text.replace(/<timestamp>[\s\S]*?<\/timestamp>/, '');

function sdkStore(dir: string): Map<string, { cwd: string; runs: any[] }> {
  const out = new Map<string, { cwd: string; runs: any[] }>();
  let stores: string[];
  try { stores = readdirSync(join(dir, 'sdk-agent-store')); } catch { return out; }
  for (const s of stores) {
    const db = openDb(join(dir, 'sdk-agent-store', s, 'index.db'));
    if (!db) continue;
    try {
      for (const a of db.prepare('select agent_id, workspace_ref from agents').all() as any[]) out.set(a.agent_id.replace(/^agent-/, ''), { cwd: a.workspace_ref, runs: [] });
      for (const r of db.prepare('select agent_id, model, usage_json from runs order by turn_number').all() as any[]) out.get(r.agent_id.replace(/^agent-/, ''))?.runs.push(r);
    } catch {} finally { db.close(); }
  }
  return out;
}

function loadTranscript(file: string, id: string, slug: string, mtime: number, sdk: () => Map<string, { cwd: string; runs: any[] }>): Session | null {
  const turns: Draft[] = [];
  let cur: Draft | null = null;
  for (const r of readJsonl(file)) {
    if (r.type === 'turn_ended') {
      if (cur && r.status !== 'success') cur.items.push(event(r.error ? `turn ${r.status} · ${r.error}` : `turn ${r.status}`));
      continue;
    }
    const content: any[] = Array.isArray(r.message?.content) ? r.message.content : [];
    if (r.role === 'user') {
      const text = content.map(c => c.text ?? '').join('\n');
      if (cur) turns.push(cur);
      cur = newTurn(query(text), /<timestamp>(.*?)<\/timestamp>/.exec(text)?.[1]);
      continue;
    }
    if (r.role !== 'assistant' || !cur) continue;
    for (const b of content) {
      if (b.type === 'text' && b.text?.trim()) cur.items.push(/^\*\*[^*\n.?!]{1,60}\*\*\n\n/.test(b.text) && b.text.endsWith('\n\n') ? think(b.text) : { k: 'text', t: b.text });
      else if (b.type === 'tool_use') { cur.items.push(tool(b.name, b.input)); bump(cur, 'tool'); }
    }
  }
  if (cur) turns.push(cur);
  const done = finish(turns, t => chips(count(t.c.tool, 'tool call')));
  if (!done.length) return null;
  const meta = sdk().get(id);
  const us = (meta?.runs ?? []).filter(r => r.usage_json).map(r => parse(r.usage_json));
  const sum = (k: string) => us.reduce((a, x) => a + (x[k] || 0), 0);
  return {
    harness: 'cursor', id, title: done[0].u.slice(0, 90), cwd: meta?.cwd || slug, date: stamp(mtime), updated: mtime, machine: '',
    models: models((meta?.runs ?? []).map(r => r.model)), turns: done,
    usage: us.length ? usage(us.length, sum('cacheReadTokens'), sum('inputTokens') - sum('cacheReadTokens'), sum('outputTokens'), sum('reasoningTokens')) : null,
  };
}

function transcripts(skip: Set<string>): Candidate[] {
  const root = join(HOME, '.cursor', 'projects');
  let projects: string[];
  try { projects = readdirSync(root); } catch { return []; }
  return projects.flatMap(p => {
    const dir = join(root, p);
    let ids: string[];
    try { ids = readdirSync(join(dir, 'agent-transcripts')); } catch { return []; }
    let store: Map<string, { cwd: string; runs: any[] }> | undefined;
    const sdk = () => store ??= sdkStore(dir);
    return ids.flatMap(e => {
      const id = e.replace(/^agent-/, ''), file = join(dir, 'agent-transcripts', e, `${e}.jsonl`);
      if (skip.has(id) || !existsSync(file)) return [];
      const mtime = statSync(file).mtimeMs;
      return [{ harness: 'cursor' as const, id, updated: mtime, load: () => loadTranscript(file, id, p, mtime, sdk) }];
    });
  });
}

export function candidates(): Candidate[] {
  const db = ide();
  return [...db, ...transcripts(new Set(db.map(c => c.id)))];
}
