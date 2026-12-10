'use client';

import { type FormEvent, useState } from 'react';
import { api } from '@/lib/client/api';
import { plural } from '@/lib/client/format';
import { focusFirstInvalid } from '@/lib/client/guide';
import { useAction } from '@/lib/client/hooks';
import { E164, formatPhone, normalizePhone } from '@/lib/client/phone';
import { valueProblem } from '@/lib/client/template-draft';
import type { ContactView, PublicConfig, SendRequest, SendResult, TemplateView } from '@/lib/client/types';
import { validateText } from '@/lib/client/validate';
import { ErrorNote } from './Feedback';
import { RollButton } from './Roll';
import { TemplateText } from './TemplateText';
import { TextField } from './TextField';

export interface TemplatesState {
  items: TemplateView[];
  loading: boolean;
  error: unknown;
}

interface Props {
  config: PublicConfig;
  contacts: ContactView[];
  templates: TemplatesState;
  onSent: () => void;
}

type Mode = 'template' | 'text';

const label = (variable: string) => `${variable.charAt(0).toUpperCase()}${variable.slice(1).replace(/_/g, ' ')}`;

export function SendForm({ config, contacts, templates, onSent }: Props) {
  const [mode, setMode] = useState<Mode>('template');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [phones, setPhones] = useState<string[]>([]);
  const [entry, setEntry] = useState('');
  const [entryError, setEntryError] = useState<string | undefined>();
  const [text, setText] = useState('');
  const [textError, setTextError] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [valueErrors, setValueErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);
  const send = useAction();

  const known = new Set(contacts.map((contact) => contact.id));
  const chosen = [...selected].filter((id) => known.has(id));
  const total = chosen.length + phones.length;
  const over = text.length > config.maxTextLength;

  // Only approved templates can be sent, so only those are offered.
  const approved = templates.items.filter((template) => template.status === 'APPROVED');
  const waiting = templates.items.filter((template) => template.status === 'PENDING').length;
  const template = approved.find((item) => item.id === templateId) ?? approved[0];
  const cannotSend = mode === 'template' && !template;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const addPhone = () => {
    const phone = normalizePhone(entry, config.defaultCountryCode);
    if (!E164.test(phone)) return setEntryError('Enter a full phone number, for example +1 555 010 0123.');
    setEntryError(undefined);
    const contact = contacts.find((item) => item.phone === phone);
    if (contact) setSelected((prev) => new Set(prev).add(contact.id));
    else setPhones((prev) => (prev.includes(phone) ? prev : [...prev, phone]));
    setEntry('');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setResult(null);
    let content: Pick<SendRequest, 'text' | 'templateId' | 'parameters'> | null = null;
    setTextError(null);
    setValueErrors({});

    if (mode === 'text') {
      const problem = validateText(text, config.maxTextLength);
      setTextError(problem);
      if (!problem) content = { text };
    } else if (template) {
      const problems: Record<string, string> = {};
      for (const name of template.variables) {
        const problem = valueProblem(label(name), values[name] ?? '');
        if (problem) problems[name] = problem;
      }
      setValueErrors(problems);
      if (Object.keys(problems).length === 0) {
        content = { templateId: template.id, parameters: Object.fromEntries(template.variables.map((name) => [name, (values[name] ?? '').trim()])) };
      }
    }

    const recipients = total === 0 ? 'Choose at least one recipient.' : total > config.maxRecipients ? `Send to at most ${config.maxRecipients} recipients at once.` : null;
    setFormError(recipients);
    if (!content || recipients) return focusFirstInvalid(form);
    const body: SendRequest = { ...content, ...(chosen.length > 0 && { contactIds: chosen }), ...(phones.length > 0 && { phones }) };
    const attempt = await send.run(() => api<SendResult>('/api/tenant/messages', { method: 'POST', body }));
    if (attempt.ok) {
      setResult(attempt.value);
      setText('');
      setValues({});
      setSelected(new Set());
      setPhones([]);
      onSent();
    }
  };

  return (
    <form className="form wide" noValidate onSubmit={submit} aria-labelledby="send-title" aria-busy={send.pending}>
      <h2 id="send-title">Send a text</h2>

      <fieldset>
        <legend>Recipients</legend>
        {contacts.length === 0 ? (
          <p className="muted" style={{ marginTop: 8 }}>
            No contacts yet. Add one, or enter a phone number below.
          </p>
        ) : (
          <div className="chips scroll" style={{ marginTop: 10 }}>
            {contacts.map((contact) => (
              <button key={contact.id} type="button" className="chip" aria-pressed={selected.has(contact.id)} onClick={() => toggle(contact.id)}>
                {contact.name}
              </button>
            ))}
          </div>
        )}
        {phones.length > 0 && (
          <ul className="chips" style={{ marginTop: 10, padding: 0, listStyle: 'none' }} aria-label="Phone numbers added by hand">
            {phones.map((phone) => (
              <li key={phone}>
                <button type="button" className="chip free" aria-label={`Remove ${formatPhone(phone)}`} onClick={() => setPhones((prev) => prev.filter((item) => item !== phone))}>
                  {formatPhone(phone)} <span aria-hidden="true">{'\u00d7'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="inline-form">
        <TextField
          label="Add a phone number"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          value={entry}
          onChange={setEntry}
          error={entryError}
          hint={`Numbers without a + start with ${config.defaultCountryCode}.`}
        />
        <button type="button" className="btn btn-ghost" style={{ marginTop: 26 }} onClick={addPhone}>
          Add number
        </button>
      </div>

      <fieldset>
        <legend>Type of message</legend>
        <div className="options two">
          <label className="option">
            <input type="radio" name="send-mode" checked={mode === 'template'} onChange={() => setMode('template')} />
            <strong>Template</strong>
            <span>An approved template can start a conversation with any customer.</span>
          </label>
          <label className="option">
            <input type="radio" name="send-mode" checked={mode === 'text'} onChange={() => setMode('text')} />
            <strong>Free text</strong>
            <span>Works only after the contact has replied.</span>
          </label>
        </div>
      </fieldset>

      {mode === 'template' ? (
        <TemplatePart templates={templates} approved={approved} waiting={waiting} template={template} values={values} errors={valueErrors} onTemplate={setTemplateId} onValue={(name, value) => setValues((prev) => ({ ...prev, [name]: value }))} />
      ) : (
        <>
          <div className="notice" role="note">
            <strong>Free text is blocked unless the contact has replied</strong>
            <span>Sent accepts the text, then blocks it with CONVERSATION_TEMPLATE_REQUIRED if there is no open conversation. Use a template for a first message.</span>
          </div>
          <div className="field">
            <label htmlFor="send-text">Message</label>
            <textarea
              id="send-text"
              value={text}
              onChange={(event) => setText(event.target.value)}
              aria-invalid={textError ? true : undefined}
              aria-describedby={`send-count${textError ? ' send-text-error' : ''}`}
            />
            <span id="send-count" className={`counter ${over ? 'over' : ''}`.trim()}>
              {text.length} of {config.maxTextLength} characters
            </span>
            {textError && (
              <p id="send-text-error" className="field-error" role="alert">
                {textError}
              </p>
            )}
          </div>
        </>
      )}

      {formError && (
        <p className="field-error" role="alert">
          {formError}
        </p>
      )}
      <ErrorNote error={send.error} />

      <div className="form-foot">
        <span className="muted" role="status">
          {total === 0 ? 'No recipients chosen.' : plural(total, 'recipient')}
        </span>
        <RollButton type="submit" className="btn-primary" text="Send" disabled={send.pending || cannotSend} />
      </div>

      <div role="status" aria-live="polite">
        {result && <SendSummary result={result} />}
      </div>
    </form>
  );
}

interface TemplatePartProps {
  templates: TemplatesState;
  approved: TemplateView[];
  waiting: number;
  template: TemplateView | undefined;
  values: Record<string, string>;
  errors: Record<string, string>;
  onTemplate: (id: string) => void;
  onValue: (name: string, value: string) => void;
}

function TemplatePart({ templates, approved, waiting, template, values, errors, onTemplate, onValue }: TemplatePartProps) {
  if (templates.loading) {
    return (
      <p className="muted" role="status">
        Loading templates
      </p>
    );
  }
  if (!template) {
    return (
      <div className="stack">
        <ErrorNote error={templates.error} />
        <div className="notice" role="status">
          <strong>No approved template yet</strong>
          <span>
            {waiting > 0 ? `${plural(waiting, 'template')} waiting for review. ` : 'Create a template and wait for Sent to approve it. '}
            Free text only works after the contact has replied. <a href="/tenant/templates">Open Templates</a>.
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      <div className="field">
        <label htmlFor="send-template">Template</label>
        <select id="send-template" value={template.id} onChange={(event) => onTemplate(event.target.value)}>
          {approved.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </div>
      {template.variables.map((name) => (
        <TextField key={`${template.id}-${name}`} label={label(name)} value={values[name] ?? ''} onChange={(value) => onValue(name, value)} error={errors[name]} autoComplete="off" maxLength={200} hint={`Fills {{${name}}}`} />
      ))}
      <div className="preview">
        <span className="eyebrow">Preview</span>
        <TemplateText body={template.body} values={values} />
      </div>
    </div>
  );
}

function SendSummary({ result }: { result: SendResult }) {
  const failed = result.messages.filter((message) => message.status === 'failed');
  return (
    <div className={`notice ${failed.length > 0 ? '' : 'good'}`.trim()}>
      <strong>{plural(result.accepted, 'message')} accepted</strong>
      {failed.length > 0 && <span>{plural(failed.length, 'message')} failed right away. The log below shows the reason and the fix.</span>}
      {result.skipped.map((item) => (
        <span key={item.phone}>
          Skipped {formatPhone(item.phone)}: {item.reason}
        </span>
      ))}
    </div>
  );
}
