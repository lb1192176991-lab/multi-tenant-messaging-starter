import { createHash } from 'node:crypto';
import SentDm from '@sentdm/sentdm';
import type { TemplateDefinition, TemplateVariableProps } from '@sentdm/sentdm/resources/templates';
import { analyzeBody, fromSentBody, sampleValue, templateNameProblem, toSentBody, tokensOf } from '../lib/client/template-draft';
import type { TemplateStatus, TemplateView } from '../lib/client/types';
import type { Config } from './config';
import { ApiError, errorMessage, explainSentError, sentRejection } from './errors';
import type { Sent, SentTemplate } from './sent';

export const TEMPLATES_TTL_MS = 60_000;
// A list item without a definition is read one by one, up to this many per list.
export const MAX_RETRIEVES = 50;
const RETRIEVE_CONCURRENCY = 5;

// Every new profile gets three system templates for the keywords HELP, OPT_IN and OPT_OUT. Tenants never see them.
export const SYSTEM_TEMPLATE = /^auto-reply/i;

export interface TemplateDraft {
  name: string;
  // The readable body, with each variable written as {{name}}.
  body: string;
  variables: string[];
}

export function parseTemplateDraft(raw: Record<string, unknown>): TemplateDraft {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const nameProblem = templateNameProblem(name);
  if (nameProblem) throw new ApiError(400, nameProblem, { code: 'invalid_template', extra: { problems: [nameProblem] } });
  if (typeof raw.body !== 'string') throw new ApiError(400, 'Write the text of the template.', { code: 'invalid_template' });
  const { body, variables, problems } = analyzeBody(raw.body);
  if (problems.length > 0) throw new ApiError(400, problems.join(' '), { code: 'invalid_template', extra: { problems } });
  return { name, body, variables };
}

// The definition Sent takes. A multiChannel body is the one form that works for every channel.
export function buildDefinition(draft: TemplateDraft): TemplateDefinition {
  return {
    definitionVersion: '1.0',
    body: {
      multiChannel: {
        type: 'text',
        template: toSentBody(draft.body, draft.variables),
        variables: draft.variables.map((name, id) => ({
          id,
          name,
          type: 'variable',
          // Sent needs an example value for the review. It takes no media fields for a text variable.
          props: { variableType: 'text', sample: sampleValue(name) } as TemplateVariableProps,
        })),
      },
    },
  };
}

export function statusOf(raw: string): TemplateStatus {
  const status = raw.trim().toUpperCase();
  return status === 'PENDING' || status === 'APPROVED' || status === 'REJECTED' ? status : 'OTHER';
}

export function toView(template: SentTemplate): TemplateView {
  const names = new Map(template.variables.map((variable) => [variable.id, variable.name]));
  const body = template.body === null ? '' : fromSentBody(template.body, names);
  return {
    id: template.id,
    name: template.name,
    status: statusOf(template.status),
    body,
    variables: body === '' ? template.variables.map((variable) => variable.name) : tokensOf(body),
    createdAt: template.createdAt,
  };
}

// Newest first, then by name.
const byNewest = (a: TemplateView, b: TemplateView) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.name.localeCompare(b.name);

export interface TemplateService {
  // The templates of the profile that a tenant may see. Cached for 60 seconds per profile.
  list(profileId: string): Promise<TemplateView[]>;
  find(profileId: string, id: string): Promise<TemplateView | undefined>;
  create(profileId: string, raw: Record<string, unknown>): Promise<TemplateView>;
  forget(profileId: string): void;
}

export interface TemplateDeps {
  sent: Sent;
  config: Pick<Config, 'sandbox'>;
  now: () => number;
}

function fail(err: unknown, action: string): never {
  const explained = explainSentError(err);
  if (!explained) console.error(`${action} failed: ${errorMessage(err)}`);
  throw new ApiError(explained?.status ?? 502, explained?.message ?? `${action} failed. Try again in a moment.`, { code: explained?.code, fix: explained?.fix });
}

export function createTemplates(deps: TemplateDeps): TemplateService {
  const { sent, config, now } = deps;
  const cache = new Map<string, { value: TemplateView[]; at: number }>();
  const inflight = new Map<string, Promise<TemplateView[]>>();

  async function load(profileId: string): Promise<TemplateView[]> {
    const api = sent.forProfile(profileId);
    let own: SentTemplate[];
    try {
      own = (await api.listTemplates()).filter((template) => template.id !== '' && !SYSTEM_TEMPLATE.test(template.name));
      const unread = own.filter((template) => template.body === null).slice(0, MAX_RETRIEVES);
      for (let start = 0; start < unread.length; start += RETRIEVE_CONCURRENCY) {
        const chunk = unread.slice(start, start + RETRIEVE_CONCURRENCY);
        const results = await Promise.allSettled(chunk.map((template) => api.retrieveTemplate(template.id)));
        results.forEach((result, index) => {
          const at = own.findIndex((template) => template.id === chunk[index]?.id);
          if (result.status === 'fulfilled' && at !== -1) own[at] = { ...result.value, id: own[at]?.id ?? result.value.id };
        });
      }
    } catch (err) {
      return fail(err, 'Reading the templates');
    }
    const value = own.map(toView).sort(byNewest);
    cache.set(profileId, { value, at: now() });
    return value;
  }

  const forget = (profileId: string) => {
    cache.delete(profileId);
    inflight.delete(profileId);
  };

  async function list(profileId: string): Promise<TemplateView[]> {
    // Sandbox answers are sample data and a sandbox profile can be local, so no template call is made.
    if (config.sandbox) return [];
    const hit = cache.get(profileId);
    if (hit && now() - hit.at < TEMPLATES_TTL_MS) return hit.value;
    const pending = inflight.get(profileId);
    if (pending) return pending;
    const run = load(profileId).finally(() => {
      if (inflight.get(profileId) === run) inflight.delete(profileId);
    });
    inflight.set(profileId, run);
    return run;
  }

  return {
    list,
    forget,

    async find(profileId, id) {
      return (await list(profileId)).find((template) => template.id === id);
    },

    async create(profileId, raw) {
      if (config.sandbox) {
        throw new ApiError(409, 'Templates cannot be created in sandbox mode.', {
          code: 'sandbox',
          fix: 'Set SENT_SANDBOX=false and restart the app to create real templates, or point it at the mock for a local trial.',
        });
      }
      const draft = parseTemplateDraft(raw);
      // The same draft sent twice gives the same key, so a retry after a lost answer does not create a second template.
      const key = `tenant-template-${profileId}-${createHash('sha256').update(`${draft.name}\n${draft.body}`).digest('hex').slice(0, 32)}`;
      let created: SentTemplate;
      try {
        created = await sent.forProfile(profileId).createTemplate({ name: draft.name, definition: buildDefinition(draft), idempotencyKey: key });
      } catch (err) {
        const rejection = sentRejection(err);
        if (rejection) throw new ApiError(400, `Sent did not accept the template. ${rejection}`, { code: 'template_rejected' });
        if (err instanceof SentDm.ConflictError) {
          throw new ApiError(409, `Sent refused the template ${draft.name} because of a conflict. A template with this name may already exist.`, {
            code: 'template_conflict',
            fix: 'Choose another name, or check the Templates page.',
          });
        }
        return fail(err, 'Creating the template');
      }
      forget(profileId);
      return { id: created.id, name: created.name || draft.name, status: created.status === '' ? 'PENDING' : statusOf(created.status), body: draft.body, variables: draft.variables, createdAt: created.createdAt };
    },
  };
}
