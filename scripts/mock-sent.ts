import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { findVariables, sampleValue, toSentBody } from '../lib/client/template-draft';
import { DEMO_PRICE, DEMO_TEMPLATES, DEMO_TENANTS, reasonFor } from './demo-data';
import { messageEvent, postEvent, type WebhookEvent } from './demo-sign';

// A local stand in for the Sent API, for development only. It is not Sent: nothing is delivered,
// the answers are sample data and the state lives in memory until the process stops.
// It implements only what this app calls, with the same response envelopes as Sent v3:
//
//   POST   /v3/sender-profiles       create a profile (needs x-api-key, honors Idempotency-Key)
//   GET    /v3/sender-profiles       list the profiles of the organization, newest first, with page and page_size
//   GET    /v3/sender-profiles/:id   read a profile
//   DELETE /v3/sender-profiles/:id   delete a profile (204)
//   GET    /v3/me                    the organization the key belongs to
//   GET    /v3/channels              the channels of the profile in x-profile-id, or the organization's own without it
//   GET    /v3/webhooks              one webhook, for MOCK_WEBHOOK_URL, receiving message events and inheritable
//   POST   /v3/messages              accept a send (202), as free text or with a template
//   GET    /v3/messages/:id          status and price of one message
//   GET    /v3/templates             the templates of the profile in x-profile-id
//   POST   /v3/templates             create a template, PENDING until MOCK_TEMPLATE_APPROVAL_MS has passed
//   GET    /v3/templates/:id         read one template
//
// Where it differs from the real Sent, on purpose:
//   - Real Sent rejects fictional +1555010xxxx numbers with 400 VALIDATION_002 (invalid phone number).
//     This mock accepts them, so the demo numbers work offline.
//   - It does not check every rule Sent checks on a template. It checks the main body rules only.
//
// What it mirrors from the real Sent:
//   - A new profile has no SMS sender, so a text to a US number ends FAILED with DELIVERY_003.
//   - channels.sms with country US and number_type TEN_DLC gives the new profile a US market with one number. It is
//     PROVISIONING until MOCK_SENDER_ACTIVATION_MS has passed, then ACTIVE, and the create answers 202 until then.
//     Without compliance.brand.inherit and compliance.campaign.inherit set to true the create answers 400, as Sent does.
//   - Templates belong to one profile. A new profile has the three system templates Auto-Reply (HELP),
//     Auto-Reply (OPT_IN) and Auto-Reply (OPT_OUT), already approved. The --demo profiles also get two approved templates.
//   - Free text to a number that never replied is accepted with 202, then ends BLOCKED with CONVERSATION_TEMPLATE_REQUIRED.
//   - A template send answers with the rendered text in recipients[0].body. If the template is not approved
//     when the message is released, the message ends BLOCKED with BUSINESS_005.
//
// Control routes under /__mock/ change the mock state during a demo and need no key:
//
//   POST /__mock/profiles/:id/sender   body {"country":"US","numberType":"TEN_DLC","status":"ACTIVE"}
//        adds an SMS market with one number. status is ACTIVE or PROVISIONING.
//   POST /__mock/profiles/:id/replied  body {"phone":"+15550100123"}
//        records that the contact replied, which opens a conversation for free text.
//   POST /__mock/profiles/:id/templates/:templateId   body {"status":"APPROVED"}
//        fixes the status of a template: PENDING, APPROVED or REJECTED.
//   POST /__mock/organization          body {"brand":true,"campaign":"none|pending|active","usNumber":true}
//        sets what the organization has registered, which GET /v3/channels without x-profile-id reports. Any key may be left out.
//   GET  /__mock/profiles              lists the profiles the mock holds
//   POST /__mock/profiles              body {"name":"Cedar Hill Bakery","shortName":"CedarHill","sender":"ACTIVE"}
//        adds a profile that already exists in the organization, like a customer that was set up in the Sent dashboard,
//        so it can be linked to a tenant. sender is optional: ACTIVE or PROVISIONING adds a US sender.
//
// After a send the mock posts signed message.sent and message.delivered events (or message.failed with
// DELIVERY_003, or message.blocked with CONVERSATION_TEMPLATE_REQUIRED or BUSINESS_005) to MOCK_WEBHOOK_URL,
// signed with SENT_DM_WEBHOOK_SECRET the way src/signature.ts verifies.

// What the organization itself has registered at the stand in Sent. Creating a profile does not check it, unlike real Sent,
// which refuses an inherit request when the organization has no brand or no campaign.
export type OrganizationCampaign = 'none' | 'pending' | 'active';
export interface OrganizationState {
  brand: boolean;
  campaign: OrganizationCampaign;
  usNumber: boolean;
}

const CAMPAIGN_STATES: readonly string[] = ['none', 'pending', 'active'];
export const MOCK_ORGANIZATION_NAME = 'Northwind Messaging';
// The organization of --demo: brand and campaign done and one active US number.
export const DEMO_ORGANIZATION: OrganizationState = { brand: true, campaign: 'active', usNumber: true };
const EMPTY_ORGANIZATION: OrganizationState = { brand: false, campaign: 'none', usNumber: false };

const PRICE = DEMO_PRICE;
const SHORT_NAME = /^(?=.*[A-Za-z])[A-Za-z0-9 ]{3,11}$/;
const E164 = /^\+[1-9]\d{6,14}$/;
const MAX_BODY_BYTES = 100_000;
const SENDER_STATUSES = ['ACTIVE', 'PROVISIONING'];

export const DEFAULT_PORT = 4010;
export const DEFAULT_WEBHOOK_URL = 'http://localhost:3000/webhooks/sent';
export const DEFAULT_DELAY_MS = 800;
export const DEFAULT_TEMPLATE_APPROVAL_MS = 4000;
export const DEFAULT_SENDER_ACTIVATION_MS = 3000;

export const USAGE = `mock-sent: a local stand in for the Sent API. A development tool, not Sent.
Nothing is delivered and all state is in memory.

Usage:
  npm run mock:sent [-- --demo]

  --demo   Preload the three profiles that "npm run seed:demo" creates, so the seeded
           tenants work against the mock (Maple Street Dental and Lakeside Fitness have an
           active sender, Harbor Realty has none). Each profile also gets two approved templates,
           appointment_reminder and visit_confirmed.
           The organization is preloaded as well: brand and campaign are done and it has one active US number.
           Without --demo the organization has no brand, no campaign and no number, as a new Sent account would.
  --help   Show this text.

Environment:
  MOCK_SENT_PORT          Port to listen on, default ${DEFAULT_PORT}. The mock listens on 127.0.0.1 only.
  MOCK_WEBHOOK_URL        Where webhooks are posted, default ${DEFAULT_WEBHOOK_URL}
  SENT_DM_WEBHOOK_SECRET  Signing secret for the webhooks. Without it no webhooks are sent.
  MOCK_DELAY_MS           Pause before each webhook step in milliseconds, default ${DEFAULT_DELAY_MS}
  MOCK_TEMPLATE_APPROVAL_MS  How long a new template stays PENDING before it is APPROVED, default ${DEFAULT_TEMPLATE_APPROVAL_MS}.
                          0 approves at once.
  MOCK_SENDER_ACTIVATION_MS  How long a requested US number stays PROVISIONING before it is ACTIVE, default ${DEFAULT_SENDER_ACTIVATION_MS}.
                          0 activates it at once. A create that asks for a number answers 202 until then.

Point the app at it with SENT_BASE_URL=http://localhost:${DEFAULT_PORT} and SENT_SANDBOX=false.
In sandbox mode the app sends sandbox: true, and the mock then accepts the send but delivers nothing,
like Sent. Any non empty x-api-key is accepted.

Routes:
  POST   /v3/sender-profiles       Create a profile. short_name is 3 to 11 letters, numbers or spaces.
                                   channels.sms {"country":"US","number_type":"TEN_DLC"} requests one US number, and
                                   needs compliance.brand.inherit and compliance.campaign.inherit set to true.
  GET    /v3/sender-profiles       List the profiles, newest first, with page and page_size. Each entry carries its channels.
  GET    /v3/sender-profiles/:id   Read a profile.
  DELETE /v3/sender-profiles/:id   Delete a profile.
  GET    /v3/me                    The organization: id, name and type organization.
  GET    /v3/channels              Channels of the profile in x-profile-id. A new profile has no SMS sender.
                                   Without x-profile-id it answers for the organization: its US market with the
                                   brand and campaigns set by --demo or POST /__mock/organization.
  GET    /v3/webhooks              One webhook for MOCK_WEBHOOK_URL that receives message events and is inheritable.
  POST   /v3/messages              Accept a send, as free text or with a template. Needs x-profile-id.
                                   A template send answers with the rendered text in recipients[0].body.
                                   Delivery is decided later: free text to a number that never replied ends
                                   BLOCKED with CONVERSATION_TEMPLATE_REQUIRED, and a template that is not
                                   approved then ends BLOCKED with BUSINESS_005, as at Sent.
  GET    /v3/messages/:id          Status and price of a message.
  GET    /v3/templates             Templates of the profile in x-profile-id, with page and page_size.
  POST   /v3/templates             Create a template. A body with only sms is refused, use multiChannel.
  GET    /v3/templates/:id         Read one template.

Control routes (no key needed):
  POST /__mock/profiles/:id/sender   {"country":"US","numberType":"TEN_DLC","status":"ACTIVE"}
                                     Adds an SMS market with one number. status is ACTIVE or PROVISIONING.
  POST /__mock/profiles/:id/replied  {"phone":"+15550100123"}
                                     Opens a conversation, so free text to that number is no longer blocked.
  POST /__mock/profiles/:id/templates/:templateId  {"status":"APPROVED"}
                                     Sets a template to PENDING, APPROVED or REJECTED for good.
  POST /__mock/organization          {"brand":true,"campaign":"none","usNumber":false}
                                     Sets the organization's brand, campaign (none, pending or active) and US number.
                                     Keys may be left out. Read the result with GET /v3/channels and no x-profile-id.
  GET  /__mock/profiles              Lists the profiles.
  POST /__mock/profiles              {"name":"Cedar Hill Bakery","shortName":"CedarHill","sender":"ACTIVE"}
                                     Adds a profile that already exists in the organization, so a tenant can link it.
                                     shortName defaults to the first 11 letters of the name. sender is optional.

Example, turn a tenant ready (use the profile id shown in the operator console):
  curl -X POST localhost:${DEFAULT_PORT}/__mock/profiles/<profile-id>/sender \\
    -H 'content-type: application/json' -d '{"country":"US","numberType":"TEN_DLC","status":"ACTIVE"}'`;

interface SenderNumber {
  sender_value: string;
  area_code: string;
  status: string;
}

interface Market {
  country: string;
  number_type: string;
  status: string;
  numbers: SenderNumber[];
  // While the clock is before this time the market and its numbers read PROVISIONING. Null means they are as stored.
  activateAt: number | null;
}

interface Profile {
  id: string;
  name: string;
  shortName: string;
  apiKey: string;
  markets: Map<string, Market>;
  templates: Map<string, MockTemplate>;
  // Phone numbers of contacts who replied, which opens a conversation for free text.
  conversations: Set<string>;
}

interface MockMessage {
  id: string;
  profileId: string;
  to: string;
  status: string;
  price: number | null;
  sandbox: boolean;
  // The template a send used, or null for free text.
  templateId: string | null;
}

interface Reply {
  status: number;
  body?: unknown;
  note?: string;
  // Runs after the answer is written. A send starts its webhook steps here.
  after?: () => void;
}

export interface MockSentOptions {
  // Where webhooks are posted. Without a URL and a secret no webhooks are sent.
  webhookUrl?: string;
  webhookSecret?: string;
  // Pause before each webhook step. Zero runs the steps one after the other without waiting.
  delayMs?: number;
  // Preload the profiles that the seed script creates, and an organization with a brand, a campaign and a US number.
  demoProfiles?: boolean;
  // What the organization starts with. Defaults to DEMO_ORGANIZATION with demoProfiles, else to nothing registered.
  organization?: Partial<OrganizationState>;
  // How long a new template stays PENDING before it becomes APPROVED. Zero approves at once.
  templateApprovalMs?: number;
  // How long a number requested at profile creation stays PROVISIONING before it is ACTIVE. Zero activates it at once.
  senderActivationMs?: number;
  // The clock that template approval follows, for tests.
  now?: () => number;
  log?: (line: string) => void;
  fetch?: typeof fetch;
}

export interface MockSent {
  server: Server;
  handler: (req: IncomingMessage, res: ServerResponse) => void;
  listen(port?: number, host?: string): Promise<{ port: number; url: string }>;
  // Resolves when every scheduled webhook step has been posted or has failed.
  idle(): Promise<void>;
  close(): Promise<void>;
  profiles: ReadonlyMap<string, Profile>;
  messages: ReadonlyMap<string, MockMessage>;
  organization: Readonly<OrganizationState>;
}

const meta = () => ({ request_id: `req_${randomUUID()}`, timestamp: new Date().toISOString(), version: 'v3' });
const success = (status: number, data: unknown): Reply => ({ status, body: { success: true, data, error: null, meta: meta() } });
const failure = (status: number, code: string, message: string, details?: Record<string, string[]>): Reply => ({
  status,
  body: { success: false, data: null, error: { code, message, ...(details && { details }) }, meta: meta() },
});

const notFound = (what: string) => failure(404, 'RESOURCE_001', `${what} was not found.`);

function senderNumber(counter: number): SenderNumber {
  const last = String(1000 + (counter % 9000));
  return { sender_value: `+1555010${last}`, area_code: '555', status: 'ACTIVE' };
}

// A US market reaches US phones when it has an active number. A plain local number does not.
function reachesUs(profile: Profile, now: number): boolean {
  const market = profile.markets.get('US');
  if (!market || market.number_type === 'LOCAL') return false;
  const view = renderMarket(market, now);
  if (view.status !== 'ACTIVE') return false;
  return view.numbers.some((n) => n.status === 'ACTIVE');
}

const channelsOf = (profile: Profile, now: number) => ({ customer_id: profile.id, sms: [...profile.markets.values()].map((market) => renderMarket(market, now)) });

// A market that waits for its activation time reads PROVISIONING, with its numbers, until that time has passed.
function renderMarket(market: Market, now: number) {
  const waiting = market.activateAt !== null && now < market.activateAt;
  return {
    country: market.country,
    number_type: market.number_type,
    status: waiting ? 'PROVISIONING' : market.status,
    numbers: waiting ? market.numbers.map((n) => ({ ...n, status: 'PROVISIONING' })) : market.numbers,
  };
}

// What a create asks for in channels.sms. Only a US TEN_DLC market is known to the mock, and Sent refuses it
// unless the brand and the campaign are the organization's, which this mock cannot register for a profile itself.
function numberRequest(body: Record<string, unknown>): { requested: boolean; details: Record<string, string[]> } {
  const details: Record<string, string[]> = {};
  const { channels } = body;
  if (channels === undefined || channels === null) return { requested: false, details };
  const sms = typeof channels === 'object' && !Array.isArray(channels) ? (channels as Record<string, unknown>).sms : undefined;
  if (sms === undefined || sms === null) return { requested: false, details };
  if (typeof sms !== 'object' || Array.isArray(sms)) {
    details['channels.sms'] = ['channels.sms must be an object with country and number_type.'];
    return { requested: true, details };
  }
  const market = sms as Record<string, unknown>;
  if (market.country !== 'US' || market.number_type !== 'TEN_DLC') {
    details['channels.sms'] = ['This mock only creates a US market with number_type TEN_DLC.'];
  }
  const compliance = body.compliance && typeof body.compliance === 'object' ? (body.compliance as Record<string, Record<string, unknown> | undefined>) : {};
  if (compliance.brand?.inherit !== true || compliance.campaign?.inherit !== true) {
    details['compliance.brand'] = ['brand is required when number_type is TEN_DLC. Inherit the organization brand and campaign with compliance.brand.inherit and compliance.campaign.inherit set to true.'];
  }
  return { requested: true, details };
}

class BodyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BodyError(413, 'The request body is too large.');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Falls through to the error below.
  }
  throw new BodyError(400, 'The request body must be a JSON object.');
}

const header = (req: IncomingMessage, name: string) => {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
};

interface MockTemplate {
  id: string;
  name: string;
  category: string;
  language: string;
  createdAt: string;
  // Until this time the template is PENDING. A fixed status overrides the clock.
  approveAt: number;
  fixedStatus: string | undefined;
  // The body as Sent stores it, with variables written as {{index:variable}}.
  body: string;
  variables: { id: number; name: string }[];
  definition: unknown;
}

const TEMPLATE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];
const SYSTEM_KEYWORDS = ['HELP', 'OPT_IN', 'OPT_OUT'] as const;
const SYSTEM_BODY: Record<(typeof SYSTEM_KEYWORDS)[number], string> = {
  HELP: 'Reply STOP to opt out of these messages. For help, call the business that sent this text.',
  OPT_IN: 'You are now subscribed to messages from this business. Reply STOP at any time to opt out.',
  OPT_OUT: 'You have been unsubscribed and will not get more messages. Reply START to subscribe again.',
};

const templateStatus = (template: MockTemplate, now: number): string => template.fixedStatus ?? (now >= template.approveAt ? 'APPROVED' : 'PENDING');

function sentDefinition(body: string, names: string[]) {
  return {
    definitionVersion: '1.0',
    body: {
      multiChannel: {
        type: 'text',
        template: toSentBody(body, names),
        variables: names.map((name, id) => ({ id, name, type: 'variable', props: { variableType: 'text', sample: sampleValue(name) } })),
      },
    },
  };
}

// The checks Sent makes on a body, in the form it takes at Sent: {{0:variable}}.
function templateProblems(template: string, variables: { id: number; name: string }[]): string[] {
  const problems: string[] = [];
  const marker = /\{\{(\d+):variable\}\}/g;
  const ids = [...template.matchAll(marker)].map((m) => Number(m[1]));
  if (template.length > 1024) problems.push('Body must be at most 1024 characters.');
  if (new Set(variables.map((v) => v.id)).size !== variables.length) problems.push('variables must have unique IDs.');
  if (ids.length !== variables.length || ids.some((id) => !variables.some((v) => v.id === id))) problems.push('Every {{index:variable}} placeholder needs a matching entry in variables.');
  const parts = template.split(marker).filter((_, index) => index % 2 === 0);
  if (ids.length > 0) {
    if (!/\p{L}/u.test(parts[0] ?? '')) problems.push('Body needs at least one letter before the first variable.');
    if (!/\p{L}/u.test(parts[parts.length - 1] ?? '')) problems.push('Body needs at least one letter after the last variable.');
    if (parts.slice(1, -1).some((part) => part.trim() === '')) problems.push('Variables cannot be adjacent.');
    const words = parts.join(' ').split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
    if (words < 2 * ids.length + 1) problems.push(`Body needs at least ${2 * ids.length + 1} words besides its variables.`);
  }
  if (/^\s*\n|\n\s*$/.test(template)) problems.push('Body cannot start or end with a line break.');
  if (/\n{3,}/.test(template)) problems.push('Body cannot have more than two consecutive line breaks.');
  if (/ {5,}/.test(template)) problems.push('Body cannot have more than four consecutive spaces.');
  return problems;
}

function renderSent(template: MockTemplate, parameters: Record<string, string>): string {
  return template.body.replace(/\{\{(\d+):variable\}\}/g, (_whole, index: string) => {
    const name = template.variables.find((v) => v.id === Number(index))?.name ?? '';
    return parameters[name] ?? '';
  });
}

// The organization's own channels: a US TEN_DLC market that carries the brand and the campaigns it has.
function organizationChannels(state: OrganizationState) {
  if (!state.brand && state.campaign === 'none' && !state.usNumber) return { customer_id: 'mock-organization', sms: [] };
  const campaigns =
    state.campaign === 'none'
      ? []
      : [{ id: 'mock-campaign', inherit: false, use_case: 'MIXED', status: state.campaign === 'active' ? 'ACTIVE' : 'PENDING_REVIEW' }];
  const numbers = state.usNumber ? [{ sender_value: '+15550100999', area_code: '555', status: 'ACTIVE' }] : [];
  const status = state.usNumber ? 'ACTIVE' : state.campaign === 'pending' ? 'PENDING_REVIEW' : 'ACTION_NEEDED';
  return {
    customer_id: 'mock-organization',
    sms: [
      {
        country: 'US',
        number_type: 'TEN_DLC',
        status,
        numbers,
        compliance: {
          brand: state.brand ? { legal_name: MOCK_ORGANIZATION_NAME, inherit: false } : null,
          campaign: campaigns[0] ?? null,
          campaigns,
        },
      },
    ],
  };
}

export function createMockSent(options: MockSentOptions = {}): MockSent {
  const log = options.log ?? (() => undefined);
  const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
  const { webhookUrl, webhookSecret } = options;
  const profiles = new Map<string, Profile>();
  const messages = new Map<string, MockMessage>();
  const profileReplays = new Map<string, Reply>();
  const messageReplays = new Map<string, Reply>();
  const templateReplays = new Map<string, Reply>();
  const pending = new Set<Promise<void>>();
  const stop = new AbortController();
  let numbers = 0;
  const clock = options.now ?? Date.now;
  const approvalMs = options.templateApprovalMs ?? DEFAULT_TEMPLATE_APPROVAL_MS;
  const activationMs = options.senderActivationMs ?? DEFAULT_SENDER_ACTIVATION_MS;
  const organization: OrganizationState = { ...(options.demoProfiles ? DEMO_ORGANIZATION : EMPTY_ORGANIZATION), ...options.organization };

  const addProfile = (profile: Omit<Profile, 'markets' | 'apiKey' | 'templates' | 'conversations'> & { apiKey?: string }) => {
    const created: Profile = {
      ...profile,
      apiKey: profile.apiKey ?? `mock_profile_key_${randomBytes(12).toString('hex')}`,
      markets: new Map(),
      templates: new Map(),
      conversations: new Set(),
    };
    profiles.set(created.id, created);
    // Every new profile starts with the three system templates, which are already approved.
    for (const keyword of SYSTEM_KEYWORDS) {
      addTemplate(created, { name: `Auto-Reply (${keyword})`, body: SYSTEM_BODY[keyword], fixedStatus: 'APPROVED' });
    }
    return created;
  };

  const addSender = (profile: Profile, country: string, numberType: string, status: string, activateAt: number | null = null) => {
    const number = { ...senderNumber(numbers++), status };
    profile.markets.set(country, { country, number_type: numberType, status, numbers: [number], activateAt });
  };

  if (options.demoProfiles) {
    for (const tenant of DEMO_TENANTS) {
      const profile = addProfile({ id: tenant.profileId, name: tenant.name, shortName: tenant.shortName });
      if (tenant.hasSender) addSender(profile, 'US', 'TEN_DLC', 'ACTIVE');
      for (const template of DEMO_TEMPLATES) addTemplate(profile, { ...template, fixedStatus: 'APPROVED' });
    }
  }

  const statusOf = (template: MockTemplate) => templateStatus(template, clock());

  function templateView(profile: Profile, template: MockTemplate) {
    const status = statusOf(template);
    return {
      customer_id: profile.id,
      id: template.id,
      name: template.name,
      slug: template.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      category: template.category,
      language: template.language,
      status,
      is_published: status === 'APPROVED',
      definition: template.definition,
      variables: template.variables.map((v) => v.name),
      created_at: template.createdAt,
      updated_at: null,
    };
  }

  function addTemplate(profile: Profile, input: { name: string; body: string; fixedStatus?: string }): MockTemplate {
    // The body is written the way the app writes it, as {{name}}, and stored the way Sent stores it.
    const names = findVariables(input.body);
    const template: MockTemplate = {
      id: randomUUID(),
      name: input.name,
      category: 'UTILITY',
      language: 'en_US',
      createdAt: new Date(clock()).toISOString(),
      approveAt: clock() + approvalMs,
      fixedStatus: input.fixedStatus,
      body: toSentBody(input.body, names),
      variables: names.map((name, id) => ({ id, name })),
      definition: sentDefinition(input.body, names),
    };
    profile.templates.set(template.id, template);
    return template;
  }

  function listTemplates(req: IncomingMessage): Reply {
    const profile = requireProfile(req);
    if (isReply(profile)) return profile;
    const query = new URL(req.url ?? '/', 'http://mock.local').searchParams;
    const page = Math.max(1, Number(query.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.get('page_size')) || 20));
    const status = query.get('status')?.toUpperCase();
    const all = [...profile.templates.values()].filter((t) => !status || statusOf(t) === status);
    const slice = all.slice((page - 1) * pageSize, page * pageSize);
    return success(200, {
      templates: slice.map((t) => templateView(profile, t)),
      pagination: { page, page_size: pageSize, total_count: all.length, total_pages: Math.max(1, Math.ceil(all.length / pageSize)), has_more: page * pageSize < all.length },
    });
  }

  function createTemplate(req: IncomingMessage, body: Record<string, unknown>): Reply {
    const profile = requireProfile(req);
    if (isReply(profile)) return profile;
    const key = header(req, 'idempotency-key');
    const replayKey = key ? `${profile.id}|${key}` : undefined;
    const replay = replayKey ? templateReplays.get(replayKey) : undefined;
    if (replay) return { ...replay, note: 'replay' };

    const details: Record<string, string[]> = {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name === '') details.name = ['name is required.'];
    else if (name.toLowerCase().startsWith('sent_')) details.name = ['Names that start with sent_ are reserved.'];
    const definition = body.definition && typeof body.definition === 'object' ? (body.definition as Record<string, unknown>) : {};
    const channels = definition.body && typeof definition.body === 'object' ? (definition.body as Record<string, unknown>) : {};
    const content = channels.multiChannel && typeof channels.multiChannel === 'object' ? (channels.multiChannel as Record<string, unknown>) : null;
    if (!content && !(channels.sms && channels.whatsapp)) {
      details['definition.body'] = ['Body must have either multiChannel OR both sms and whatsapp channels'];
    } else if (content && (channels.sms || channels.whatsapp)) {
      details['definition.body'] = ['Body must have either multiChannel OR both sms and whatsapp channels'];
    } else if (content) {
      const variables = Array.isArray(content.variables) ? (content.variables as Record<string, unknown>[]) : [];
      const parsed = variables.map((v, position) => ({ id: typeof v.id === 'number' ? v.id : position, name: typeof v.name === 'string' ? v.name : '' }));
      const problems = typeof content.template === 'string' ? templateProblems(content.template, parsed) : ['Body template is required.'];
      if (variables.some((v) => typeof (v.props as Record<string, unknown> | undefined)?.sample !== 'string' || (v.props as Record<string, string>).sample === '')) {
        problems.push('Every variable needs a sample value.');
      }
      if (problems.length > 0) details['definition.body.multiChannel.template'] = problems;
    }
    if (Object.keys(details).length > 0) return failure(400, 'VALIDATION_001', 'The request did not pass validation.', details);
    if ([...profile.templates.values()].some((t) => t.name.toLowerCase() === name.toLowerCase())) {
      return failure(409, 'CONFLICT_001', 'A template with this name already exists.');
    }

    const multi = content as Record<string, unknown>;
    const variables = (Array.isArray(multi.variables) ? (multi.variables as Record<string, unknown>[]) : []).map((v, position) => ({
      id: typeof v.id === 'number' ? v.id : position,
      name: v.name as string,
    }));
    const template: MockTemplate = {
      id: randomUUID(),
      name,
      category: typeof body.category === 'string' ? body.category : 'UTILITY',
      language: typeof body.language === 'string' ? body.language : 'en_US',
      createdAt: new Date(clock()).toISOString(),
      approveAt: clock() + approvalMs,
      fixedStatus: body.submit_for_review === true ? undefined : 'DRAFT',
      body: multi.template as string,
      variables,
      definition: definition as MockTemplate['definition'],
    };
    profile.templates.set(template.id, template);
    const reply = success(201, templateView(profile, template));
    if (replayKey) templateReplays.set(replayKey, reply);
    return reply;
  }

  const pause = (ms: number) =>
    ms <= 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(done, ms);
          stop.signal.addEventListener('abort', done, { once: true });
        });

  async function emit(event: WebhookEvent) {
    if (!webhookUrl || !webhookSecret) return;
    const result = await postEvent(webhookUrl, webhookSecret, event, { fetch: options.fetch });
    log(result.status === null ? `webhook ${event.event} not delivered: ${result.error}` : `webhook ${event.event} answered ${result.status}`);
  }

  async function progress(message: MockMessage) {
    await pause(delayMs);
    const profile = profiles.get(message.profileId);
    if (stop.signal.aborted || !profile) return;
    const base = { messageId: message.id, profileId: message.profileId };
    const block = async (code: string) => {
      message.status = 'BLOCKED';
      await emit(messageEvent({ ...base, status: 'blocked', reasonCode: code, reason: reasonFor(code) }));
    };

    // Sent decides these when the message is released. A template must be approved at that moment, and free text
    // needs a conversation that the contact opened by replying.
    if (message.templateId) {
      const template = profile.templates.get(message.templateId);
      if (!template || statusOf(template) !== 'APPROVED') return block('BUSINESS_005');
    } else if (!profile.conversations.has(message.to)) {
      return block('CONVERSATION_TEMPLATE_REQUIRED');
    }

    if (message.to.startsWith('+1') && !reachesUs(profile, clock())) {
      message.status = 'FAILED';
      await emit(messageEvent({ ...base, status: 'failed', reasonCode: 'DELIVERY_003', reason: reasonFor('DELIVERY_003') }));
      return;
    }
    message.status = 'SENT';
    await emit(messageEvent({ ...base, status: 'sent' }));
    await pause(delayMs);
    if (stop.signal.aborted) return;
    message.status = 'DELIVERED';
    message.price = PRICE;
    await emit(messageEvent({ ...base, status: 'delivered' }));
  }

  function schedule(message: MockMessage) {
    if (message.sandbox) return;
    const run: Promise<void> = progress(message)
      .catch((err) => log(`webhook delivery stopped: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => pending.delete(run));
    pending.add(run);
  }

  const requireProfile = (req: IncomingMessage): Profile | Reply => {
    const id = header(req, 'x-profile-id');
    const profile = id ? profiles.get(id) : undefined;
    return profile ?? notFound('The sender profile');
  };
  const isReply = (value: Profile | Reply): value is Reply => 'status' in value;

  function createProfile(req: IncomingMessage, body: Record<string, unknown>): Reply {
    const key = header(req, 'idempotency-key');
    const replay = key ? profileReplays.get(key) : undefined;
    if (replay) return { ...replay, note: 'replay' };

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const shortName = typeof body.short_name === 'string' ? body.short_name : '';
    const details: Record<string, string[]> = {};
    if (name === '') details.name = ['name is required.'];
    if (!SHORT_NAME.test(shortName)) details.short_name = ['short_name must be 3 to 11 characters: letters, numbers and spaces, with at least one letter.'];
    const number = numberRequest(body);
    Object.assign(details, number.details);
    if (Object.keys(details).length > 0) return failure(400, 'VALIDATION_001', 'The request did not pass validation.', details);

    const profile = addProfile({ id: randomUUID(), name, shortName });
    // A requested number is one number on the profile's US market. It is PROVISIONING until the activation time.
    if (number.requested) addSender(profile, 'US', 'TEN_DLC', 'ACTIVE', activationMs > 0 ? clock() + activationMs : null);
    // Like Sent, the create answers 202 while something is still provisioning and 201 when it is complete.
    const reply = success(number.requested && activationMs > 0 ? 202 : 201, { id: profile.id, name: profile.name, short_name: profile.shortName, api_key: profile.apiKey });
    if (key) profileReplays.set(key, reply);
    return reply;
  }

  const profileView = (profile: Profile) => ({ id: profile.id, name: profile.name, short_name: profile.shortName, channels: channelsOf(profile, clock()) });

  function listProfiles(req: IncomingMessage): Reply {
    const query = new URL(req.url ?? '/', 'http://mock.local').searchParams;
    const page = Math.max(1, Number(query.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.get('page_size')) || 20));
    // Newest first, like Sent.
    const all = [...profiles.values()].reverse();
    return success(200, {
      sender_profiles: all.slice((page - 1) * pageSize, page * pageSize).map(profileView),
      pagination: { page, page_size: pageSize, total_count: all.length, total_pages: Math.max(1, Math.ceil(all.length / pageSize)), has_more: page * pageSize < all.length },
    });
  }

  // A profile that is already there when the app starts to link it. It is made without an Idempotency-Key and without a request from the app.
  function addExistingProfile(body: Record<string, unknown>): Reply {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const shortName = typeof body.shortName === 'string' ? body.shortName : name.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 11).trim();
    const sender = typeof body.sender === 'string' ? body.sender.toUpperCase() : undefined;
    const details: Record<string, string[]> = {};
    if (name === '') details.name = ['name is required.'];
    if (!SHORT_NAME.test(shortName)) details.shortName = ['shortName must be 3 to 11 characters: letters, numbers and spaces, with at least one letter.'];
    if (body.sender !== undefined && !(sender && SENDER_STATUSES.includes(sender))) details.sender = [`sender must be one of ${SENDER_STATUSES.join(', ')}.`];
    if (Object.keys(details).length > 0) return failure(400, 'VALIDATION_001', 'The request did not pass validation.', details);
    const profile = addProfile({ id: randomUUID(), name, shortName });
    if (sender) addSender(profile, 'US', 'TEN_DLC', sender);
    return { status: 201, body: { ok: true, profile: { id: profile.id, name: profile.name, short_name: profile.shortName, sms_markets: profile.markets.size } } };
  }

  function sendMessage(req: IncomingMessage, body: Record<string, unknown>): Reply {
    const profile = requireProfile(req);
    if (isReply(profile)) return profile;
    const key = header(req, 'idempotency-key');
    const replayKey = key ? `${profile.id}|${key}` : undefined;
    const replay = replayKey ? messageReplays.get(replayKey) : undefined;
    if (replay) return { ...replay, note: 'replay' };

    const to = Array.isArray(body.to) ? body.to : [];
    const details: Record<string, string[]> = {};
    if (to.length === 0 || to.length > 1000 || !to.every((phone) => typeof phone === 'string' && E164.test(phone))) {
      details.to = ['to must list 1 to 1000 phone numbers in E.164 format, for example +15550100123.'];
    }
    const hasText = typeof body.text === 'string' && body.text.trim() !== '';
    const ref = body.template && typeof body.template === 'object' && !Array.isArray(body.template) ? (body.template as Record<string, unknown>) : null;
    if (!hasText && !ref) details.text = ['text is required.'];
    if (hasText && ref) details.template = ['Provide either text or template, not both.'];
    let template: MockTemplate | undefined;
    let rendered: string | null = null;
    if (ref && !hasText) {
      template = [...profile.templates.values()].find((t) => (typeof ref.id === 'string' && t.id === ref.id) || (typeof ref.name === 'string' && t.name === ref.name));
      if (!template) return notFound('The template');
      const parameters = ref.parameters && typeof ref.parameters === 'object' ? (ref.parameters as Record<string, unknown>) : {};
      const missing = template.variables.filter((v) => typeof parameters[v.name] !== 'string' || parameters[v.name] === '');
      if (missing.length > 0) details.parameters = missing.map((v) => `${v.name} is required.`);
      else rendered = renderSent(template, parameters as Record<string, string>);
    }
    if (Object.keys(details).length > 0) return failure(400, 'VALIDATION_001', 'The request did not pass validation.', details);

    const accepted = (to as string[]).map((phone) => {
      const message: MockMessage = {
        id: randomUUID(),
        profileId: profile.id,
        to: phone,
        status: 'QUEUED',
        price: null,
        sandbox: body.sandbox === true,
        templateId: template?.id ?? null,
      };
      messages.set(message.id, message);
      return message;
    });
    const reply = success(202, {
      recipients: accepted.map((m) => ({ message_id: m.id, to: m.to, channel: 'sms', body: rendered })),
      status: 'QUEUED',
      ...(template && { template_id: template.id, template_name: template.name }),
    });
    if (replayKey) messageReplays.set(replayKey, reply);
    return { ...reply, after: () => accepted.forEach(schedule) };
  }

  function setReplied(id: string, body: Record<string, unknown>): Reply {
    const profile = profiles.get(id);
    if (!profile) return notFound('The sender profile');
    const phone = typeof body.phone === 'string' ? body.phone : '';
    if (!E164.test(phone)) return failure(400, 'VALIDATION_001', 'The request did not pass validation.', { phone: ['phone must be in E.164 format, for example +15550100123.'] });
    profile.conversations.add(phone);
    return { status: 200, body: { ok: true, conversations: profile.conversations.size } };
  }

  function setTemplateStatus(profileId: string, templateId: string, body: Record<string, unknown>): Reply {
    const profile = profiles.get(profileId);
    const template = profile?.templates.get(templateId);
    if (!profile || !template) return notFound('The template');
    const status = typeof body.status === 'string' ? body.status.toUpperCase() : '';
    if (!TEMPLATE_STATUSES.includes(status)) {
      return failure(400, 'VALIDATION_001', 'The request did not pass validation.', { status: [`status must be one of ${TEMPLATE_STATUSES.join(', ')}.`] });
    }
    template.fixedStatus = status;
    return { status: 200, body: { ok: true, status } };
  }

  function setSender(id: string, body: Record<string, unknown>): Reply {
    const profile = profiles.get(id);
    if (!profile) return notFound('The sender profile');
    const country = typeof body.country === 'string' && /^[A-Za-z]{2}$/.test(body.country) ? body.country.toUpperCase() : '';
    const numberType = typeof body.numberType === 'string' && /^[A-Za-z_]{3,20}$/.test(body.numberType) ? body.numberType.toUpperCase() : '';
    const status = typeof body.status === 'string' ? body.status.toUpperCase() : '';
    const details: Record<string, string[]> = {};
    if (!country) details.country = ['country must be a two letter ISO code such as US.'];
    if (!numberType) details.numberType = ['numberType must be a name such as TEN_DLC.'];
    if (!SENDER_STATUSES.includes(status)) details.status = [`status must be one of ${SENDER_STATUSES.join(', ')}.`];
    if (Object.keys(details).length > 0) return failure(400, 'VALIDATION_001', 'The request did not pass validation.', details);
    addSender(profile, country, numberType, status);
    return { status: 200, body: { ok: true, channels: channelsOf(profile, clock()) } };
  }

  function setOrganization(body: Record<string, unknown>): Reply {
    const details: Record<string, string[]> = {};
    if (body.brand !== undefined && typeof body.brand !== 'boolean') details.brand = ['brand must be true or false.'];
    if (body.usNumber !== undefined && typeof body.usNumber !== 'boolean') details.usNumber = ['usNumber must be true or false.'];
    if (body.campaign !== undefined && !(typeof body.campaign === 'string' && CAMPAIGN_STATES.includes(body.campaign))) {
      details.campaign = [`campaign must be one of ${CAMPAIGN_STATES.join(', ')}.`];
    }
    if (Object.keys(details).length > 0) return failure(400, 'VALIDATION_001', 'The request did not pass validation.', details);
    if (typeof body.brand === 'boolean') organization.brand = body.brand;
    if (typeof body.usNumber === 'boolean') organization.usNumber = body.usNumber;
    if (typeof body.campaign === 'string') organization.campaign = body.campaign as OrganizationCampaign;
    return { status: 200, body: { ok: true, organization: { ...organization } } };
  }

  function control(method: string, parts: string[], body: Record<string, unknown>): Reply {
    if (method === 'GET' && parts.length === 2 && parts[1] === 'profiles') {
      return {
        status: 200,
        body: { profiles: [...profiles.values()].map((p) => ({ id: p.id, name: p.name, short_name: p.shortName, sms_markets: p.markets.size })) },
      };
    }
    if (method === 'POST' && parts.length === 2 && parts[1] === 'profiles') return addExistingProfile(body);
    if (method === 'POST' && parts.length === 2 && parts[1] === 'organization') return setOrganization(body);
    if (method === 'POST' && parts.length === 4 && parts[1] === 'profiles' && parts[3] === 'sender') return setSender(parts[2] as string, body);
    if (method === 'POST' && parts.length === 4 && parts[1] === 'profiles' && parts[3] === 'replied') return setReplied(parts[2] as string, body);
    if (method === 'POST' && parts.length === 5 && parts[1] === 'profiles' && parts[3] === 'templates') return setTemplateStatus(parts[2] as string, parts[4] as string, body);
    return notFound('The control route');
  }

  function route(req: IncomingMessage, method: string, parts: string[], body: Record<string, unknown>): Reply {
    if (parts[0] === '__mock') return control(method, parts, body);
    if (parts[0] !== 'v3') return notFound('The route');
    if (!header(req, 'x-api-key')) return failure(401, 'AUTH_001', 'The x-api-key header is missing.');

    const [, resource, id, extra] = parts;
    if (resource === 'sender-profiles' && !id && method === 'POST') return createProfile(req, body);
    if (resource === 'sender-profiles' && !id && method === 'GET') return listProfiles(req);
    if (resource === 'sender-profiles' && id && !extra && method === 'GET') {
      const profile = profiles.get(id);
      return profile ? success(200, profileView(profile)) : notFound('The sender profile');
    }
    if (resource === 'sender-profiles' && id && !extra && method === 'DELETE') {
      return profiles.delete(id) ? { status: 204 } : notFound('The sender profile');
    }
    if (resource === 'me' && !id && method === 'GET') {
      return success(200, { id: 'mock-organization', name: MOCK_ORGANIZATION_NAME, type: 'organization', profiles: [...profiles.values()].map((p) => ({ id: p.id, name: p.name, short_name: p.shortName })) });
    }
    if (resource === 'webhooks' && !id && method === 'GET') {
      const webhooks = webhookUrl
        ? [{ id: 'mock-webhook', display_name: 'Mock webhook', endpoint_url: webhookUrl, event_types: ['message'], is_active: true, is_inheritable: true, webhook_version: 2 }]
        : [];
      return success(200, { webhooks, pagination: { page: 1, page_size: 50, total_count: webhooks.length, total_pages: 1, has_more: false } });
    }
    if (resource === 'channels' && !id && method === 'GET') {
      if (!header(req, 'x-profile-id')) return success(200, organizationChannels(organization));
      const profile = requireProfile(req);
      return isReply(profile) ? profile : success(200, channelsOf(profile, clock()));
    }
    if (resource === 'templates' && !id && method === 'GET') return listTemplates(req);
    if (resource === 'templates' && !id && method === 'POST') return createTemplate(req, body);
    if (resource === 'templates' && id && !extra && method === 'GET') {
      const profile = requireProfile(req);
      if (isReply(profile)) return profile;
      const template = profile.templates.get(id);
      return template ? success(200, templateView(profile, template)) : notFound('The template');
    }
    if (resource === 'messages' && !id && method === 'POST') return sendMessage(req, body);
    if (resource === 'messages' && id && !extra && method === 'GET') {
      const profile = requireProfile(req);
      if (isReply(profile)) return profile;
      const message = messages.get(id);
      if (!message || message.profileId !== profile.id) return notFound('The message');
      return success(200, { id: message.id, status: message.status, channel: 'sms', phone: message.to, price: message.price });
    }
    return notFound('The route');
  }

  async function handler(req: IncomingMessage, res: ServerResponse) {
    const method = req.method ?? 'GET';
    const path = new URL(req.url ?? '/', 'http://mock.local').pathname;
    let reply: Reply;
    try {
      const body = method === 'POST' ? await readBody(req) : {};
      reply = route(req, method, path.split('/').filter(Boolean), body);
    } catch (err) {
      reply = err instanceof BodyError ? failure(err.status, 'VALIDATION_001', err.message) : failure(500, 'INTERNAL_001', 'The mock failed to handle the request.');
      if (!(err instanceof BodyError)) log(`error ${err instanceof Error ? err.message : String(err)}`);
    }

    const payload = reply.body === undefined ? undefined : JSON.stringify(reply.body);
    res.writeHead(reply.status, payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
    res.end(payload);
    log(`${method} ${path} ${reply.status}${reply.note ? ` (${reply.note})` : ''}`);
    reply.after?.();
  }

  const server = createServer((req, res) => void handler(req, res));

  return {
    server,
    handler: (req, res) => void handler(req, res),
    profiles,
    messages,
    organization,
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const bound = (server.address() as AddressInfo).port;
          resolve({ port: bound, url: `http://${host}:${bound}` });
        });
      });
    },
    async idle() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
    async close() {
      stop.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => (server.listening ? server.close(() => resolve()) : resolve()));
      await Promise.all([...pending]);
    },
  };
}

export function parseArgs(argv: string[]): { help: boolean; demo: boolean; unknown: string[] } {
  return {
    help: argv.includes('--help') || argv.includes('-h'),
    demo: argv.includes('--demo'),
    unknown: argv.filter((arg) => !['--help', '-h', '--demo'].includes(arg)),
  };
}

function integer(value: string | undefined, fallback: number, max: number): number | undefined {
  if (value === undefined || value.trim() === '') return fallback;
  return /^\d+$/.test(value.trim()) && Number(value) <= max ? Number(value) : undefined;
}

export async function start(argv: string[], env: Record<string, string | undefined>, log: (line: string) => void = console.log): Promise<{ code: number; mock?: MockSent }> {
  const args = parseArgs(argv);
  if (args.help) {
    log(USAGE);
    return { code: 0 };
  }
  if (args.unknown.length > 0) {
    log(`Unknown option: ${args.unknown.join(' ')}\n\n${USAGE}`);
    return { code: 1 };
  }
  const port = integer(env.MOCK_SENT_PORT, DEFAULT_PORT, 65535);
  const delayMs = integer(env.MOCK_DELAY_MS, DEFAULT_DELAY_MS, 60_000);
  const templateApprovalMs = integer(env.MOCK_TEMPLATE_APPROVAL_MS, DEFAULT_TEMPLATE_APPROVAL_MS, 3_600_000);
  const senderActivationMs = integer(env.MOCK_SENDER_ACTIVATION_MS, DEFAULT_SENDER_ACTIVATION_MS, 3_600_000);
  if (port === undefined) {
    log('MOCK_SENT_PORT must be a whole number between 0 and 65535.');
    return { code: 1 };
  }
  if (delayMs === undefined) {
    log('MOCK_DELAY_MS must be a whole number of milliseconds, 60000 at most.');
    return { code: 1 };
  }
  if (templateApprovalMs === undefined) {
    log('MOCK_TEMPLATE_APPROVAL_MS must be a whole number of milliseconds, 3600000 at most. Zero approves at once.');
    return { code: 1 };
  }
  if (senderActivationMs === undefined) {
    log('MOCK_SENDER_ACTIVATION_MS must be a whole number of milliseconds, 3600000 at most. Zero activates a requested number at once.');
    return { code: 1 };
  }

  const webhookUrl = env.MOCK_WEBHOOK_URL?.trim() || DEFAULT_WEBHOOK_URL;
  const webhookSecret = env.SENT_DM_WEBHOOK_SECRET?.trim() || undefined;
  const mock = createMockSent({ webhookUrl, webhookSecret, delayMs, templateApprovalMs, senderActivationMs, demoProfiles: args.demo, log });
  try {
    const { url } = await mock.listen(port);
    log('Mock Sent is a development stand in, not Sent. Nothing is delivered and state is kept in memory.');
    log(`Listening on ${url}`);
    log(`Start the app with SENT_BASE_URL=${url} and SENT_SANDBOX=false.`);
    log(webhookSecret ? `Webhooks go to ${webhookUrl}, ${delayMs} ms per step.` : 'SENT_DM_WEBHOOK_SECRET is not set, so no webhooks are sent and statuses stay queued.');
    log(templateApprovalMs === 0 ? 'New templates are approved immediately.' : `New templates stay PENDING for ${templateApprovalMs} ms, then become APPROVED.`);
    log(senderActivationMs === 0 ? 'A requested US number is active at once.' : `A requested US number stays PROVISIONING for ${senderActivationMs} ms, then becomes ACTIVE.`);
    if (args.demo) log(`Preloaded ${DEMO_TENANTS.length} demo profiles and an organization with a brand, a campaign and one US number.`);
    else log('The organization has no brand, no campaign and no US number. Change that with POST /__mock/organization.');
  } catch (err) {
    log(`Could not listen on port ${port}: ${err instanceof Error ? err.message : String(err)}`);
    return { code: 1 };
  }
  return { code: 0, mock };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, mock } = await start(process.argv.slice(2), process.env);
  if (!mock) process.exit(code);
  const shutdown = () => void mock.close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
