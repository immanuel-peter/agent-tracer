import type { Candidate, Harness } from '../types.js';
import * as cc from './claude.js';
import * as codex from './codex.js';
import * as cursor from './cursor.js';
import * as grok from './grok.js';
import * as muse from './muse.js';
import * as opencode from './opencode.js';

const SOURCES: Record<Harness, () => Candidate[]> = {
  cc: cc.candidates,
  codex: codex.candidates,
  grok: grok.candidates,
  opencode: opencode.candidates,
  cursor: cursor.candidates,
  muse: muse.candidates,
};

export function discover(harnesses: Harness[], warn: (msg: string) => void): Candidate[] {
  return harnesses.flatMap(h => {
    try { return SOURCES[h](); } catch (e) { warn(`${h}: ${(e as Error).message}`); return []; }
  });
}
