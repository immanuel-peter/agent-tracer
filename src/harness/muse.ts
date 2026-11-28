import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Candidate, Session } from '../types.js';
import { HOME, bump, chips, count, finish, models, newTurn, openDb, readJsonl, stamp, think, tool, toMs, usage, type Draft } from './util.js';

function load(s: any): Session | null {
  const turns: Draft[] = [];
  let cur: Draft | null = null;
  const U = { steps: 0, cached: 0, uncached: 0, output: 0, reasoning: 0 };
  const mods: unknown[] = [];
  for (const r of readJsonl(s.session_log_path)) {
    const p = r.payload;
    if (!p || typeof p !== 'object') continue;
    const ev = p.event && typeof p.event === 'object' ? p.event : {};
    const k = ev.kind;
    if (k === 'model_completed' && ev.usage && typeof ev.usage === 'object') {
      const x = ev.usage, c = Math.max(x.cached_tokens ?? 0, x.cache_read_tokens ?? 0);
      mods.push(ev.model);
      U.steps++; U.cached += c; U.uncached += (x.input_tokens ?? 0) - c; U.output += x.output_tokens ?? 0; U.reasoning += x.reasoning_tokens ?? 0;
    }
    if (k === 'started' && ev.prompt && p.kind === 'run') { if (cur) turns.push(cur); cur = newTurn(ev.prompt, r.recorded_at); continue; }
    if (!cur) continue;
    if (k === 'assistant_message_committed' && ev.text?.trim()) cur.items.push({ k: 'text', t: ev.text });
    else if (k === 'reasoning_summary_committed' && ev.text?.trim()) cur.items.push(think(ev.text));
    else if (k === 'assistant_tool_calls_committed') for (const c of ev.tool_calls ?? []) { cur.items.push(tool(c.name, c.args ?? '')); bump(cur, 'tool'); }
    else if (k === 'automated_review_completed') bump(cur, 'judged');
  }
  if (cur) turns.push(cur);
  const done = finish(turns, t => chips(count(t.c.tool, 'tool call'), count(t.c.judged, 'auto-reviewed approval')));
  if (!done.length) return null;
  return {
    harness: 'muse', id: s.session_id, title: s.title, cwd: s.workspace_root ?? '', date: stamp(s.updated_at_us), updated: toMs(s.updated_at_us), machine: '',
    models: models(mods), usage: U.steps ? usage(U.steps, U.cached, U.uncached, U.output, U.reasoning) : null, turns: done,
  };
}

export function candidates(): Candidate[] {
  const db = openDb(join(HOME, '.local', 'share', 'muse', 'session-index.db'));
  if (!db) return [];
  const rows = db.prepare("select session_id, title, workspace_root, updated_at_us, session_log_path from sessions where title != 'New session'").all() as any[];
  db.close();
  return rows.filter(s => s.session_log_path && existsSync(s.session_log_path))
    .map(s => ({ harness: 'muse' as const, id: s.session_id, updated: toMs(s.updated_at_us), load: () => load(s) }));
}
