import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import type { Item, Turn, Usage } from '../types.js';

export const HOME = homedir();
export type Json = any;

export function trunc(v: unknown, n: number): string {
  const s = (typeof v === 'string' ? v : JSON.stringify(v) ?? '').trim();
  return s.length <= n ? s : `${s.slice(0, n)}\n… (${s.length - n} more chars)`;
}

const KEYS = ['command', 'cmd', 'file_path', 'path', 'filePath', 'targetFile', 'relativeWorkspacePath', 'pattern',
  'globPattern', 'query', 'url', 'skill', 'toolName', 'title', 'description', 'prompt', 'name'];
const IGNORE = new Set(['toolCallId', 'id', 'server', 'variant', 'backend']);

export function argsOf(x: unknown): string {
  if (typeof x === 'string') {
    try { x = JSON.parse(x); } catch { return trunc(x, 400); }
  }
  if (x && typeof x === 'object' && !Array.isArray(x)) {
    const o = x as Record<string, unknown>;
    if (o.args && typeof o.args === 'object' && !Array.isArray(o.args)) return argsOf(o.args);
    for (const k of KEYS) if (typeof o[k] === 'string' && (o[k] as string).trim()) return trunc(o[k], 400);
    for (const [k, v] of Object.entries(o)) if (!IGNORE.has(k) && typeof v === 'string' && v.trim()) return trunc(v, 400);
    x = Object.fromEntries(Object.entries(o).filter(([k]) => !IGNORE.has(k)));
    return Object.keys(x as object).length ? trunc(x, 400) : '';
  }
  return x === null || x === undefined || x === '' ? '' : trunc(x, 400);
}

export const tool = (name: unknown, args: unknown): Item & { k: 'tool' } =>
  ({ k: 'tool', name: (typeof name === 'string' && name) || 'tool', args: argsOf(args) });
export const event = (t: string): Item => ({ k: 'event', t });
export const think = (t: string): Item => ({ k: 'think', t: trunc(t, 5000) });

export function toMs(v: unknown): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number' || typeof v === 'bigint') {
    const n = Number(v);
    return n > 1e14 ? n / 1e3 : n > 1e11 ? n : n * 1e3;
  }
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? 0 : t;
}

export function stamp(v: unknown): string {
  const ms = toMs(v);
  if (!ms) return '';
  const d = new Date(ms), p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const count = (c: number, w: string) => (c ? `${c.toLocaleString('en-US')} ${w}${c === 1 ? '' : 's'}` : null);
export const chips = (...a: (string | null)[]) => a.filter(Boolean).join(' · ');

export const usage = (steps: number, cached: number, uncached: number, output: number, reasoning = 0, cost: number | null = null): Usage =>
  ({ steps, cached, uncached, output, reasoning, cost });

export function models(xs: unknown[]): string[] {
  const c = new Map<string, number>();
  for (const x of xs) if (typeof x === 'string' && x && x !== '<synthetic>') c.set(x, (c.get(x) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1]).map(([m]) => m);
}

export interface Draft {
  u: string;
  ts: string;
  items: Item[];
  c: Record<string, number>;
}

export const newTurn = (u: string, ts: unknown): Draft => ({ u: u.trim(), ts: stamp(ts), items: [], c: {} });
export const bump = (t: Draft, k: string, by = 1) => { t.c[k] = (t.c[k] ?? 0) + by; };

export function finish(turns: Draft[], stat: (t: Draft) => string): Turn[] {
  return turns.filter(t => t.items.some(i => i.k === 'text')).map(t => ({ u: t.u, ts: t.ts, items: t.items, stats: stat(t) }));
}

export function readJsonl(file: string): Json[] {
  const out: Json[] = [];
  const raw = readFileSync(file);
  for (const line of (file.endsWith('.zst') ? zstdDecompressSync(raw) : raw).toString('utf8').split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}

export function readJson(file: string): Json | null {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

export function openDb(file: string): DatabaseSync | null {
  if (!existsSync(file)) return null;
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    db.prepare('select 1 from sqlite_master limit 1').get();
    return db;
  } catch {
    const dir = mkdtempSync(join(tmpdir(), 'agent-tracer-'));
    const copy = join(dir, 'db.sqlite');
    copyFileSync(file, copy);
    for (const ext of ['-wal', '-shm']) if (existsSync(file + ext)) copyFileSync(file + ext, copy + ext);
    return new DatabaseSync(copy, { readOnly: true });
  }
}

export const parse = (s: unknown): Json => {
  try { return JSON.parse(String(s)); } catch { return {}; }
};
