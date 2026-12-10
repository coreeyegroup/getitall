/**
 * Console login: user ID and password (the main method), or a mobile code when that method is switched on; then
 * the authenticator app (set up the first time with a QR code); then a new password if someone else chose it.
 *
 * Why it exists: staff reach the console only after proving who they are and, when the setting requires it, a second
 *   factor (DEC-29, DEC-32); the session lives in an HttpOnly cookie the page cannot read.
 * Purpose: show the login methods the API reports as on; drive /auth/password/login or /auth/otp/*, then
 *   /auth/mfa/enrol and /auth/mfa/verify, then /auth/password/change when required; then open the console.
 * Must never: keep a password, code or authenticator secret after the step that needs it, or send them anywhere but
 *   the API.
 * Dependencies: react, next/navigation, qrcode, ../../lib/api, ../../lib/ui. Consumers: people logging in.
 */
'use client';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { api, type Me } from '../../lib/api';
import { ThemeSwitch } from '../../lib/theme';
import { ErrorNote, Field, useAction } from '../../lib/ui';

type Step = 'checking' | 'password' | 'phone' | 'code' | 'enrol' | 'mfa' | 'change';
interface Methods { userId: boolean; phoneCode: boolean; email: boolean }

export default function LoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>('checking');
  const [methods, setMethods] = useState<Methods>({ userId: true, phoneCode: false, email: false });
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [next, setNext] = useState({ current: '', password: '', again: '' });
  const [enrolment, setEnrolment] = useState<{ secret: string; qr: string } | null>(null);
  const { busy, error, run, setError } = useAction();

  const firstStep = (m: Methods) => (m.userId ? 'password' : 'phone');

  /** Decides the next step from who the server says I am. */
  const proceed = async () => {
    setCode('');
    setPassword('');
    const me = await api.get<Me>('/auth/me');
    if (me.mfa.required && !me.mfa.verified) {
      if (me.mfa.enrolled) setStep('mfa'); else startEnrolment();
    } else if (me.passwordChangeRequired) {
      setStep('change');
    } else {
      router.replace('/');
    }
  };

  useEffect(() => {
    api.get<Methods>('/auth/methods').then((m) => {
      setMethods(m);
      proceed().catch(() => setStep(firstStep(m)));
    }, () => setStep('password'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function startEnrolment() {
    setStep('enrol');
    void run(async () => {
      const result = await api.post<{ secret: string; otpauthUri: string }>('/auth/mfa/enrol');
      const qr = await QRCode.toDataURL(result.otpauthUri, { margin: 1, width: 400 });
      setEnrolment({ secret: result.secret, qr });
    });
  }

  const passwordLogin = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api.post('/auth/password/login', { loginId, password, session: 'cookie' }); await proceed(); });
  };
  const requestCode = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/auth/otp/request', { phone }), () => { setCode(''); setStep('code'); });
  };
  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api.post('/auth/otp/verify', { phone, code, session: 'cookie' }); await proceed(); });
  };
  const verifyMfa = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api.post('/auth/mfa/verify', { code }); setEnrolment(null); await proceed(); });
  };
  const changePassword = (e: FormEvent) => {
    e.preventDefault();
    if (next.password !== next.again) { setError(new Error('The new passwords differ.')); return; }
    void run(async () => {
      await api.post('/auth/password/change', { currentPassword: next.current, newPassword: next.password });
      setNext({ current: '', password: '', again: '' });
      await proceed();
    });
  };
  const restart = async () => {
    await api.post('/auth/logout').catch(() => undefined);
    setError(null); setEnrolment(null); setCode(''); setPassword(''); setStep(firstStep(methods));
  };
  const digits = (value: string) => value.replace(/\D/g, '');

  return (
    <main className="centre login-page">
      <div className="card login">
        <div className="brand"><span className="mark">GI</span>GETITALL <span className="muted" style={{ fontWeight: 400, letterSpacing: 0 }}>console</span></div>
        <h1>Console login</h1>
        {step === 'checking' ? <p className="muted">Checking your session…</p> : null}

        {step === 'password' ? (
          <form onSubmit={passwordLogin}>
            <Field label="User ID"><input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={loginId} onChange={(e) => setLoginId(e.target.value)} required autoFocus /></Field>
            <Field label="Password"><input name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
            <ErrorNote error={error} />
            <button disabled={busy}>Log in</button>
            {methods.phoneCode ? <p><button type="button" className="link" onClick={() => { setError(null); setStep('phone'); }}>Use a mobile code instead</button></p> : null}
            <p className="muted">No user ID yet? An administrator sets one for you.</p>
          </form>
        ) : null}

        {step === 'phone' ? (
          <form onSubmit={requestCode}>
            <p className="muted">We send a 6-digit code to your mobile number.</p>
            <Field label="Mobile number"><input name="phone" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" required autoFocus /></Field>
            <ErrorNote error={error} />
            <button disabled={busy}>Send code</button>
            {methods.userId ? <p><button type="button" className="link" onClick={() => { setError(null); setStep('password'); }}>Use your user ID instead</button></p> : null}
          </form>
        ) : null}

        {step === 'code' ? (
          <form onSubmit={verifyCode}>
            <p className="muted">Enter the code sent to {phone}.</p>
            <Field label="Login code"><input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(digits(e.target.value))} required autoFocus /></Field>
            <ErrorNote error={error} />
            <div className="row"><button disabled={busy}>Log in</button><button type="button" className="secondary" onClick={() => { setError(null); setStep('phone'); }}>Change number</button></div>
          </form>
        ) : null}

        {step === 'enrol' ? (
          <form onSubmit={verifyMfa}>
            <p>Staff accounts need an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and others). Scan this code with the app, then enter the 6 digits it shows.</p>
            {enrolment ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="qr" src={enrolment.qr} alt="Authenticator QR code" />
                <p className="muted">Can’t scan? Enter this key in the app: <code data-testid="mfa-secret">{enrolment.secret}</code></p>
              </>
            ) : <p className="muted">Preparing…</p>}
            <Field label="Code from the app"><input name="mfa" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(digits(e.target.value))} required /></Field>
            <ErrorNote error={error} />
            <div className="row"><button disabled={busy || !enrolment}>Confirm</button><button type="button" className="secondary" onClick={restart}>Cancel</button></div>
          </form>
        ) : null}

        {step === 'mfa' ? (
          <form onSubmit={verifyMfa}>
            <p className="muted">Enter the 6-digit code from your authenticator app.</p>
            <Field label="Authenticator code"><input name="mfa" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(digits(e.target.value))} required autoFocus /></Field>
            <ErrorNote error={error} />
            <div className="row"><button disabled={busy}>Continue</button><button type="button" className="secondary" onClick={restart}>Log in as someone else</button></div>
            <p className="muted">Lost your phone? Another administrator can reset your authenticator, or on the server: bash ./getitall platform admin reset-mfa YOUR_NUMBER</p>
          </form>
        ) : null}

        {step === 'change' ? (
          <form onSubmit={changePassword}>
            <p>Your password was set by an administrator. Choose your own before you continue.</p>
            <Field label="Current password"><input type="password" autoComplete="current-password" value={next.current} onChange={(e) => setNext({ ...next, current: e.target.value })} required autoFocus /></Field>
            <Field label="New password" hint="At least 12 characters; a few words together are easy to remember"><input type="password" autoComplete="new-password" value={next.password} onChange={(e) => setNext({ ...next, password: e.target.value })} required /></Field>
            <Field label="Repeat the new password"><input type="password" autoComplete="new-password" value={next.again} onChange={(e) => setNext({ ...next, again: e.target.value })} required /></Field>
            <ErrorNote error={error} />
            <div className="row"><button disabled={busy}>Save and continue</button><button type="button" className="secondary" onClick={restart}>Cancel</button></div>
          </form>
        ) : null}
        <div className="theme-row"><ThemeSwitch /></div>
      </div>
    </main>
  );
}
