import { createHmac } from 'node:crypto';
import { afterEach } from 'node:test';
import SentDm from '@sentdm/sentdm';
import type { ChannelsState } from '@sentdm/sentdm/resources/channels/channels';
import { type Api, createApi } from '../src/api';
import { type Config, loadConfig } from '../src/config';
import { fromSentBody, findVariables, toSentBody } from '../lib/client/template-draft';
import type { CreatedProfile, CreateProfileInput, CreateTemplateInput, OrganizationApi, OrganizationWebhook, ProfileApi, Sent, SendInput, SentTemplate } from '../src/sent';
import type { Store } from '../src/store';
import { openTestStore } from './store-open';

// biome-ignore lint/suspicious/noExplicitAny: test responses are untyped JSON
export type Body = any;

export const OPERATOR_PASSWORD = 'operator-password-1';
export const ORG_KEY = 'test-org-key-not-a-real-secret';
export const SESSION_SECRET = 'test-session-secret-0123456789-abcdefghij';
export const WEBHOOK_KEY = Buffer.from('test-signing-key-0123456789');
export const WEBHOOK_SECRET = `whsec_${WEBHOOK_KEY.toString('base64')}`;
export const START = Date.parse('2026-03-10T12:00:00.000Z');
export const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;

export const baseEnv = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  SENT_DM_API_KEY: ORG_KEY,
  SENT_DM_WEBHOOK_SECRET: WEBHOOK_SECRET,
  OPERATOR_PASSWORD: OPERATOR_PASSWORD,
  SESSION_SECRET,
  DATABASE_PATH: ':memory:',
  ...overrides,
});

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => undefined);
});

// A Sent error as the SDK raises it, so `explainSentError` sees the real class.
export function sentError(status: number, code: string, message: string, details?: Record<string, string[]>): Error {
  return SentDm.APIError.generate(status, { error: { code, message, ...(details && { details }) }, meta: { request_id: 'req_test_1' } }, undefined, new Headers());
}

export const connectionError = () => new SentDm.APIConnectionError({ message: 'connection refused' });

export type SentMethod = 'createProfile' | 'deleteProfile' | 'getProfile' | 'listProfiles' | 'send' | 'retrieveMessage' | 'channels' | 'me' | 'organizationChannels' | 'listWebhooks' | 'listTemplates' | 'retrieveTemplate' | 'createTemplate';

export interface RecordedCall {
  method: SentMethod;
  scope: 'organization' | 'profile';
  // The x-profile-id header the call would carry. Null for organization calls.
  profileId: string | null;
  idempotencyKey: string | null;
  input: unknown;
}

export interface Gate {
  // Resolves when a call has reached the gate.
  entered: Promise<void>;
  release(): void;
}

// A Sent double that records every call, can fail on demand and can hold a call on a promise.
export class FakeSent implements Sent {
  calls: RecordedCall[] = [];
  // Every profile of the organization. The app creates some, others exist before a tenant links them (see seedProfile).
  profiles = new Map<string, { name: string; deleted: boolean; shortName: string | null; status: string; usSender: string | null }>();
  channelStates = new Map<string, ChannelsState>();
  defaultChannels: ChannelsState = activeUsChannels();
  prices = new Map<string, number | null>();
  // The templates of each profile, as Sent holds them. A profile starts with the three system templates.
  templateLists = new Map<string, SentTemplate[]>();
  // The status a template gets when it is created, which is PENDING at Sent.
  newTemplateStatus = 'PENDING';
  // When set, a list answers without the body of each template, so the app has to retrieve them one by one.
  listWithoutBodies = false;
  // When set, a template send is accepted without the rendered text, so the app has to render it itself.
  sendWithoutBody = false;
  profileComplete = true;
  // What the organization level reads answer. The defaults are an organization that is fully set up for the harness address.
  organizationName: string | null = 'Northwind Messaging';
  organizationState: ChannelsState = readyOrganizationChannels();
  webhooks: OrganizationWebhook[] = [{ url: 'http://localhost/webhooks/sent', eventTypes: ['message'], inheritable: true, active: true }];
  private failures = new Map<SentMethod, unknown[]>();
  private always = new Map<SentMethod, unknown>();
  private sendFailures = new Map<string, unknown>();
  private gates = new Map<SentMethod, Promise<void>>();
  private idempotent = new Map<string, unknown>();
  private counters = { profile: 0, message: 0, template: 0 };

  organization: OrganizationApi = {
    createProfile: (input) =>
      this.run('createProfile', 'organization', null, input.idempotencyKey, input, async () => {
        const known = this.idempotent.get(input.idempotencyKey) as CreatedProfile | undefined;
        if (known) return known;
        const created = { profileId: `prof-${++this.counters.profile}`, complete: this.profileComplete };
        this.profiles.set(created.profileId, { name: input.name, deleted: false, shortName: input.shortName, status: 'NO_SENDER', usSender: null });
        this.idempotent.set(input.idempotencyKey, created);
        return created;
      }),
    deleteProfile: (profileId) =>
      this.run('deleteProfile', 'organization', null, null, { profileId }, async () => {
        const profile = this.profiles.get(profileId);
        if (profile) profile.deleted = true;
      }),
    getProfile: (profileId) =>
      this.run('getProfile', 'organization', null, null, { profileId }, async () => {
        const profile = this.profiles.get(profileId);
        return profile && !profile.deleted ? { id: profileId, name: profile.name } : null;
      }),
    listProfiles: () =>
      this.run('listProfiles', 'organization', null, null, {}, async () =>
        [...this.profiles]
          .filter(([, profile]) => !profile.deleted)
          .map(([id, profile]) => ({ id, name: profile.name, shortName: profile.shortName, status: profile.status, usSender: profile.usSender })),
      ),
    me: () => this.run('me', 'organization', null, null, {}, async () => ({ name: this.organizationName })),
    channels: () => this.run('organizationChannels', 'organization', null, null, {}, async () => this.organizationState),
    listWebhooks: () => this.run('listWebhooks', 'organization', null, null, {}, async () => this.webhooks.map((webhook) => ({ ...webhook, eventTypes: [...webhook.eventTypes] }))),
  };

  forProfile(profileId: string): ProfileApi {
    return {
      profileId,
      send: (input: SendInput) =>
        this.run('send', 'profile', profileId, input.idempotencyKey, input, async () => {
          const failure = this.sendFailures.get(input.to);
          if (failure) throw failure;
          const known = this.idempotent.get(input.idempotencyKey) as { messageId: string; body: string | null } | undefined;
          if (known) return known;
          const sent = { messageId: `sm-${++this.counters.message}`, body: input.template ? this.render(profileId, input.template, !this.sendWithoutBody) : null };
          this.idempotent.set(input.idempotencyKey, sent);
          return sent;
        }),
      retrieveMessage: (messageId) =>
        this.run('retrieveMessage', 'profile', profileId, null, { messageId }, async () => ({ price: this.prices.get(messageId) ?? null })),
      channels: () => this.run('channels', 'profile', profileId, null, {}, async () => this.channelStates.get(profileId) ?? this.defaultChannels),
      listTemplates: () =>
        this.run('listTemplates', 'profile', profileId, null, {}, async () =>
          this.templatesOf(profileId).map((template) => (this.listWithoutBodies ? { ...template, body: null, variables: [] } : { ...template })),
        ),
      retrieveTemplate: (id) =>
        this.run('retrieveTemplate', 'profile', profileId, null, { id }, async () => {
          const found = this.templatesOf(profileId).find((template) => template.id === id);
          if (!found) throw sentError(404, 'RESOURCE_001', 'The template was not found.');
          return { ...found };
        }),
      createTemplate: (input: CreateTemplateInput) =>
        this.run('createTemplate', 'profile', profileId, input.idempotencyKey, input, async () => {
          const known = this.idempotent.get(input.idempotencyKey) as SentTemplate | undefined;
          if (known) return known;
          const content = input.definition.body.multiChannel;
          if (!content) throw sentError(400, 'VALIDATION_001', 'The request did not pass validation.', { body: ['Body must have either multiChannel OR both sms and whatsapp channels'] });
          const list = this.templatesOf(profileId);
          if (list.some((template) => template.name === input.name)) throw sentError(409, 'CONFLICT_001', 'A template with this name already exists.');
          const created: SentTemplate = {
            id: `tpl-${++this.counters.template}`,
            name: input.name,
            status: this.newTemplateStatus,
            createdAt: new Date(START).toISOString(),
            body: content.template,
            variables: (content.variables ?? []).map((v, position) => ({ id: v.id ?? position, name: v.name })),
          };
          list.push(created);
          this.idempotent.set(input.idempotencyKey, created);
          return created;
        }),
    };
  }

  // A profile that exists in the organization before any tenant links it, like a customer set up in the Sent dashboard.
  seedProfile(id: string, name: string, options: { shortName?: string | null; status?: string; usSender?: string | null } = {}) {
    this.profiles.set(id, {
      name,
      deleted: false,
      shortName: options.shortName === undefined ? name.slice(0, 11) : options.shortName,
      status: options.status ?? 'NO_SENDER',
      usSender: options.usSender ?? null,
    });
  }

  // The template list of a profile, created with the three system templates on first use.
  templatesOf(profileId: string): SentTemplate[] {
    let list = this.templateLists.get(profileId);
    if (!list) {
      list = ['HELP', 'OPT_IN', 'OPT_OUT'].map((keyword) => ({
        id: `sys-${profileId}-${keyword}`,
        name: `Auto-Reply (${keyword})`,
        status: 'APPROVED',
        createdAt: new Date(START - DAY).toISOString(),
        body: 'Reply STOP to opt out. Reply HELP for help from this business.',
        variables: [],
      }));
      this.templateLists.set(profileId, list);
    }
    return list;
  }

  // Adds a template the way Sent would hold it. The body is written with {{name}} variables.
  seedTemplate(profileId: string, name: string, body: string, status = 'APPROVED', createdAt = new Date(START).toISOString()): SentTemplate {
    const names = findVariables(body);
    const template: SentTemplate = {
      id: `tpl-${++this.counters.template}`,
      name,
      status,
      createdAt,
      body: toSentBody(body, names),
      variables: names.map((variable, id) => ({ id, name: variable })),
    };
    this.templatesOf(profileId).push(template);
    return template;
  }

  setTemplateStatus(profileId: string, id: string, status: string) {
    const template = this.templatesOf(profileId).find((item) => item.id === id);
    if (template) template.status = status;
  }

  private render(profileId: string, ref: { name: string; parameters: Record<string, string> }, answer: boolean): string | null {
    const template = this.templatesOf(profileId).find((item) => item.name === ref.name);
    if (!template) throw sentError(404, 'RESOURCE_001', 'The template was not found.');
    if (template.body === null || !answer) return null;
    const names = new Map(template.variables.map((v) => [v.id, v.name]));
    return fromSentBody(template.body, names).replace(/\{\{([^{}]+)\}\}/g, (whole, name: string) => ref.parameters[name] ?? whole);
  }

  private async run<T>(method: SentMethod, scope: RecordedCall['scope'], profileId: string | null, idempotencyKey: string | null, input: unknown, work: () => Promise<T>): Promise<T> {
    this.calls.push({ method, scope, profileId, idempotencyKey, input });
    await this.gates.get(method);
    const queued = this.failures.get(method);
    if (queued && queued.length > 0) throw queued.shift();
    if (this.always.has(method)) throw this.always.get(method);
    return work();
  }

  of(method: SentMethod): RecordedCall[] {
    return this.calls.filter((call) => call.method === method);
  }

  failNext(method: SentMethod, error: unknown = new Error('simulated Sent failure'), times = 1) {
    this.failures.set(method, [...(this.failures.get(method) ?? []), ...Array.from({ length: times }, () => error)]);
  }

  failAlways(method: SentMethod, error: unknown = new Error('simulated Sent failure')) {
    this.always.set(method, error);
  }

  failSendTo(phone: string, error: unknown) {
    this.sendFailures.set(phone, error);
  }

  heal() {
    this.failures.clear();
    this.always.clear();
    this.sendFailures.clear();
  }

  // Holds every call of the method until release() is called.
  gate(method: SentMethod): Gate {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.gates.set(method, held);
    const before = this.of(method).length;
    const entered = new Promise<void>((resolve) => {
      const poll = () => (this.of(method).length > before ? resolve() : setImmediate(poll));
      poll();
    });
    return {
      entered,
      release: () => {
        this.gates.delete(method);
        release();
      },
    };
  }
}

export function usMarket(overrides: Record<string, unknown> = {}) {
  return { country: 'US', number_type: 'TEN_DLC', status: 'ACTIVE', numbers: [{ sender_value: '+15550100001', status: 'ACTIVE' }], ...overrides } as NonNullable<ChannelsState['sms']>[number];
}

// The organization's own channels as Sent reports them once the brand and a campaign are registered and a US number is active.
export function readyOrganizationChannels(): ChannelsState {
  return {
    sms: [
      usMarket({
        compliance: { brand: { legal_name: 'Northwind Messaging LLC', inherit: false }, campaign: { inherit: false, status: 'ACTIVE' }, campaigns: [{ id: 'cmp-1', inherit: false, status: 'ACTIVE' }] },
      }),
    ],
  };
}

export const activeUsChannels = (): ChannelsState => ({ sms: [usMarket()] });
export const noSenderChannels = (): ChannelsState => ({ sms: [] });

export class Jar {
  cookies = new Map<string, string>();

  absorb(headers: Headers) {
    for (const line of headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      const expired = attributes.some((a) => a.trim().toLowerCase() === 'max-age=0');
      if (expired || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  get(name: string) {
    return this.cookies.get(name);
  }

  set(name: string, value: string) {
    this.cookies.set(name, value);
  }

  clone(): Jar {
    const copy = new Jar();
    copy.cookies = new Map(this.cookies);
    return copy;
  }
}

export interface CallOptions {
  jar?: Jar;
  headers?: Record<string, string>;
  // Set to null to send no content type, or a string to send another one.
  contentType?: string | null;
  origin?: string;
  url?: string;
}

export interface Res {
  status: number;
  body: Body;
  text: string;
  headers: Headers;
}

export interface Actor {
  jar: Jar;
  call(method: string, path: string, body?: unknown, options?: CallOptions): Promise<Res>;
}

export interface TenantActor extends Actor {
  id: string;
  name: string;
  email: string;
  password: string;
  profileId: string | null;
}

export interface NewTenantOptions {
  name?: string;
  shortName?: string;
  email?: string;
  inheritCompliance?: boolean;
  usNumber?: boolean;
  billing?: 'organization' | 'profile';
  // Links this profile of the organization instead of creating one. The three options of a new profile are then left out.
  existingProfileId?: string;
}

export interface Harness {
  config: Config;
  store: Store;
  sent: FakeSent;
  api: Api;
  clock: { ms: number; now(): number; advance(ms: number): void; set(ms: number): void };
  call(method: string, path: string, body?: unknown, options?: CallOptions): Promise<Res>;
  actor(jar?: Jar): Actor;
  signInOperator(): Promise<Actor>;
  createTenant(options?: NewTenantOptions): Promise<Res>;
  // Creates a tenant as the operator and signs its owner in.
  tenant(options?: NewTenantOptions): Promise<TenantActor>;
  // Signs a tenant owner in again, for tests that move the clock past the session lifetime.
  signInTenant(tenant: TenantActor): Promise<void>;
  webhook(event: unknown, options?: WebhookOptions): Promise<{ status: number; body: Body }>;
  statusEvent(profileId: string | null, messageId: string, status: string, extra?: Record<string, unknown>): Record<string, unknown>;
  // Sends one text as the tenant and returns the message view.
  sendText(actor: Actor, phone?: string, text?: string): Promise<Body>;
  logs: string[];
}

export interface WebhookOptions {
  id?: string;
  timestamp?: number;
  signature?: string;
  raw?: string;
  omit?: string[];
  // Use the v1 header set: a constant x-webhook-id and a separate x-webhook-event-id.
  v1?: boolean;
}

export function sign(id: string, timestamp: number, raw: string): string {
  return `v1,${createHmac('sha256', WEBHOOK_KEY).update(`${id}.${timestamp}.${raw}`).digest('base64')}`;
}

export interface HarnessOptions {
  env?: Record<string, string>;
  store?: Store;
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const config = loadConfig(baseEnv(options.env));
  const opened = options.store ? undefined : await openTestStore();
  const store = (options.store ?? opened?.store) as Store;
  if (opened) closers.push(opened.close);
  const sent = new FakeSent();
  const clock = {
    ms: START,
    now() {
      return clock.ms;
    },
    advance(ms: number) {
      clock.ms += ms;
    },
    set(ms: number) {
      clock.ms = ms;
    },
  };
  let counter = 0;
  const api = createApi({ store, sent, config, now: clock.now, random: () => `id${++counter}` });
  const logs: string[] = [];
  let eventCounter = 0;

  const call: Harness['call'] = async (method, path, body, opts = {}) => {
    const headers: Record<string, string> = { ...opts.headers };
    const contentType = opts.contentType === undefined ? 'application/json' : opts.contentType;
    if (contentType !== null && method !== 'GET') headers['content-type'] = contentType;
    if (opts.origin) headers.origin = opts.origin;
    const cookie = opts.jar?.header();
    if (cookie) headers.cookie = cookie;
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
    const res = await api(new Request(`${opts.url ?? 'http://localhost'}${path}`, init));
    opts.jar?.absorb(res.headers);
    const text = await res.text();
    let parsed: Body = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { status: res.status, body: parsed, text, headers: res.headers };
  };

  const actor = (jar = new Jar()): Actor => ({ jar, call: (method, path, body, o = {}) => call(method, path, body, { jar, ...o }) });

  let tenantCounter = 0;
  const names = ['Maple Street Dental', 'Lakeside Fitness', 'Harbor Realty', 'Cedar Hill Pediatrics', 'Pine Ridge Cafe', 'Summit Auto Repair'];
  const shorts = ['Maple', 'Lakeside', 'Harbor', 'Cedar Hill', 'Pine Ridge', 'Summit'];

  const harness: Harness = {
    config,
    store,
    sent,
    api,
    clock,
    call,
    actor,
    logs,
    async signInOperator() {
      const operator = actor();
      const res = await operator.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD });
      if (res.status !== 200) throw new Error(`operator sign in failed: ${res.status} ${res.text}`);
      return operator;
    },
    async createTenant(o = {}) {
      const n = tenantCounter++;
      const operator = await harness.signInOperator();
      const identity = { name: o.name ?? names[n] ?? `Business ${n}`, shortName: o.shortName ?? shorts[n] ?? `Biz ${n}`, ownerEmail: o.email ?? `owner${n}@example.com` };
      if (o.existingProfileId !== undefined) return operator.call('POST', '/api/operator/tenants', { ...identity, existingProfileId: o.existingProfileId });
      return operator.call('POST', '/api/operator/tenants', {
        ...identity,
        inheritCompliance: o.inheritCompliance ?? true,
        ...(o.usNumber !== undefined && { usNumber: o.usNumber }),
        billing: o.billing ?? 'organization',
      });
    },
    async tenant(o = {}) {
      const res = await harness.createTenant(o);
      if (res.status !== 201) throw new Error(`tenant creation failed: ${res.status} ${res.text}`);
      const email = res.body.tenant.ownerEmail as string;
      const password = res.body.ownerPassword as string;
      const session = actor();
      const login = await session.call('POST', '/api/tenant/login', { email, password });
      if (login.status !== 200) throw new Error(`tenant sign in failed: ${login.status} ${login.text}`);
      return { ...session, id: res.body.tenant.id, name: res.body.tenant.name, email, password, profileId: res.body.tenant.profileId };
    },
    async signInTenant(t) {
      const login = await t.call('POST', '/api/tenant/login', { email: t.email, password: t.password });
      if (login.status !== 200) throw new Error(`tenant sign in failed: ${login.status} ${login.text}`);
    },
    async webhook(event, o = {}) {
      const id = o.id ?? `evt-${++eventCounter}`;
      const timestamp = o.timestamp ?? Math.floor(clock.now() / 1000);
      const raw = o.raw ?? JSON.stringify(event);
      const headers: Record<string, string> = o.v1
        ? { 'x-webhook-id': 'sub-constant-1', 'x-webhook-event-id': id, 'x-webhook-timestamp': String(timestamp), 'x-webhook-signature': o.signature ?? sign('sub-constant-1', timestamp, raw) }
        : { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': o.signature ?? sign(id, timestamp, raw) };
      for (const name of o.omit ?? []) delete headers[name];
      const res = await call('POST', '/webhooks/sent', raw, { headers, contentType: 'text/plain' });
      return { status: res.status, body: res.body };
    },
    statusEvent(profileId, messageId, status, extra = {}) {
      return {
        field: 'message',
        event: `message.${status}`,
        payload: { message_id: messageId, message_status: status.toUpperCase(), channel: 'sms', ...(profileId && { account_id: profileId }), ...extra },
      };
    },
    async sendText(who, phone = '+15550100111', text = 'See you at 3pm.') {
      const res = await who.call('POST', '/api/tenant/messages', { phones: [phone], text });
      if (res.status !== 202) throw new Error(`send failed: ${res.status} ${res.text}`);
      return res.body.messages[0];
    },
  };

  const capture = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  console.error = capture;
  console.warn = capture;
  console.log = capture;
  return harness;
}

export const rawCall = (api: Api, method: string, url: string, init: RequestInit = {}) => api(new Request(url, { method, ...init }));

export type { CreateProfileInput };
