'use client';
import { useState, type FormEvent } from 'react'; import { post } from '@/lib/api'; import { Button, Note, Text } from '@/ui/kit';
export function LoginForm({ next }: { next: string }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); setError(''); try { await post('/v1/auth/login', { email: f.get('email'), password: f.get('password') }); location.assign(next); } catch (x) { setError((x as Error).message); setBusy(false); } };
  return <form onSubmit={submit} className="space-y-4"><Text label="Email" name="email" type="email" autoComplete="username" required autoFocus /><Text label="Password" name="password" type="password" autoComplete="current-password" required />{error && <Note tone="stop" role="alert">{error}</Note>}<Button type="submit" look="main" busy={busy} className="w-full">Sign in</Button></form>;
}
