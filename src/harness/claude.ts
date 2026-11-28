import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Candidate, Session } from '../types.js';
import { HOME, bump, chips, count, event, finish, models, newTurn, readJsonl, stamp, think, tool, toMs, usage, type Draft } from './util.js';

function load(file: string): Session | null {
  let title: string | null = null, ai: string | null = null, cwd = '', last = '';
  const turns: Draft[] = [];
  let cur: Draft | null = null;
  const reqs = new Map<string, Draft>();
  const msgs = new Map<string, any>();
  const mods: unknown[] = [];
  for (const r of readJsonl(file)) {
    const t = r.type;
    if (t === 'assistant' && !r.isSidechain && r.message?.usage) {
      msgs.set(r.message.id ?? r.requestId, r.message.usage);
      mods.push(r.message.model);
    }
    if (t === 'custom-title') title = r.customTitle || title;
    if (t === 'ai-title') ai = r.aiTitle || ai;
    cwd ||= r.cwd ?? '';
    last = r.timestamp || last;
    if (r.isSidechain || r.isMeta) continue;
    if (t === 'user') {
      let c = r.message?.content;
      if (typeof c !== 'string') continue;
      if (c.startsWith('<local-command') || c.startsWith('<system-reminder>')) continue;
      if (r.origin?.kind === 'task-notification' || c.startsWith('<task-notification>')) {
        const m = /<summary>([\s\S]*?)<\/summary>/.exec(c);
        if (cur) cur.items.push(event(m ? m[1].trim() : 'background task finished'));
        continue;
      }
      const m = /<command-name>(.*?)<\/command-name>/.exec(c);
      if (m) c = `${m[1]} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(c)?.[1] ?? ''}`;
      if (cur) turns.push(cur);
      cur = newTurn(c, r.timestamp);
      continue;
    }
    if (t === 'assistant' && cur) {
      if (!reqs.has(r.requestId)) { reqs.set(r.requestId, cur); bump(cur, 'step'); }
      bump(cur, 'tok', r.message?.usage?.output_tokens ?? 0);
      for (const b of r.message?.content ?? []) {
        if (b.type === 'text' && b.text?.trim()) cur.items.push({ k: 'text', t: b.text });
        else if (b.type === 'thinking' && b.thinking?.trim()) cur.items.push(think(b.thinking));
        else if (b.type === 'tool_use') { cur.items.push(tool(b.name, b.input)); bump(cur, 'tool'); }
      }
    }
  }
  if (cur) turns.push(cur);
  const done = finish(turns, t => chips(count(t.c.step, 'step'), count(t.c.tool, 'tool call'), count(t.c.tok, 'output token')));
  if (!done.length) return null;
  const first = done.find(t => !t.u.startsWith('/'))?.u ?? done[0].u;
  const us = [...msgs.values()];
  const sum = (f: (x: any) => number) => us.reduce((a, x) => a + (f(x) || 0), 0);
  return {
    harness: 'cc', id: basename(file, '.jsonl'), title: title || ai || first.slice(0, 90), cwd, date: stamp(last), updated: toMs(last),
    machine: '', models: models(mods), turns: done,
    usage: usage(us.length, sum(x => x.cache_read_input_tokens), sum(x => (x.input_tokens || 0) + (x.cache_creation_input_tokens || 0)), sum(x => x.output_tokens)),
  };
}

export function candidates(): Candidate[] {
  const out: Candidate[] = [];
  for (const root of ['.claude', '.claude-tm']) {
    const dir = join(HOME, root, 'projects');
    let projects: string[];
    try { projects = readdirSync(dir); } catch { continue; }
    for (const p of projects) {
      let files: string[];
      try { files = readdirSync(join(dir, p)); } catch { continue; }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue;
        const file = join(dir, p, f);
        out.push({ harness: 'cc', id: basename(f, '.jsonl'), updated: statSync(file).mtimeMs, load: () => load(file) });
      }
    }
  }
  return out;
}
