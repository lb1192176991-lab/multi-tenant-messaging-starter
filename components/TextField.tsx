'use client';

import { type HTMLInputTypeAttribute, type Ref, useId, useState } from 'react';

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string | undefined;
  hint?: string;
  type?: HTMLInputTypeAttribute;
  autoComplete?: string;
  inputMode?: 'text' | 'tel' | 'email';
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  reveal?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

export function TextField({ label, value, onChange, onBlur, error, hint, type = 'text', autoComplete, inputMode, maxLength, placeholder, disabled, reveal = false, inputRef }: Props) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;

  const input = (
    <input
      id={id}
      ref={inputRef}
      type={reveal && shown ? 'text' : type}
      value={value}
      autoComplete={autoComplete}
      inputMode={inputMode}
      maxLength={maxLength}
      placeholder={placeholder}
      disabled={disabled}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy}
      spellCheck={false}
      autoCapitalize="off"
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
    />
  );

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {reveal ? (
        <span className="password-field">
          {input}
          <button type="button" className="reveal" aria-pressed={shown} aria-label={`Show ${label.toLowerCase()}`} onClick={() => setShown((v) => !v)}>
            {shown ? 'Hide' : 'Show'}
          </button>
        </span>
      ) : (
        input
      )}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
      {error && (
        <p id={`${id}-error`} className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
