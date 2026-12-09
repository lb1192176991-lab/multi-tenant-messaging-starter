// The JSON contract between the API (src/api.ts) and the pages. Both sides import these types.
// Change them only together, and keep the SPEC and the tests in step.

export type TenantStatus = 'provisioning' | 'ready' | 'needs_attention' | 'failed';

export type MessageStatus = 'queued' | 'scheduled' | 'sent' | 'delivered' | 'read' | 'failed' | 'blocked' | 'filtered' | 'cancelled';

export type BillingMode = 'organization' | 'profile';
// Whether the app created the tenant's Sent profile or linked one that already existed.
export type ProfileOrigin = 'created' | 'linked';

export interface ApiErrorBody {
  error: string;
  code?: string;
  fix?: string;
}

export interface PublicConfig {
  platformName: string;
  sandbox: boolean;
  defaultCountryCode: string;
  homeCountry: string;
  privacyUrl: string;
  termsUrl: string;
  maxRecipients: number;
  maxTextLength: number;
}

export interface ChecklistItem {
  id: 'profile' | 'sender' | 'registration' | 'replies' | 'templates' | 'other_countries';
  title: string;
  state: 'done' | 'pending' | 'blocked';
  detail: string;
  fix?: string;
  code?: string;
}

export interface SenderSummary {
  country: string;
  numberType: string;
  status: string;
  numbers: number;
}

export interface Readiness {
  checkedAt: string;
  canSendHome: boolean;
  canReceiveReplies: boolean;
  senders: SenderSummary[];
  items: ChecklistItem[];
}

export interface UsageDay {
  day: string;
  sent: number;
  delivered: number;
  failed: number;
  price: number;
}

export interface UsageTotals {
  sent: number;
  delivered: number;
  failed: number;
  price: number;
}

export interface MessageView {
  id: string;
  phone: string;
  contactName: string | null;
  body: string;
  channel: string | null;
  status: MessageStatus;
  reasonCode: string | null;
  reason: string | null;
  fix: string | null;
  price: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContactView {
  id: string;
  name: string;
  phone: string;
  createdAt: string;
}

export interface TenantSummary {
  id: string;
  name: string;
  shortName: string;
  status: TenantStatus;
  statusDetail: string;
  profileId: string | null;
  ownerEmail: string | null;
  inheritCompliance: boolean;
  // Whether a US number was requested from Sent when the profile was created.
  usNumber: boolean;
  // A linked tenant uses a profile that already existed. Its compliance, billing and US number are managed at Sent, so the
  // three values above describe nothing for it and are not shown.
  profileOrigin: ProfileOrigin;
  billing: BillingMode;
  createdAt: string;
  usage30d: UsageTotals;
}

export interface OperatorTotals {
  tenants: number;
  ready: number;
  needsAttention: number;
  provisioning: number;
  failed: number;
  usage30d: UsageTotals;
}

export interface TenantUserView {
  id: string;
  email: string;
  createdAt: string;
}

export interface TenantDetail extends TenantSummary {
  failureReason: string | null;
  readiness: Readiness | null;
  usageByDay: UsageDay[];
  recentMessages: MessageView[];
  users: TenantUserView[];
}

export interface TenantList {
  tenants: TenantSummary[];
  totals: OperatorTotals;
}

// Creates a tenant with a new Sent profile. `existingProfileId` is absent.
export interface CreateNewProfileRequest {
  name: string;
  shortName: string;
  ownerEmail: string;
  inheritCompliance: boolean;
  billing: BillingMode;
  // Optional. Absent means false. True needs inheritCompliance: true.
  usNumber?: boolean;
  existingProfileId?: never;
}

// Links a profile that already exists in the organization. The profile keeps its own settings, so the three options of a new
// profile are not accepted here.
export interface LinkProfileRequest {
  name: string;
  shortName: string;
  ownerEmail: string;
  existingProfileId: string;
  inheritCompliance?: never;
  billing?: never;
  usNumber?: never;
}

export type CreateTenantRequest = CreateNewProfileRequest | LinkProfileRequest;

export interface CreateTenantResponse {
  tenant: TenantSummary;
  ownerPassword: string;
}

// A profile of the organization that no tenant of this platform uses yet. Sent has no status on the profile itself, so
// `status` is the best state of its text senders: ACTIVE, PROVISIONING, PENDING_REVIEW and so on, or NO_SENDER.
export interface UnlinkedProfile {
  id: string;
  name: string;
  shortName: string | null;
  status: string;
  // The state of its US sender, or null when it has none.
  usSender: string | null;
}

export interface UnlinkedProfiles {
  profiles: UnlinkedProfile[];
}

// The answer to deleting a tenant. `profileDeleted` is false for a linked tenant, whose profile stays on Sent.
export interface DeleteTenantResponse {
  ok: true;
  profileDeleted: boolean;
  message: string;
}

export interface TenantMe {
  tenant: { id: string; name: string; shortName: string; status: TenantStatus };
  user: { id: string; email: string };
  sandbox: boolean;
  platformName: string;
}

// Exactly one of `text` and `templateId` is set. A template send also carries a value for every variable.
export interface SendRequest {
  contactIds?: string[];
  phones?: string[];
  text?: string;
  templateId?: string;
  parameters?: Record<string, string>;
}

export type TemplateStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'OTHER';

export interface TemplateView {
  id: string;
  name: string;
  status: TemplateStatus;
  // The readable text, with each variable written as {{variable_name}}.
  body: string;
  variables: string[];
  createdAt: string | null;
}

export interface CreateTemplateRequest {
  name: string;
  body: string;
}

export interface SendResult {
  accepted: number;
  messages: MessageView[];
  skipped: { phone: string; reason: string }[];
}

export interface MessagePage {
  items: MessageView[];
  nextCursor: string | null;
}

export interface UsageReport {
  days: UsageDay[];
  totals: UsageTotals;
}

export type PlatformSetupId = 'key' | 'brand' | 'campaign' | 'us_number' | 'webhook' | 'webhook_secret' | 'sandbox';

export interface PlatformSetupItem {
  id: PlatformSetupId;
  title: string;
  state: 'done' | 'pending' | 'blocked';
  detail: string;
  fix?: string;
}

// What the organization still needs before tenants can be created and can reach phones. Every item is read from Sent
// on its own, so one failed read changes only that item.
export interface PlatformSetup {
  checkedAt: string;
  // The organization name from Sent, or null when it was not read.
  organizationName: string | null;
  sandbox: boolean;
  // The address Sent must post webhooks to, which the webhook item is checked against.
  webhookAddress: string;
  // False when the key, the brand, the webhook or its secret blocks. A missing campaign does not block, it only
  // keeps tenants from getting a US number.
  canCreateTenants: boolean;
  // The organization brand and campaign are both done, so a tenant can request a US number with its profile.
  canRegisterUsNumbers: boolean;
  items: PlatformSetupItem[];
  // The items that could not be read from Sent. They are pending, and say so.
  unread: PlatformSetupId[];
  // Exact commands and settings the open items ask for, ready to copy.
  commands: string[];
  note?: string;
}
