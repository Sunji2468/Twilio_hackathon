import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../components/Layout';
import { api, errorMessage } from '../lib/api';
import { Button, ErrorNote, Field } from '../components/ui';

/** Administrator sign-in for the deployed site. Dashboards for other roles are shown in the local demo only. */
export default function AdminSignIn() {
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api('/auth/login', { body: { passcode } });
      window.location.assign('/app/admin'); // reload so the session picks up the new cookie
    } catch (err) { setError(errorMessage(err)); setBusy(false); }
  };
  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
      <Logo />
      <h1 className="mt-8 text-3xl font-semibold">Administrator sign-in</h1>
      <p className="mt-2 text-sm text-forest-800/80">For the RescueRelay team. Restaurants and organizations register on the site and then use the phone line.</p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label="Passcode"><input className="input" type="password" autoComplete="current-password" value={passcode} onChange={(e) => setPasscode(e.target.value)} required /></Field>
        <ErrorNote message={error} />
        <Button type="submit" disabled={busy || !passcode}>{busy ? 'Checking…' : 'Sign in'}</Button>
      </form>
      <Link to="/" className="btn-secondary mt-6 self-start">Back to home</Link>
    </div>
  );
}

