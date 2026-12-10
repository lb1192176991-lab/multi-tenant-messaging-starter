'use client';

import { useRef, useState } from 'react';
import { copyText } from '@/lib/client/guide';
import { RollButton } from './Roll';

export function CopyBox({ value, label }: { value: string; label: string }) {
  const [message, setMessage] = useState('');

  const code = useRef<HTMLElement>(null);

  const copy = async () => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    const result = await copyText(clipboard ? (text) => clipboard.writeText(text) : undefined, value);
    setMessage(result.message);
    // When the clipboard is blocked, select the text so Ctrl+C or Cmd+C works at once.
    if (!result.ok && code.current) window.getSelection()?.selectAllChildren(code.current);
  };

  return (
    <div>
      <div className="copybox">
        <span className="sr-only">{label}</span>
        <code ref={code}>{value}</code>
        <RollButton className="btn-primary btn-sm" text="Copy" onClick={copy} />
      </div>
      <p className="muted" role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );
}

export function OneTimePassword({ email, password }: { email: string | null; password: string }) {
  return (
    <div className="stack">
      <div className="notice" role="status">
        <strong>Shown once</strong>
        <span>
          This password is not stored and cannot be shown again. Copy it now and pass it to {email ?? 'the owner'} over a private channel. If it is lost, reset it
          from the tenant page.
        </span>
      </div>
      <CopyBox value={password} label={`One time password${email ? ` for ${email}` : ''}`} />
    </div>
  );
}
