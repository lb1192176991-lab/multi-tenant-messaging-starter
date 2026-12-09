'use client';

import { type FormEvent, useId, useState } from 'react';
import { api } from '@/lib/client/api';
import { ago, plural, when } from '@/lib/client/format';
import { useAction, useLoad, useVisibleInterval } from '@/lib/client/hooks';
import { analyzeBody, templateNameProblem, TEMPLATE_RULES } from '@/lib/client/template-draft';
import type { CreateTemplateRequest, TemplateView } from '@/lib/client/types';
import { EMPTY_STATES, focusFirstInvalid } from '@/lib/client/guide';
import { EmptyStep, ErrorNote, Loading } from './Feedback';
import { PageHead, Section } from './Layout';
import { TemplateStatusPill } from './Pill';
import { RollButton } from './Roll';
import { ConfigGate } from './Shell';
import { TemplateText } from './TemplateText';
import { TextField } from './TextField';

const REFRESH_MS = 30_000;

export function TenantTemplates() {
  return (
    <>
      <PageHead
        eyebrow="Templates"
        title="Message templates"
        lede="A template is a message with blanks. Sent reviews it, and only an approved template can start a conversation with a customer."
      />
      <ConfigGate>{(config) => <Templates sandbox={config.sandbox} />}</ConfigGate>
    </>
  );
}

function Templates({ sandbox }: { sandbox: boolean }) {
  const list = useLoad<{ templates: TemplateView[] }>('/api/tenant/templates');
  const templates = list.data?.templates ?? [];
  useVisibleInterval(() => void list.reload(), REFRESH_MS, templates.some((template) => template.status === 'PENDING'));

  return (
    <>
      {sandbox && (
        <section className="band pad">
          <div className="notice" role="status">
            <strong>Sandbox mode does not use templates</strong>
            <span>Sent answers with sample data in sandbox mode, so no template is read or created. Turn sandbox mode off to work with real templates.</span>
          </div>
        </section>
      )}

      <Section id="templates" title="Your templates" hint="Status is read from Sent and refreshed at most once a minute.">
        {list.loading && <Loading label="Loading templates" />}
        {!list.loading && list.data === null && (
          <div className="stack">
            <ErrorNote error={list.error} />
            <div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void list.reload()}>
                Try again
              </button>
            </div>
          </div>
        )}
        {list.data && templates.length === 0 && <EmptyStep state={EMPTY_STATES.templates} />}
        {templates.length > 0 && (
          <ul className="list" aria-label="Templates">
            {templates.map((template) => (
              <TemplateRow key={template.id} template={template} />
            ))}
          </ul>
        )}
        {list.data && <ErrorNote error={list.error} />}
      </Section>

      <Section id="create-template" title="Create a template">
        <CreateTemplateForm disabled={sandbox} onCreated={() => void list.reload()} />
      </Section>
    </>
  );
}

function TemplateRow({ template }: { template: TemplateView }) {
  return (
    <li className="template">
      <div className="msg-head">
        <strong className="mono">{template.name}</strong>
        <TemplateStatusPill status={template.status} />
      </div>
      {template.body === '' ? <p className="muted">The text of this template could not be read.</p> : <TemplateText body={template.body} />}
      <p className="meta">
        <span>{template.variables.length === 0 ? 'No variables' : `${plural(template.variables.length, 'variable')}: ${template.variables.join(', ')}`}</span>
        {template.createdAt && (
          <span>
            Created <time dateTime={template.createdAt}>{when(template.createdAt)}</time> ({ago(template.createdAt)})
          </span>
        )}
      </p>
      {template.status === 'PENDING' && <p className="muted">Waiting for review. This can take time, and Sent decides when it is done.</p>}
      {template.status === 'REJECTED' && <p className="template-note">Sent rejected this template. Create a new one with different wording.</p>}
    </li>
  );
}

function CreateTemplateForm({ disabled, onCreated }: { disabled: boolean; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [bodyError, setBodyError] = useState<string | null>(null);
  const [created, setCreated] = useState<TemplateView | null>(null);
  const create = useAction();
  const bodyId = useId();

  const analysis = analyzeBody(body);
  const showProblems = body.trim() !== '' && analysis.problems.length > 0;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreated(null);
    const form = event.currentTarget;
    const nameProblem = templateNameProblem(name.trim());
    const bodyProblem = analysis.problems.length > 0 ? analysis.problems.join(' ') : null;
    setNameError(nameProblem ?? undefined);
    setBodyError(bodyProblem);
    if (nameProblem || bodyProblem) return focusFirstInvalid(form);
    const request: CreateTemplateRequest = { name: name.trim(), body };
    const attempt = await create.run(() => api<TemplateView>('/api/tenant/templates', { method: 'POST', body: request }));
    if (attempt.ok) {
      setCreated(attempt.value);
      setName('');
      setBody('');
      onCreated();
    }
  };

  return (
    <form className="form wide" noValidate onSubmit={submit} aria-label="Create a template" aria-busy={create.pending}>
      <TextField
        label="Name"
        value={name}
        onChange={setName}
        error={nameError}
        autoComplete="off"
        maxLength={40}
        placeholder="appointment_reminder"
        disabled={disabled}
        hint="Lowercase letters, digits and underscores, 3 to 40 characters, starting with a letter."
      />

      <div className="field">
        <label htmlFor={bodyId}>Message text</label>
        <textarea
          id={bodyId}
          value={body}
          disabled={disabled}
          onChange={(event) => setBody(event.target.value)}
          aria-invalid={bodyError ? true : undefined}
          aria-describedby={`${bodyId}-rules ${bodyId}-found${bodyError ? ` ${bodyId}-error` : ''}`}
          placeholder="Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it."
        />
        <div id={`${bodyId}-found`} className="detected" aria-live="polite">
          {analysis.variables.length === 0 ? (
            <span className="muted">No variables found yet. Write one like {'{{customer_name}}'}.</span>
          ) : (
            <>
              <span className="muted">{plural(analysis.variables.length, 'variable')} found:</span>
              {analysis.variables.map((variable) => (
                <mark key={variable} className="var">
                  {`{{${variable}}}`}
                </mark>
              ))}
            </>
          )}
        </div>
        {showProblems && (
          <ul className="problems" aria-label="What to fix">
            {analysis.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        {bodyError && (
          <p id={`${bodyId}-error`} className="field-error" role="alert">
            {bodyError}
          </p>
        )}
      </div>

      <div id={`${bodyId}-rules`} className="rules">
        <strong>Rules for the text</strong>
        <ul>
          {TEMPLATE_RULES.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
        <p className="muted">
          Sent reviews every template, and review can take time. This page shows the status Sent reports, so a new template starts as In review. Only Sent decides whether it is approved.
        </p>
      </div>

      <ErrorNote error={create.error} />
      <div className="form-foot">
        <span className="muted">{disabled ? 'Templates cannot be created in sandbox mode.' : `${analysis.body.length} characters`}</span>
        <RollButton type="submit" className="btn-primary" text="Submit for review" disabled={create.pending || disabled} />
      </div>

      <div role="status" aria-live="polite">
        {created && (
          <div className="notice good">
            <strong>
              {created.name} was submitted for review ({created.status === 'APPROVED' ? 'approved' : 'in review'})
            </strong>
            <span>You can send it from the Messages page once its status is Approved.</span>
          </div>
        )}
      </div>
    </form>
  );
}
