/**
 * Console login: mobile number, one-time code, then the authenticator app (set it up the first time).
 *
 * Why it exists: staff reach the console only after a phone code and, when the setting requires it, a second factor
 *   from an authenticator app (DEC-29); the session lives in an HttpOnly cookie the page cannot read.
 * Purpose: drive /auth/otp/request → /auth/otp/verify (session: cookie) → /auth/mfa/enrol (first time, with a QR
 *   code) → /auth/mfa/verify, then open the console.
 * Must never: keep the code, the authenticator secret or a token after the step that needs it, or send them anywhere
 *   but the API.
 * Dependencies: react, next/navigation, qrcode, ../../lib/api, ../../lib/ui. Consumers: people logging in.
 */
'use client';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { api, Problem, type Me } from '../../lib/api';
import { ErrorNote, Field, useAction } from '../../lib/ui';

type Step = 'checking' | 'phone' | 'code' | 'enrol' | 'mfa';
interface Verified { person: { id: string; name: string }; mfa: { required: boolean; enrolled: boolean } }

export default function LoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>('checking');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [enrolment, setEnrolment] = useState<{ secret: string; qr: string } | null>(null);
  const { busy, error, run, setError } = useAction();

  const home = () => router.replace('/');
  const afterLogin = (mfa: { required: boolean; enrolled: boolean; verified?: boolean }) => {
    setCode('');
    if (!mfa.required || mfa.verified) home();
    else if (mfa.enrolled) setStep('mfa');
    else startEnrolment();
  };

  useEffect(() => {
    api.get<Me>('/auth/me').then((me) => afterLogin(me.mfa), () => setStep('phone'));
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

  const requestCode = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/auth/otp/request', { phone }), () => { setCode(''); setStep('code'); });
  };
  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post<Verified>('/auth/otp/verify', { phone, code, session: 'cookie' }), (result) => afterLogin(result.mfa));
  };
  const verifyMfa = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api.post('/auth/mfa/verify', { code }), () => { setEnrolment(null); home(); });
  };
  const restart = async () => {
    await api.post('/auth/logout').catch(() => undefined);
    setError(null); setEnrolment(null); setCode(''); setStep('phone');
  };

  return (
    <main className="centre">
      <div className="card login">
        <div className="brand">GETITALL</div>
        <h1>Console login</h1>
        {step === 'checking' ? <p className="muted">Checking your session…</p> : null}

        {step === 'phone' ? (
          <form onSubmit={requestCode}>
            <p className="muted">We send a 6-digit code to your mobile number.</p>
            <Field label="Mobile number"><input name="phone" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" required autoFocus /></Field>
            <ErrorNote error={error} />
            <button disabled={busy}>Send code</button>
          </form>
        ) : null}

        {step === 'code' ? (
          <form onSubmit={verifyCode}>
            <p className="muted">Enter the code sent to {phone}.</p>
            <Field label="Login code" hint="No SMS provider set up yet? On the server run: bash ./getitall platform admin login-code YOUR_NUMBER">
              <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
            </Field>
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
            <Field label="Code from the app"><input name="mfa" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required /></Field>
            <ErrorNote error={error} />
            <div className="row"><button disabled={busy || !enrolment}>Confirm</button><button type="button" className="secondary" onClick={restart}>Cancel</button></div>
          </form>
        ) : null}

        {step === 'mfa' ? (
          <form onSubmit={verifyMfa}>
            <p className="muted">Enter the 6-digit code from your authenticator app.</p>
            <Field label="Authenticator code"><input name="mfa" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus /></Field>
            <ErrorNote error={error} />
            {error instanceof Problem && error.status === 401 ? <p className="muted">Your session ended. Start again.</p> : null}
            <div className="row"><button disabled={busy}>Continue</button><button type="button" className="secondary" onClick={restart}>Use another number</button></div>
            <p className="muted">Lost your phone? Another administrator can reset your authenticator, or on the server: bash ./getitall platform admin reset-mfa YOUR_NUMBER</p>
          </form>
        ) : null}
      </div>
    </main>
  );
}
