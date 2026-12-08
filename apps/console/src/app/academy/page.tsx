/**
 * Academy: training modules and short tests per skill, taking a test, and who holds which skill.
 *
 * Why it exists: a service needs people who hold its skills; passing the academy test (or a trainer's grant for a
 *   recognised certificate) is how a technician gets one (Phase 2 specification, "Partner workspace").
 * Purpose: everyone signed in sees the courses, reads modules and takes tests (marked on the server); trainers write
 *   modules and tests, grant and revoke skills; readers see who holds what.
 * Must never: hold or show a test's right answers to someone taking it (the API leaves them out), or decide permissions.
 * Dependencies: ../../lib/*. Consumers: partners' technicians and professionals, trainers, onboarding officers.
 */
'use client';
import { useState, type FormEvent } from 'react';
import { api, holds, query } from '../../lib/api';
import { PersonPicker } from '../../lib/pricing';
import { Shell, useConsole } from '../../lib/shell';
import { Badge, Dialog, Empty, ErrorNote, Field, useAction, useLoad, when } from '../../lib/ui';

interface Module { id: string; skillId: string; title: string; body: string; videoUrl: string | null; version: number }
interface TestSummary { id: string; skillId: string; title: string; questionCount: number; passMarkPct: number; version: number }
interface Skill { id: string; code: string; name: string; description: string; modules: Module[]; tests: TestSummary[] }
interface Question { text: string; options: string[]; answer?: number }
interface TestDetail { id: string; skillId: string; skillName: string; title: string; questions: Question[]; passMarkPct: number; status: string; version: number }
interface Grant { id: string; personId: string; personName: string; skillCode: string; skillName: string; source: string; note: string | null; expiresOn: string | null; expired: boolean; grantedAt: string }
interface Attempt { id: string; title: string; scorePct: number; passed: boolean; createdAt: string }

export default function AcademyPage() {
  return <Shell title="Academy"><Academy /></Shell>;
}

function Academy() {
  const { me } = useConsole();
  const trainer = holds(me, 'academy:manage');
  const reader = holds(me, 'academy:read');
  const courses = useLoad(() => api.get<{ data: Skill[] }>('/academy').then((r) => r.data), []);
  const mine = useLoad(() => (me ? api.get<{ data: Grant[]; attempts: Attempt[] }>(`/academy/holders${query({ personId: me.person.id })}`) : Promise.resolve(null)), [me?.person.id]);
  const [reading, setReading] = useState<Module | null>(null);
  const [taking, setTaking] = useState<string | null>(null);
  const [writing, setWriting] = useState<null | { kind: 'module' | 'test'; skillId: string }>(null);
  const [granting, setGranting] = useState(false);
  return (
    <>
      <div className="card">
        <h2>My skills</h2>
        <ErrorNote error={mine.error} />
        {mine.data ? (mine.data.data.length === 0 ? <Empty>You hold no skills yet. Read a module and take its test below.</Empty> : (
          <p>{mine.data.data.map((g) => <span key={g.id} style={{ marginRight: 8 }}><Badge value={g.expired ? 'expired' : 'active'} /> {g.skillName}{g.expiresOn ? ` (until ${g.expiresOn})` : ''}</span>)}</p>
        )) : null}
        {mine.data?.attempts.length ? <p className="muted">Last attempts: {mine.data.attempts.slice(0, 5).map((a) => `${a.title} ${a.scorePct}% ${a.passed ? 'passed' : 'not passed'}`).join(' · ')}</p> : null}
      </div>
      <div className="card">
        <div className="toolbar"><h2 style={{ margin: 0, flex: 1 }}>Courses by skill</h2>{trainer ? <button onClick={() => setGranting(true)}>Grant a skill</button> : null}</div>
        <ErrorNote error={courses.error} />
        {courses.data ? (courses.data.length === 0 ? <Empty>No skills yet. Add skills under Brands and skills.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Skill</th><th>Modules</th><th>Tests</th>{trainer ? <th /> : null}</tr></thead>
            <tbody>{courses.data.map((s) => (
              <tr key={s.id}>
                <td><b>{s.name}</b><div className="muted mono">{s.code}</div></td>
                <td>{s.modules.length ? s.modules.map((m) => <div key={m.id}><button className="link" onClick={() => setReading(m)}>{m.title}</button></div>) : <span className="muted">—</span>}</td>
                <td>{s.tests.length ? s.tests.map((t) => <div key={t.id}><button className="link" onClick={() => setTaking(t.id)}>{t.title}</button> <span className="muted">{t.questionCount} questions, pass {t.passMarkPct}%</span></div>) : <span className="muted">—</span>}</td>
                {trainer ? <td><div className="actions"><button className="secondary" onClick={() => setWriting({ kind: 'module', skillId: s.id })}>Add module</button><button className="secondary" onClick={() => setWriting({ kind: 'test', skillId: s.id })}>Add test</button></div></td> : null}
              </tr>
            ))}</tbody>
          </table></div>
        )) : <p className="muted">Loading…</p>}
      </div>
      {reader ? <Holders /> : null}
      <Dialog title={reading?.title ?? 'Module'} open={!!reading} onClose={() => setReading(null)}>
        {reading ? <div><p style={{ whiteSpace: 'pre-wrap' }}>{reading.body || 'No text.'}</p>{reading.videoUrl ? <p><a href={reading.videoUrl} target="_blank" rel="noopener noreferrer">Watch the video</a></p> : null}</div> : null}
      </Dialog>
      <Dialog title="Take the test" open={!!taking} onClose={() => setTaking(null)}>
        {taking ? <TakeTest id={taking} onDone={() => { mine.reload(); }} /> : null}
      </Dialog>
      <Dialog title={writing?.kind === 'test' ? 'New test' : 'New module'} open={!!writing} onClose={() => setWriting(null)}>
        {writing?.kind === 'module' ? <ModuleForm skillId={writing.skillId} onDone={() => { setWriting(null); courses.reload(); }} /> : null}
        {writing?.kind === 'test' ? <TestForm skillId={writing.skillId} onDone={() => { setWriting(null); courses.reload(); }} /> : null}
      </Dialog>
      <Dialog title="Grant a skill" open={granting} onClose={() => setGranting(false)}>
        {granting && courses.data ? <GrantForm skills={courses.data} onDone={() => setGranting(false)} /> : null}
      </Dialog>
    </>
  );
}

function TakeTest({ id, onDone }: { id: string; onDone: () => void }) {
  const test = useLoad(() => api.get<TestDetail>(`/academy/tests/${id}`), [id]);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [result, setResult] = useState<{ scorePct: number; passMarkPct: number; passed: boolean; skillGranted: string | null } | null>(null);
  const action = useAction();
  const t = test.data;
  if (test.error) return <ErrorNote error={test.error} />;
  if (!t) return <p className="muted">Loading…</p>;
  if (result) return (
    <div>
      <p><b>{result.passed ? 'Passed' : 'Not passed'}</b>: {result.scorePct}% (pass mark {result.passMarkPct}%).</p>
      {result.skillGranted ? <p>You now hold the skill {result.skillGranted}.</p> : null}
    </div>
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(() => api.post<typeof result>(`/academy/tests/${id}/attempt`, { answers: t.questions.map((_q, i) => answers[i] ?? -1) }), (r) => { setResult(r); onDone(); });
  };
  return (
    <form onSubmit={submit}>
      <p className="muted">{t.skillName} · {t.questions.length} questions · pass mark {t.passMarkPct}%</p>
      {t.questions.map((q, i) => (
        <fieldset key={i} style={{ marginBottom: 12 }}>
          <legend>{i + 1}. {q.text}</legend>
          {q.options.map((o, j) => (
            <label key={j} style={{ display: 'block' }}><input type="radio" name={`q${i}`} checked={answers[i] === j} onChange={() => setAnswers({ ...answers, [i]: j })} /> {o}</label>
          ))}
        </fieldset>
      ))}
      <ErrorNote error={action.error} />
      <button disabled={action.busy || Object.keys(answers).length < t.questions.length}>Submit answers</button>
    </form>
  );
}

function ModuleForm({ skillId, onDone }: { skillId: string; onDone: () => void }) {
  const [form, setForm] = useState({ title: '', body: '', videoUrl: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => api.post('/academy/modules', { skillId, title: form.title, body: form.body, ...(form.videoUrl ? { videoUrl: form.videoUrl } : {}) }), onDone); };
  return (
    <form onSubmit={submit}>
      <Field label="Title"><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required minLength={2} maxLength={200} /></Field>
      <Field label="Lesson"><textarea rows={8} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
      <Field label="Video link (optional)" hint="Starts with https://"><input type="url" value={form.videoUrl} onChange={(e) => setForm({ ...form, videoUrl: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy}>Add module</button>
    </form>
  );
}

function TestForm({ skillId, onDone }: { skillId: string; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [passMarkPct, setPass] = useState(80);
  const [questions, setQuestions] = useState<Array<{ text: string; options: string; answer: number }>>([{ text: '', options: '', answer: 0 }]);
  const { busy, error, run } = useAction();
  const set = (i: number, change: Partial<{ text: string; options: string; answer: number }>) => setQuestions(questions.map((q, j) => (j === i ? { ...q, ...change } : q)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/academy/tests', { skillId, title, passMarkPct, questions: questions.map((q) => ({ text: q.text, options: q.options.split('\n').map((o) => o.trim()).filter(Boolean), answer: q.answer })) }), onDone);
  };
  return (
    <form onSubmit={submit}>
      <div className="row">
        <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} required minLength={2} maxLength={200} /></Field>
        <Field label="Pass mark (%)"><input type="number" min={1} max={100} value={passMarkPct} onChange={(e) => setPass(Number(e.target.value))} /></Field>
      </div>
      {questions.map((q, i) => (
        <fieldset key={i} style={{ marginBottom: 12 }}>
          <legend>Question {i + 1}</legend>
          <Field label="Question"><input value={q.text} onChange={(e) => set(i, { text: e.target.value })} required /></Field>
          <Field label="Options" hint="One per line, 2 to 8"><textarea rows={3} value={q.options} onChange={(e) => set(i, { options: e.target.value })} required /></Field>
          <Field label="Right answer (option number)"><input type="number" min={1} max={8} value={q.answer + 1} onChange={(e) => set(i, { answer: Number(e.target.value) - 1 })} /></Field>
        </fieldset>
      ))}
      <div className="actions"><button type="button" className="secondary" onClick={() => setQuestions([...questions, { text: '', options: '', answer: 0 }])}>Add a question</button></div>
      <ErrorNote error={error} />
      <button disabled={busy}>Create test</button>
    </form>
  );
}

function GrantForm({ skills, onDone }: { skills: Skill[]; onDone: () => void }) {
  const [personId, setPersonId] = useState<string | null>(null);
  const [form, setForm] = useState({ skillId: skills[0]?.id ?? '', note: '', expiresOn: '' });
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => api.post('/academy/grants', { personId, skillId: form.skillId, note: form.note, ...(form.expiresOn ? { expiresOn: form.expiresOn } : {}) }), onDone); };
  return (
    <form onSubmit={submit}>
      <PersonPicker value={personId} onChange={setPersonId} />
      <Field label="Skill"><select value={form.skillId} onChange={(e) => setForm({ ...form, skillId: e.target.value })}>{skills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <Field label="Why" hint="For example the certificate seen"><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} required minLength={3} maxLength={1000} /></Field>
      <Field label="Valid until (optional)"><input type="date" value={form.expiresOn} onChange={(e) => setForm({ ...form, expiresOn: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <button disabled={busy || !personId}>Grant</button>
    </form>
  );
}

function Holders() {
  const { me } = useConsole();
  const trainer = holds(me, 'academy:manage');
  const holders = useLoad(() => api.get<{ data: Grant[] }>('/academy/holders').then((r) => r.data), []);
  const action = useAction();
  const revoke = (g: Grant) => {
    const reason = window.prompt(`Why is ${g.skillName} revoked from ${g.personName}?`);
    if (reason) void action.run(() => api.post(`/academy/grants/${g.id}/revoke`, { reason }), holders.reload);
  };
  return (
    <div className="card">
      <h2>Who holds which skill</h2>
      <ErrorNote error={holders.error ?? action.error} />
      {holders.data ? (holders.data.length === 0 ? <Empty>No one holds a skill yet.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Person</th><th>Skill</th><th>How</th><th>Until</th><th>Since</th>{trainer ? <th /> : null}</tr></thead>
          <tbody>{holders.data.map((g) => (
            <tr key={g.id}><td>{g.personName}</td><td>{g.skillName}</td><td>{g.source === 'test' ? 'passed the test' : `granted: ${g.note ?? ''}`}</td>
              <td>{g.expiresOn ? <>{g.expiresOn} {g.expired ? <Badge value="expired" /> : null}</> : '—'}</td><td>{when(g.grantedAt)}</td>
              {trainer ? <td><button className="link" onClick={() => revoke(g)}>Revoke</button></td> : null}</tr>
          ))}</tbody>
        </table></div>
      )) : <p className="muted">Loading…</p>}
    </div>
  );
}
