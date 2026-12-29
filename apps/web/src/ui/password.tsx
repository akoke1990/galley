'use client';
import { useState } from 'react'; import { post } from '@/lib/api'; import { Button, Modal, Text, useAction, useToast } from './kit';
/** Two boxes that have to agree. Says so only once both have been filled in. */
export function NewPassword({ value, again, onValue, onAgain }: { value: string; again: string; onValue: (v: string) => void; onAgain: (v: string) => void }) {
  return <><Text label="New password" type="password" autoComplete="new-password" minLength={12} maxLength={200} required hint="At least 12 characters. A few unrelated words work well." value={value} onChange={(e) => onValue(e.target.value)} /><Text label="New password again" type="password" autoComplete="new-password" required value={again} onChange={(e) => onAgain(e.target.value)} {...(again && value !== again ? { error: 'These do not match yet.' } : {})} /></>;
}
export function ChangePassword({ open, onClose }: { open: boolean; onClose: () => void }) { return <Modal open={open} onClose={onClose} title="Change password"><Body onClose={onClose} /></Modal>; }
function Body({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState(''), [value, setValue] = useState(''), [again, setAgain] = useState(''), { busy, run } = useAction(), toast = useToast();
  return <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run('p', async () => { await post('/v1/me/password', { current, password: value }); toast('Password changed. You are signed out everywhere else.', 'go'); onClose(); }); }}><Text label="Current password" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /><NewPassword value={value} again={again} onValue={setValue} onAgain={setAgain} /><p className="text-sm text-soft">This signs you out on every other device.</p><Button type="submit" look="main" busy={busy === 'p'} disabled={!current || value.length < 12 || value !== again}>Change password</Button></form>;
}
