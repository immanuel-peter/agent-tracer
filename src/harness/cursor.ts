import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Candidate, Session } from '../types.js';
import { HOME, bump, chips, count, event, finish, models, newTurn, openDb, parse, stamp, think, tool, toMs, type Draft } from './util.js';

function load(db: DatabaseSync, cid: string, upd: unknown, head: any): Session | null {
  const kv = db.prepare('select value from cursorDiskKV where key = ?');
  const row = kv.get(`composerData:${cid}`) as any;
  if (!row?.value) return null;
  const comp = parse(row.value);
  const turns: Draft[] = [];
  let cur: Draft | null = null;
  for (const h of comp.fullConversationHeadersOnly ?? []) {
    const r = kv.get(`bubbleId:${cid}:${h.bubbleId}`) as any;
    if (!r?.value) continue;
    const b = parse(r.value);
    const text = (b.text ?? '').trim();
    if (h.type === 1 && text.includes('<system_notification>')) {
      const m = /^title: (.*)$/m.exec(text);
      if (cur) cur.items.push(event(m ? `task finished · ${m[1]}` : 'task finished'));
      continue;
    }
    if (h.type === 1) { if (cur) turns.push(cur); cur = newTurn(text, null); continue; }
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

export function candidates(): Candidate[] {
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
