'use client';

import { type FormEvent, useState } from 'react';
import { api } from '@/lib/client/api';
import { focusFirstInvalid } from '@/lib/client/guide';
import { useAction } from '@/lib/client/hooks';
import { MIN_PASSWORD, validNewPassword } from '@/lib/client/validate';
import { ErrorNote } from './Feedback';
import { RollButton } from './Roll';
import { TextField } from './TextField';

interface Problems {
  current?: string;
  next?: string;
  confirm?: string;
}

export function PasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [done, setDone] = useState(false);
  const change = useAction();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setDone(false);
    const found: Problems = {};
    if (current === '') found.current = 'Enter your current password.';
    const weak = validNewPassword(next);
    if (weak) found.next = weak;
    else if (next === current) found.next = 'Choose a password that differs from the current one.';
    if (confirm !== next) found.confirm = 'The passwords do not match.';
    setProblems(found);
    if (Object.keys(found).length > 0) return focusFirstInvalid(form);
    const result = await change.run(() => api('/api/tenant/password', { method: 'POST', body: { current, next } }));
    if (result.ok) {
      setDone(true);
      setCurrent('');
      setNext('');
      setConfirm('');
    }
  };

  return (
    <form className="form" noValidate onSubmit={submit} aria-label="Change password" aria-busy={change.pending}>
      <TextField label="Current password" type="password" autoComplete="current-password" reveal value={current} onChange={setCurrent} error={problems.current} />
      <TextField label="New password" type="password" autoComplete="new-password" reveal value={next} onChange={setNext} error={problems.next} hint={`At least ${MIN_PASSWORD} characters.`} />
      <TextField label="Repeat the new password" type="password" autoComplete="new-password" reveal value={confirm} onChange={setConfirm} error={problems.confirm} />
      <ErrorNote error={change.error} />
      <div role="status">
        {done && (
          <div className="notice good">
            <strong>Password changed</strong>
            <span>Use the new password the next time you sign in.</span>
          </div>
        )}
      </div>
      <div>
        <RollButton type="submit" className="btn-primary" text="Change password" disabled={change.pending} />
      </div>
    </form>
  );
}
