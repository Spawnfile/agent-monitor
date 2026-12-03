// "Inspector" panel: details of what is selected in the agent graph (ctx.inspect): an agent, a commit, or a
// tool run. Labels are small captions; the content (prompt, command, output) is what stands out.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { ActivityView, AgentView, CommitView, ToolState } from '../../src/shared/types';
import { primaryAttribution } from '../../src/shared/agentGraph';
import { worktreeName } from '../../src/shared/glance';
import { agentName, knownWorktree, shortAgentId, type Ctx } from '../render/ctx';
import { mountReact } from '../graph/mount';
import { activityIndex } from '../graph/activityIndex';
import { sessionOf, sessionKey } from '../graph/session';

const STATUS_TEXT: Record<AgentView['status'], string> = {
  completed: 'Done', failed: 'Failed', cancelled: 'Cancelled', unknown: 'No end recorded',
};
const STATE_TEXT: Record<ToolState, string> = { pending: 'Pending', ok: 'OK', error: 'Error', interrupted: 'Interrupted' };

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="in-field">
      <div className="in-cap">{label}</div>
      <div className="in-val">{children}</div>
    </div>
  );
}

/** Long text cut to `lines` lines with a toggle when it is longer. */
function Clamp({ text, lines = 6, mono = false }: { text: string; lines?: number; mono?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setOver(el.scrollHeight > el.clientHeight + 2);
  }, [text, open]);
  return (
    <div className="in-clamp">
      <div ref={ref} className={`in-text${mono ? ' is-mono' : ''}${open ? '' : ' is-clamped'}`} style={{ '--lines': lines } as CSSProperties}>{text}</div>
      {(over || open) && (
        <button type="button" className="in-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

function AgentLink({ ctx, k }: { ctx: Ctx; k: string }) {
  const a = ctx.agents.get(k);
  if (!a) return <span className="in-muted">Agent not in this session</span>;
  return (
    <button type="button" className="in-link" onClick={() => ctx.setInspect({ kind: 'agent', id: k })}>
      {agentName(a)}{a.agentId && ctx.prefs.fields.agentIds ? <span className="in-id"> {shortAgentId(a.agentId)}</span> : null}
    </button>
  );
}

function RunRow({ ctx, a }: { ctx: Ctx; a: ActivityView }) {
  const st = a.state ?? 'ok';
  return (
    <li>
      <button type="button" className={`in-run is-${st}`} onClick={() => ctx.setInspect({ kind: 'activity', id: a.id })} title={a.summary}>
        <span className="in-run-dot" aria-hidden="true" />
        <span className="in-run-cmd">{a.summary}</span>
        <span className="sr-only">{STATE_TEXT[st]}</span>
      </button>
    </li>
  );
}

function CommitRow({ ctx, c }: { ctx: Ctx; c: CommitView }) {
  return (
    <li>
      <button type="button" className="in-commit" onClick={() => ctx.setInspect({ kind: 'commit', id: c.sha })} title={c.subject}>
        <span className="in-sha">{c.sha.slice(0, 7)}</span>
        <span className="in-subj">{c.subject}</span>
      </button>
    </li>
  );
}

/**
 * The instruction the parent gave this agent: the full Agent prompt from the host when it has arrived, else
 * the agent's first user message (the prompt as the subagent received it), else the short description.
 */
function Instruction({ ctx, a }: { ctx: Ctx; a: AgentView }) {
  const d = a.launchActivityId ? ctx.activityDetail(a.launchActivityId) : undefined;
  const full = d?.state === 'done' ? d.command : undefined;
  const received = full ? undefined : activityIndex(ctx.store).prompt.get(a.key)?.summary;
  const text = full ?? received ?? a.description;
  if (!text) return <span className="in-muted">The launch record has no task text.</span>;
  return (
    <>
      {!full && received && a.description && <div className="in-lead">{a.description}</div>}
      <Clamp text={text} />
      {!full && d?.state === 'loading' && <div className="in-note">Loading the full prompt…</div>}
    </>
  );
}

function worktreeLabel(ctx: Ctx, path: string): string {
  const w = knownWorktree(ctx, path);
  return w ? worktreeName(w) : path;
}

function AgentInspect({ ctx, a }: { ctx: Ctx; a: AgentView }) {
  const runs = activityIndex(ctx.store).shells.get(a.key) ?? [];
  const recent = runs.slice(-15).reverse();
  const commits = ctx.model.git.commits.filter((c) => primaryAttribution(c)?.agentKey === a.key);
  const kids = ctx.model.agents.filter((x) => x.parentKey === a.key && x.key !== a.key);
  const now = ctx.store.latestByAgent.get(a.key);
  const live = a.status === 'unknown' && ctx.running === true;
  return (
    <>
      <header className="in-head">
        <div className="in-kind">{a.agentId === null ? 'Lead agent' : 'Subagent'}</div>
        <h2 className="in-title">
          {agentName(a)}
          {a.agentId && <span className="in-id"> {shortAgentId(a.agentId)}</span>}
        </h2>
        <span className={`in-pill st-${live ? 'running' : a.status}`}>{live ? 'Running' : STATUS_TEXT[a.status]}</span>
      </header>
      {a.agentId !== null && (
        <section className="in-sec">
          <div className="in-cap">Task from {a.parentKey ? <AgentLink ctx={ctx} k={a.parentKey} /> : 'its parent'}</div>
          <Instruction ctx={ctx} a={a} />
        </section>
      )}
      {now && (
        <section className="in-sec">
          <div className="in-cap">{live ? 'Doing now' : 'Last step'}</div>
          <button type="button" className={`in-now is-${now.state ?? 'ok'}`} onClick={() => ctx.setInspect({ kind: 'activity', id: now.id })}>
            <span className="in-tool">{now.tool}</span> {now.summary}
          </button>
        </section>
      )}
      <div className="in-grid">
        {a.model && <Field label="Model">{a.model}</Field>}
        {a.worktreePaths.length > 0 && <Field label="Worktree">{a.worktreePaths.map((p) => worktreeLabel(ctx, p)).join(', ')}</Field>}
        <Field label="Tool calls">{a.toolCount}{a.errorCount ? <span className="in-err"> · {a.errorCount} failed</span> : null}</Field>
      </div>
      {kids.length > 0 && (
        <section className="in-sec">
          <div className="in-cap">Subagents</div>
          <ul className="in-list">{kids.map((k) => <li key={k.key}><AgentLink ctx={ctx} k={k.key} />{k.description ? <span className="in-muted"> {k.description}</span> : null}</li>)}</ul>
        </section>
      )}
      <section className="in-sec">
        <div className="in-cap">Terminal runs{runs.length > recent.length ? `, latest ${recent.length} of ${runs.length}` : ''}</div>
        {recent.length ? <ul className="in-list">{recent.map((r) => <RunRow key={r.id} ctx={ctx} a={r} />)}</ul> : <div className="in-muted">None</div>}
      </section>
      <section className="in-sec">
        <div className="in-cap">Commits</div>
        {commits.length ? <ul className="in-list">{commits.map((c) => <CommitRow key={c.sha} ctx={ctx} c={c} />)}</ul> : <div className="in-muted">None</div>}
      </section>
    </>
  );
}

function CommitInspect({ ctx, c }: { ctx: Ctx; c: CommitView }) {
  const at = primaryAttribution(c);
  const by = at ? ctx.agents.get(at.agentKey) : undefined;
  const run = at?.activityId ? ctx.store.byId.get(at.activityId) : undefined;
  const files = ctx.commitDetail(c.sha);
  return (
    <>
      <header className="in-head">
        <div className="in-kind">Commit <span className="in-sha">{c.sha.slice(0, 12)}</span></div>
        <h2 className="in-title">{c.subject}</h2>
        {c.refs.length > 0 && <div className="in-refs">{c.refs.map((r) => <span key={r} className="in-ref">{r}</span>)}</div>}
      </header>
      <div className="in-grid">
        <Field label="Made by">
          {at ? <AgentLink ctx={ctx} k={at.agentKey} /> : <span className="in-muted">No agent of this session</span>}
          {at && at.confidence !== 'verified' && <span className="in-attn" title={at.evidence}> inferred</span>}
        </Field>
        {c.worktreeHeads.length > 0 && <Field label="Head of">{c.worktreeHeads.map((p) => worktreeLabel(ctx, p)).join(', ')}</Field>}
      </div>
      {run && (
        <section className="in-sec">
          <div className="in-cap">Committed by this run</div>
          <ul className="in-list"><RunRow ctx={ctx} a={run} /></ul>
        </section>
      )}
      {by && by.agentId !== null && (
        <section className="in-sec">
          <div className="in-cap">Task that led to this commit, from {by.parentKey ? <AgentLink ctx={ctx} k={by.parentKey} /> : 'its parent'}</div>
          <Instruction ctx={ctx} a={by} />
        </section>
      )}
      <section className="in-sec">
        <div className="in-cap">Files</div>
        {files === undefined ? <div className="in-note">Loading…</div> : <pre className="in-pre">{files}</pre>}
      </section>
    </>
  );
}

function ActivityInspect({ ctx, a }: { ctx: Ctx; a: ActivityView }) {
  const d = a.kind === 'tool' ? ctx.activityDetail(a.id) : undefined;
  const done = d?.state === 'done' ? d : undefined;
  const command = done?.command ?? a.summary;
  const st = a.state;
  const r = done?.result;
  const exit = r?.exitCode ?? a.result?.exitCode;
  const launched = a.category === 'agent' ? ctx.model.agents.find((x) => x.launchActivityId === a.id) : undefined;
  const out = (r ? [r.stdout, r.stderr].filter(Boolean).join('\n') || r.preview : a.result?.preview)?.replace(/^\s*\n/, '');
  return (
    <>
      <header className="in-head">
        <div className="in-kind">{a.category === 'shell' ? 'Terminal run' : a.tool ?? 'Message'}</div>
        {st && <span className={`in-pill st-${st === 'pending' ? 'pending' : st === 'error' ? 'failed' : st}`}>{STATE_TEXT[st]}</span>}
      </header>
      <section className="in-sec">
        <div className="in-cap">{a.category === 'agent' ? 'Prompt' : a.category === 'shell' ? 'Command' : 'Call'}</div>
        <Clamp text={command} lines={a.category === 'agent' ? 6 : 12} mono={a.category === 'shell'} />
      </section>
      <div className="in-grid">
        <Field label="Run by"><AgentLink ctx={ctx} k={a.agentKey} /></Field>
        {launched && <Field label="Started"><AgentLink ctx={ctx} k={launched.key} /></Field>}
        {a.category === 'shell' && st !== 'pending' && (
          <Field label="Exit code">
            {typeof exit === 'number' ? <span className={exit ? 'in-err' : ''}>{exit}</span> : <span className="in-muted">Not recorded</span>}
          </Field>
        )}
      </div>
      {st !== 'pending' && (
        <section className="in-sec">
          <div className="in-cap">Output{r?.truncated || r?.sourceTruncated ? ', shortened' : ''}</div>
          {done?.error ? <div className="in-err">{done.error}</div>
            : out ? <pre className={`in-pre${r?.isError ? ' is-error' : ''}`}>{out}</pre>
            : d?.state === 'loading' ? <div className="in-note">Loading…</div>
            : <div className="in-muted">No output recorded</div>}
        </section>
      )}
    </>
  );
}

/** Which session the shown node belongs to: a focus-bound Inspector may show nodes from any session. */
function SessionBar({ ctx }: { ctx: Ctx }) {
  const s = sessionOf(ctx);
  if (!s) return null;
  return (
    <div className="in-session" title={s.title}>
      {s.index > 0 && <span className="in-session-glyph" aria-hidden="true">{s.index}</span>}
      <span className="sr-only">Session{s.index > 0 ? ` ${s.index}` : ''}: </span>
      <span className="in-session-title">{s.title}</span>
      {s.running && <span className="in-session-dot" title="Running"><span className="sr-only">, running</span></span>}
    </div>
  );
}

function Inspector({ ctx }: { ctx: Ctx }) {
  const t = ctx.inspect;
  let body: ReactNode = null;
  if (t?.kind === 'agent') {
    const a = ctx.agents.get(t.id);
    if (a) body = <AgentInspect ctx={ctx} a={a} />;
  } else if (t?.kind === 'commit') {
    const c = ctx.model.git.commits.find((x) => x.sha === t.id);
    if (c) body = <CommitInspect ctx={ctx} c={c} />;
  } else if (t?.kind === 'activity') {
    const a = ctx.store.byId.get(t.id);
    if (a) body = <ActivityInspect ctx={ctx} a={a} />;
  }
  if (!body) {
    return (
      <>
        {t && <SessionBar ctx={ctx} />}
        <div className="in-empty">{t ? 'The selected item is no longer in this session.' : 'Select a node in the graph to see its details.'}</div>
      </>
    );
  }
  return (
    <>
      <SessionBar ctx={ctx} />
      <div className="in-body" key={`${sessionKey(ctx)}:${t!.kind}:${t!.id}`}>{body}</div>
    </>
  );
}

export const panel = {
  id: 'inspector',
  title: 'Inspector',
  create(el: HTMLElement, ctx: Ctx) {
    el.classList.add('inspector-panel');
    const m = mountReact(el, () => <Inspector ctx={ctx} />);
    return {
      update: m.update,
      dispose() { m.dispose(); el.classList.remove('inspector-panel'); },
    };
  },
};
