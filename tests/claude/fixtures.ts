// Synthetic records in the VERIFIED raw shape (docs/VALIDATION.md C7, C8, C10, C12). No real log content.
import type { SourceOp } from '../../src/monitor/contracts';

export const SID = '11111111-2222-3333-4444-555555555555';
export const CWD = '/work/repo';
let n = 0;
let clock = Date.parse('2026-12-01T10:00:00.000Z');

export function resetIds(): void {
  n = 0;
  clock = Date.parse('2026-12-01T10:00:00.000Z');
}

interface Base { agentId?: string; uuid?: string; ts?: string; cwd?: string; parentUuid?: string | null }

function base(type: string, o: Base): Record<string, unknown> {
  clock += 1000;
  const r: Record<string, unknown> = {
    type,
    uuid: o.uuid ?? `u-${++n}`,
    parentUuid: o.parentUuid ?? null,
    timestamp: o.ts ?? new Date(clock).toISOString(),
    sessionId: SID,
    cwd: o.cwd ?? CWD,
    gitBranch: 'main',
    version: '2.1.322',
    isSidechain: !!o.agentId,
  };
  if (o.agentId) r.agentId = o.agentId;
  return r;
}

export function toolUse(id: string, name: string, input: Record<string, unknown>, o: Base = {}): Record<string, unknown> {
  return { ...base('assistant', o), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } };
}

export function assistantText(text: string, o: Base = {}): Record<string, unknown> {
  return {
    ...base('assistant', o),
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret thoughts' }, { type: 'text', text }] },
  };
}

export function userPrompt(text: string, o: Base & { isMeta?: boolean } = {}): Record<string, unknown> {
  const r = { ...base('user', o), message: { role: 'user', content: text } } as Record<string, unknown>;
  if (o.isMeta) r.isMeta = true;
  return r;
}

export function toolResult(
  toolUseId: string,
  content: unknown,
  o: Base & { isError?: boolean; toolUseResult?: unknown } = {},
): Record<string, unknown> {
  const block: Record<string, unknown> = { type: 'tool_result', tool_use_id: toolUseId, content };
  if (o.isError) block.is_error = true;
  const r: Record<string, unknown> = { ...base('user', o), message: { role: 'user', content: [block] } };
  if (o.toolUseResult !== undefined) r.toolUseResult = o.toolUseResult;
  return r;
}

export function jsonl(...recs: unknown[]): string {
  return recs.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
}

export function chunk(text: string, agentId: string | null = null): SourceOp {
  return { kind: 'chunk', file: { sessionId: SID, agentId }, chunk: text };
}

export function meta(agentId: string, m: Record<string, unknown>): SourceOp {
  return { kind: 'meta', file: { sessionId: SID, agentId }, meta: m };
}
