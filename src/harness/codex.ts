import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Candidate, Session } from '../types.js';
import { HOME, bump, chips, count, finish, models, newTurn, openDb, readJsonl, stamp, think, tool, toMs, usage, type Draft } from './util.js';

function load(id: string, title: string, cwd: string, updated: unknown, path: string): Session | null {
  const turns: Draft[] = [];
  let cur: Draft | null = null, steps = 0, tot: any = null;
  const mods: unknown[] = [];
  for (const r of readJsonl(path)) {
    const p = r.payload ?? {}, pt = p.type;
    if (pt === 'token_count' && p.info) { steps++; tot = p.info.total_token_usage; }
    if (r.type === 'turn_context') mods.push(p.model);
    if (r.type === 'event_msg' && pt === 'task_started') {
      if (cur) turns.push(cur);
      cur = newTurn('', r.timestamp);
      continue;
    }
    if (r.type !== 'response_item' || !cur) continue;
    const text = () => (p.content ?? []).map((b: any) => b?.text ?? '').join('\n');
    if (pt === 'message' && p.role === 'user') {
      let m = text();
      if (m.includes('## My request:')) m = m.split('## My request:').slice(1).join('## My request:');
      if (m.trim() && !m.trimStart().startsWith('<') && !m.trimStart().startsWith('# AGENTS.md')) cur.u = m.trim();
    } else if (pt === 'message' && p.role === 'assistant') {
      const t = text().replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g, '');
      if (t.trim()) cur.items.push({ k: 'text', t });
    } else if (pt === 'reasoning') {
      const s = (p.summary ?? []).map((x: any) => x.text ?? '').join('\n\n');
      if (s.trim()) cur.items.push(think(s));
      bump(cur, 'reason');
    } else if (pt === 'function_call' || pt === 'custom_tool_call') {
      cur.items.push(tool(p.name, p.arguments ?? p.input)); bump(cur, 'tool');
    } else if (pt === 'web_search_call') {
      cur.items.push(tool('web_search', p.action?.query ?? '')); bump(cur, 'tool');
    }
  }
  if (cur) turns.push(cur);
  const done = finish(turns, t => chips(count(t.c.tool, 'tool call'), count(t.c.reason, 'reasoning item')));
  if (!done.length) return null;
  return {
    harness: 'codex', id, title: title || done[0].u.slice(0, 90), cwd, date: stamp(updated), updated: toMs(updated), machine: '', models: models(mods),
    usage: tot ? usage(steps, tot.cached_input_tokens, tot.input_tokens - tot.cached_input_tokens, tot.output_tokens, tot.reasoning_output_tokens ?? 0) : null,
    turns: done,
  };
}

export function candidates(): Candidate[] {
  const db = openDb(join(HOME, '.codex', 'state_5.sqlite'));
  if (!db) return [];
  const names = new Map<string, string>();
  const index = join(HOME, '.codex', 'session_index.jsonl');
  if (existsSync(index)) for (const l of readFileSync(index, 'utf8').split('\n')) {
    try { const d = JSON.parse(l); names.set(d.id, d.thread_name); } catch {}
  }
  const rows = db.prepare("select id, title, cwd, updated_at, rollout_path from threads where source in ('cli','vscode','exec')").all() as any[];
  db.close();
  return rows.flatMap(r => {
    const path = [r.rollout_path, `${r.rollout_path}.zst`].find(p => r.rollout_path && existsSync(p));
    return path ? [{ harness: 'codex' as const, id: r.id, updated: toMs(r.updated_at), load: () => load(r.id, names.get(r.id) || r.title, r.cwd, r.updated_at, path) }] : [];
  });
}
