/**
 * Support inbox: WhatsApp and Telegram conversations that the bot handed to a person, and every other open chat.
 *
 * Why it exists: the bot answers routine questions (order status, returns) but a person must take over when the
 *   customer asks, the bot fails twice, or a grievance is raised; agents need one place to see, take and answer.
 * Purpose: list conversations by queue and status with the first-response clock; show one transcript with the
 *   customer's orders; take, reply (or send the follow-up template once WhatsApp's 24-hour window has closed), add
 *   private notes, hand back to the bot and resolve.
 * Must never: show a full phone number (the API sends it masked); offer a free-text reply the channel will refuse
 *   (closed WhatsApp window: only the template button); hide that a message failed to send.
 * Dependencies: ../../lib/*. Consumers: support agents, support leads, grievance officers.
 */
'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, holds } from '../../lib/api';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Empty, ErrorNote, Field, useAction, useLoad, useQueryParam, when } from '../../lib/ui';

type Row = {
  id: string; number: string; channel: 'whatsapp' | 'telegram'; audience: string; queue: string; status: string;
  assigneeId: string | null; assigneeName: string | null; nodeId: string | null; personName: string | null; contactName: string | null;
  trust: string; lastInboundAt: string | null; firstResponseDueAt: string | null; firstResponseAt: string | null;
  grievanceAckDueAt: string | null; resolvedAt: string | null; version: number;
};
type Message = { id: string; direction: 'in' | 'out' | 'note'; author: string; authorName: string | null; kind: string; body: string | null; redactedAt: string | null; template: string | null; status: string; error: string | null; createdAt: string };
type Conversation = Row & { phoneMasked: string | null; windowOpen: boolean; orderNumber: string | null; messages: Message[]; orders: Array<{ number: string; status: string; placedAt: string }> };

const QUEUES: Record<string, string> = { '': 'All queues', customer_experience: 'Customers', partner_support: 'Partners', grievance: 'Grievances', bot: 'Bot only' };
const STATUSES: Record<string, string> = { open: 'Open', waiting_agent: 'Waiting for a person', assigned: 'Assigned', waiting_customer: 'Waiting for customer', resolved: 'Resolved' };
const CHANNEL: Record<string, string> = { whatsapp: 'WhatsApp', telegram: 'Telegram' };

export default function SupportPage() {
  return <Shell title="Support inbox"><Inbox /></Shell>;
}

function Inbox() {
  const { me } = useConsole();
  const [queue, setQueue] = useState('');
  const params = useSearchParams();
  const [status, setStatus] = useState(params.get('status') ?? 'open');
  const [mine, setMine] = useState(false);
  const [selectedId, select] = useQueryParam('id');
  const list = useLoad(
    () => api.get<{ data: Row[]; waiting: Record<string, number> }>(`/conversations?status=${status}${queue ? `&queue=${queue}` : ''}${mine ? '&mine=true' : ''}&limit=200`),
    [queue, status, mine],
  );
  const channels = useLoad(() => api.get<{ whatsapp: { connected: boolean; enabled: boolean }; telegram: { connected: boolean; enabled: boolean } }>('/conversations/status'), []);
  return (
    <>
      {channels.data ? (
        <p className="muted">
          {(['whatsapp', 'telegram'] as const).map((c) => `${CHANNEL[c]}: ${!channels.data![c].connected ? 'not connected' : channels.data![c].enabled ? 'on' : 'connected, switched off'}`).join(' · ')}
          {holds(me, 'support:channels:manage') ? <> · <a href="/support/channels/">Manage channels</a></> : null}
        </p>
      ) : null}
      <div className="split">
        <div className="card">
          <div className="toolbar">
            <select aria-label="Queue" value={queue} onChange={(e) => setQueue(e.target.value)}>
              {Object.entries(QUEUES).map(([k, v]) => <option key={k} value={k}>{v}{k && list.data?.waiting[k] ? ` (${list.data.waiting[k]} waiting)` : ''}</option>)}
            </select>
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
              {Object.entries(STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <label><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Mine</label>
            <button className="secondary" onClick={list.reload}>Refresh</button>
          </div>
          <ErrorNote error={list.error} />
          {list.data?.data.length === 0 ? <Empty>No conversations here.</Empty> : null}
          {list.data?.data.length ? (
            <div className="table-wrap"><table>
              <thead><tr><th>Chat</th><th>Customer</th><th>Status</th><th>Reply due</th></tr></thead>
              <tbody>{list.data.data.map((r) => (
                <tr key={r.id} className={r.id === selectedId ? 'clickable selected' : 'clickable'} onClick={() => select(r.id)}>
                  <td><b>{r.number}</b><div className="muted">{CHANNEL[r.channel]} · {QUEUES[r.queue] ?? r.queue}</div></td>
                  <td>{r.personName ?? r.contactName ?? 'Unknown'}<div className="muted">{r.trust}</div></td>
                  <td><Badge value={r.status} />{r.assigneeName ? <div className="muted">{r.assigneeName}</div> : null}</td>
                  <td><Due row={r} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : null}
        </div>
        <div>{selectedId ? <Detail key={selectedId} id={selectedId} onChanged={list.reload} /> : <div className="card"><Empty>Choose a conversation to open it.</Empty></div>}</div>
      </div>
    </>
  );
}

function Due({ row }: { row: Row }) {
  if (row.status === 'resolved') return <span className="muted">Resolved {when(row.resolvedAt)}</span>;
  const due = row.grievanceAckDueAt && !row.firstResponseAt ? row.grievanceAckDueAt : row.firstResponseAt ? null : row.firstResponseDueAt;
  if (!due) return <span className="muted">Answered</span>;
  const late = new Date(due) < new Date();
  return <span style={late ? { color: 'var(--bad)' } : undefined}>{late ? 'Late since ' : ''}{when(due)}</span>;
}

function Detail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { me, placeName } = useConsole();
  const conv = useLoad(() => api.get<Conversation>(`/conversations/${id}`), [id]);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const c = conv.data;
  if (conv.error) return <div className="card"><ErrorNote error={conv.error} /></div>;
  if (!c) return <div className="card"><p className="muted">Loading…</p></div>;
  const canReply = holds(me, 'support:conversations:reply');
  const canManage = holds(me, 'support:conversations:manage');
  const mineNow = c.assigneeId === me.person.id;
  const done = () => { setText(''); setNote(''); conv.reload(); onChanged(); };
  const post = (path: string, body: object) => void run(() => api.post(`/conversations/${c.id}/${path}`, body), done);
  const open = c.status !== 'resolved';
  return (
    <div className="card">
      <h2>{c.number} · {CHANNEL[c.channel]}</h2>
      <dl className="facts">
        <dt>Customer</dt><dd>{c.personName ?? c.contactName ?? 'Unknown'} ({c.trust}){c.phoneMasked ? ` · ${c.phoneMasked}` : ''}</dd>
        <dt>Queue</dt><dd>{QUEUES[c.queue] ?? c.queue} · <Badge value={c.status} /></dd>
        <dt>Place</dt><dd>{c.nodeId ? placeName(c.nodeId) : 'Not known yet'}</dd>
        <dt>Assigned to</dt><dd>{c.assigneeName ?? 'Nobody'}</dd>
        {c.orderNumber ? <><dt>About order</dt><dd>{c.orderNumber}</dd></> : null}
        {c.channel === 'whatsapp' ? <><dt>Reply window</dt><dd>{c.windowOpen ? 'Open (customer wrote in the last 24 hours)' : 'Closed: only the approved follow-up template can be sent'}</dd></> : null}
      </dl>
      {c.orders.length ? (
        <><h3>Their recent orders</h3><ul>{c.orders.map((o) => <li key={o.number}>{o.number} · {o.status} · {when(o.placedAt)}</li>)}</ul></>
      ) : null}
      <h3>Conversation</h3>
      <div className="transcript">
        {c.messages.map((m) => (
          <div key={m.id} className={`msg ${m.direction}`}>
            <div className="muted">{m.direction === 'in' ? 'Customer' : m.author === 'agent' ? m.authorName ?? 'Agent' : m.direction === 'note' ? `Note · ${m.authorName ?? ''}` : m.author === 'bot' ? (m.template === 'ai' ? 'Bot (AI)' : 'Bot') : m.author} · {when(m.createdAt)}{m.direction === 'out' ? ` · ${m.status}` : ''}</div>
            <div>{m.redactedAt ? <i>Removed after the retention period</i> : m.body}</div>
            {m.error ? <div className="error">Not delivered: {m.error}</div> : null}
          </div>
        ))}
      </div>
      <ErrorNote error={error} />
      {open && canReply ? (
        <>
          {!mineNow ? <button disabled={busy} onClick={() => post('take', { version: c.version })}>Take this conversation</button> : null}
          {c.windowOpen ? (
            <Field label="Reply to the customer"><textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} rows={3} /></Field>
          ) : null}
          <div className="actions">
            {c.windowOpen
              ? <button disabled={busy || !text.trim()} onClick={() => post('reply', { text: text.trim() })}>Send reply</button>
              : <button disabled={busy} onClick={() => post('reply', { text: 'Follow-up template', useTemplate: true })}>Send follow-up template</button>}
          </div>
          <Field label="Private note" hint="Only staff see notes"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></Field>
          <div className="actions">
            <button className="secondary" disabled={busy || !note.trim()} onClick={() => post('notes', { text: note.trim() })}>Add note</button>
            <button className="secondary" disabled={busy} onClick={() => post('hand-back', {})}>Hand back to the bot</button>
            <button disabled={busy} onClick={() => post('resolve', {})}>Resolve</button>
            {canManage && c.assigneeId ? <button className="secondary" disabled={busy} onClick={() => post('assign', { assigneeId: null, version: c.version })}>Unassign</button> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
