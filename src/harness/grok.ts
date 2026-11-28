import { readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Candidate, Session } from '../types.js';
import { HOME, argsOf, bump, chips, count, finish, models, newTurn, readJson, readJsonl, stamp, think, tool, toMs, usage, type Draft } from './util.js';

type Ev = [kind: string, value: any, ts: unknown];

function load(dir: string): Session | null {
  const sm = readJson(join(dir, 'summary.json'));
  if (!sm) return null;
  const events: Ev[] = [];
  let cur: string | null = null, buf: string[] = [], ts: unknown = null;
  const flush = () => { if (cur) events.push([cur, buf.join(''), ts]); cur = null; buf = []; };
  for (const r of readJsonl(join(dir, 'updates.jsonl'))) {
    const u = r.params?.update ?? {}, st = u.sessionUpdate;
    if (st === 'user_message_chunk' || st === 'agent_message_chunk' || st === 'agent_thought_chunk') {
      const txt = typeof u.content === 'object' && u.content ? u.content.text ?? '' : '';
      if (st === 'user_message_chunk' && txt.trimStart().startsWith('<')) continue;
      if (cur === st) buf.push(txt);
      else { flush(); cur = st; buf = [txt]; ts = r.timestamp; }
      continue;
    }
    flush();
    if (st === 'tool_call' || st === 'tool_call_update' || st === 'hook_execution') events.push([st, u, r.timestamp]);
  }
  flush();

  const turns: Draft[] = [];
  let T: Draft | null = null;
  const calls = new Map<string, ReturnType<typeof tool>>();
  for (const [kind, v, t] of events) {
    if (kind === 'user_message_chunk') { if (T) turns.push(T); T = newTurn(v, t); continue; }
    if (!T) continue;
    if (kind === 'agent_message_chunk' && v.trim()) T.items.push({ k: 'text', t: v });
    else if (kind === 'agent_thought_chunk' && v.trim()) T.items.push(think(v));
    else if (kind === 'hook_execution') bump(T, 'hook');
    else if (kind === 'tool_call' && !calls.has(v.toolCallId)) {
      const ri = Object.fromEntries(Object.entries(v.rawInput ?? {}).filter(([k]) => k !== 'variant' && k !== 'backend'));
      const it = tool(v.title || v.kind, Object.keys(ri).length ? ri : '');
      calls.set(v.toolCallId, it); T.items.push(it); bump(T, 'tool');
    } else if (kind === 'tool_call_update' && calls.has(v.toolCallId)) {
      const it = calls.get(v.toolCallId)!;
      if (v.title) it.name = v.title;
      const ro = v.rawOutput;
      if (ro && typeof ro.action === 'object' && ro.action && !it.args) it.args = argsOf(ro.action);
    }
  }
  if (T) turns.push(T);
  const done = finish(turns, t => chips(count(t.c.tool, 'tool call'), count(t.c.hook, 'hook run')));
  if (!done.length) return null;

  let u = null, ms = models([sm.current_model_id]);
  const g = readJson(join(dir, 'usage.json'))?.session;
  if (g) {
    const mu = Object.entries(g.modelUsage ?? {}).flatMap(([k, x]: [string, any]) => Array(x.modelCalls || 1).fill(k));
    ms = models(mu).length ? models(mu) : ms;
    u = usage(g.modelCalls ?? 0, g.cachedReadTokens ?? 0, (g.inputTokens ?? 0) - (g.cachedReadTokens ?? 0), g.outputTokens ?? 0,
      g.reasoningTokens ?? 0, g.costUsdTicks ? g.costUsdTicks / 1e10 : null);
  }
  return {
    harness: 'grok', id: basename(dir), title: sm.session_summary || done[0].u.slice(0, 90), cwd: sm.info?.cwd ?? '',
    date: stamp(sm.updated_at), updated: toMs(sm.updated_at), machine: '', models: ms, usage: u, turns: done,
  };
}

export function candidates(): Candidate[] {
  const root = join(HOME, '.grok', 'sessions');
  const out: Candidate[] = [];
  let groups: string[];
  try { groups = readdirSync(root); } catch { return out; }
  for (const g of groups) {
    let ids: string[];
    try { ids = readdirSync(join(root, g)); } catch { continue; }
    for (const id of ids) {
      const f = join(root, g, id, 'updates.jsonl');
      try { out.push({ harness: 'grok', id, updated: statSync(f).mtimeMs, load: () => load(dirname(f)) }); } catch {}
    }
  }
  return out;
}
