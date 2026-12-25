import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../components/Layout';
import { api, errorMessage } from '../lib/api';
import { Button, ErrorNote, Field } from '../components/ui';

/** Sign-in for restaurants and organizations. The account must have been approved by an administrator. */
export default function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api<{ user: { role: string } }>('/auth/login', { body: { email, password } });
      window.location.assign(r.user.role === 'restaurant' ? '/app/restaurant' : '/app/organization'); // reload so the session picks up the cookie
    } catch (err) { setError(errorMessage(err)); setBusy(false); }
  };
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
      <Logo />
      <h1 className="mt-8 text-3xl font-semibold">Sign in</h1>
      <p className="mt-2 text-sm text-forest-800/80">For restaurants and organizations. Manage your donations and pickups here. You use the phone line without signing in.</p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label="Email"><input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
        <Field label="Password"><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy || !email || !password}>{busy ? 'Checking…' : 'Sign in'}</Button>
      </form>
      <p className="mt-6 text-sm">No account yet? <Link className="underline" to="/register">Register</Link>. An administrator approves new accounts before they can sign in.</p>
      <p className="mt-2 text-xs text-forest-800/75"><Link className="underline" to="/admin/sign-in">Administrator sign-in</Link></p>
    </div>
  );
}
