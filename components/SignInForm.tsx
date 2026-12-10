'use client';

import { type FormEvent, useState } from 'react';
import { api } from '@/lib/client/api';
import { useAction } from '@/lib/client/hooks';
import { focusFirstInvalid } from '@/lib/client/guide';
import { validateEmail } from '@/lib/client/validate';
import { ErrorNote } from './Feedback';
import { RollButton } from './Roll';
import { TextField } from './TextField';

export function SignInForm({ kind, expired = false }: { kind: 'operator' | 'tenant'; expired?: boolean }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<{ field: 'email' | 'password'; message: string } | null>(null);
  const login = useAction();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProblem(null);
    const form = event.currentTarget;
    const emailProblem = kind === 'tenant' ? validateEmail(email) : null;
    if (emailProblem) {
      setProblem({ field: 'email', message: emailProblem });
      return focusFirstInvalid(form);
    }
    if (password === '') {
      setProblem({ field: 'password', message: kind === 'operator' ? 'Enter the operator password.' : 'Enter your password.' });
      return focusFirstInvalid(form);
    }
    const result = await login.run(() =>
      kind === 'operator'
        ? api('/api/operator/login', { method: 'POST', body: { password } })
        : api('/api/tenant/login', { method: 'POST', body: { email: email.trim(), password } }),
    );
    if (result.ok) window.location.href = kind === 'operator' ? '/operator' : '/tenant';
  };

  return (
    <form className="form" noValidate onSubmit={submit} aria-busy={login.pending}>
      {expired && (
        <div className="notice" role="status">
          <strong>Your session ended</strong>
          <span>Sign in again to continue. Sessions last 12 hours.</span>
        </div>
      )}
      {kind === 'tenant' && (
        <TextField label="Email" type="email" autoComplete="username" inputMode="email" value={email} onChange={setEmail} error={problem?.field === 'email' ? problem.message : undefined} />
      )}
      <TextField
        label="Password"
        type="password"
        autoComplete="current-password"
        reveal
        value={password}
        onChange={setPassword}
        error={problem?.field === 'password' ? problem.message : undefined}
      />
      <ErrorNote error={login.error} />
      <div className="form-foot">
        <span className="muted">Sessions last 12 hours.</span>
        <RollButton type="submit" className="btn-primary" text="Sign in" disabled={login.pending} />
      </div>
    </form>
  );
}
