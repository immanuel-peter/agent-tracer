import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Candidate, Session } from '../types.js';
import { HOME, bump, chips, count, event, finish, models, newTurn, openDb, parse, stamp, think, tool, toMs, usage, type Draft } from './util.js';

const SKILL = /Base directory for this skill: (\S+)\n[\s\S]*?base directory\.\n+/;

function load(db: DatabaseSync, s: any): Session | null {
  const parts = new Map<string, any[]>();
  for (const r of db.prepare('select message_id, data from session_part where session_id = ? order by message_id, ordinal').all(s.id) as any[]) {
    if (!parts.has(r.message_id)) parts.set(r.message_id, []);
    parts.get(r.message_id)!.push(parse(r.data));
  }
  const turns: Draft[] = [];
  let cur: Draft | null = null;
  const U = { steps: 0, cached: 0, uncached: 0, output: 0, reasoning: 0, cost: 0 };
  const mods: unknown[] = [];
  for (const r of db.prepare('select id, type, data from session_message where session_id = ? order by seq').all(s.id) as any[]) {
    const d = parse(r.data);
    if (r.type === 'compaction') { if (cur) cur.items.push(event('context compacted')); continue; }
    if (r.type === 'user') {
      let txt: string = d.text ?? '';
      if (!txt.trim()) continue;
      const m = SKILL.exec(txt);
      if (m) txt = `/${m[1].split('/').pop()} ${txt.slice(m.index + m[0].length)}`;
      if (cur) turns.push(cur);
      cur = newTurn(txt, d.time?.created);
      continue;
    }
    if (r.type !== 'assistant') continue;
    const tk = d.tokens ?? {}, ca = tk.cache ?? {};
    mods.push(d.model?.id);
    U.steps++; U.cached += ca.read ?? 0; U.uncached += (tk.input ?? 0) + (ca.write ?? 0);
    U.output += (tk.output ?? 0) + (tk.reasoning ?? 0); U.reasoning += tk.reasoning ?? 0; U.cost += d.cost ?? 0;
    if (!cur) continue;
    bump(cur, 'step'); bump(cur, 'cost', (d.cost ?? 0) * 1e4);
    const content = d.content?.length ? d.content : parts.get(r.id) ?? [];
    for (const p of content) {
      if (p.type === 'text' && p.text?.trim()) cur.items.push({ k: 'text', t: p.text });
      else if (p.type === 'reasoning' && p.text?.trim()) cur.items.push(think(p.text));
      else if (p.type === 'tool') { cur.items.push(tool(p.name, p.state?.input ?? '')); bump(cur, 'tool'); }
    }
  }
  if (cur) turns.push(cur);
  const done = finish(turns, t => chips(count(t.c.step, 'step'), count(t.c.tool, 'tool call'), t.c.cost ? `$${(t.c.cost / 1e4).toFixed(2)}` : null));
  if (!done.length) return null;
  return {
    harness: 'opencode', id: s.id, title: s.title, cwd: s.directory, date: stamp(s.time_updated), updated: toMs(s.time_updated), machine: '',
    models: models(mods), usage: usage(U.steps, U.cached, U.uncached, U.output, U.reasoning, U.cost || null), turns: done,
  };
}

export function candidates(): Candidate[] {
  const db = openDb(join(process.env.XDG_DATA_HOME ?? join(HOME, '.local', 'share'), 'opencode', 'opencode.db'));
  if (!db) return [];
  const has = db.prepare("select 1 from sqlite_master where name = 'session_v2'").get();
  if (!has) return [];
  const rows = db.prepare('select id, title, directory, time_updated from session_v2 where parent_id is null').all() as any[];
  return rows.map(s => ({ harness: 'opencode' as const, id: s.id, updated: toMs(s.time_updated), load: () => load(db, s) }));
}
