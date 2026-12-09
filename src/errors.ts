import SentDm from '@sentdm/sentdm';
import type { ApiErrorBody } from '../lib/client/types';

export interface Explained {
  status: number;
  message: string;
  code?: string;
  requestId?: string;
  fix?: string;
}

interface ErrorBody {
  error?: { code?: string; message?: string; details?: Record<string, string[]> };
  meta?: { request_id?: string };
}

const REASON_FIXES: Record<string, string> = {
  DELIVERY_003:
    "No sender on this profile reaches this country. A US number needs a US sender on the tenant's profile: add one with POST /v3/channels/sms and the x-profile-id header, or in the Sent dashboard.",
  DELIVERY_007: 'The recipient is not registered on this channel. Send to a number that can receive texts, or use another channel.',
  BUSINESS_003: 'The recipient opted out of messages from this sender. Do not send again unless they opt back in.',
  BUSINESS_004: 'The recipient opted out of messages from this sender. Do not send again unless they opt back in.',
  BUSINESS_029: 'The number the text was sent from is not an active sender. Wait until it shows ACTIVE under Channels in the Sent dashboard.',
  AUTH_005: 'The organization is not onboarded. Finish KYC and add a payment method in the Sent dashboard, then try again.',
  CHANNEL_007: "The profile's WhatsApp account has no phone number yet. Name one for the profile, then try again.",
  CONVERSATION_TEMPLATE_REQUIRED:
    'Free text only works after the contact has replied. Send with an approved template instead. A reply from the contact opens a conversation, and free text works inside it.',
  BUSINESS_005:
    'The template is not approved yet. Wait for the review to finish, or fix the template and submit it again. Check the status on the Templates page, and send only approved templates.',
};

// Codes that mean the tenant has no working sender, so the tenant needs attention.
export const SENDER_FAILURE_CODES: readonly string[] = ['DELIVERY_003', 'BUSINESS_029'];

export const NO_INHERIT_FIX = 'The organization has no registered brand or campaign to inherit. Open Platform setup for the exact steps.';

// Sent refuses an inherit request when the organization has nothing to inherit. Its wording names the brand or the campaign.
const NO_INHERIT = /no (?:brand|campaign) to inherit/i;

export function explainReasonCode(code: string | null | undefined): string | null {
  return (code && REASON_FIXES[code]) || null;
}

// The reasons Sent gives for refusing a request, as one readable text. Null when the error is not a 400 or 422.
export function sentRejection(err: unknown): string | null {
  if (!(err instanceof SentDm.BadRequestError || err instanceof SentDm.UnprocessableEntityError)) return null;
  const body = (err.error ?? {}) as ErrorBody;
  const details = Object.values(body.error?.details ?? {}).flatMap((list) => (Array.isArray(list) ? list : []));
  const parts = [body.error?.message, ...details].filter((part): part is string => typeof part === 'string' && part.trim() !== '').map((part) => part.trim());
  const sentences = [...new Set(parts)].map((part) => (/[.!?]$/.test(part) ? part : `${part}.`));
  return sentences.length > 0 ? sentences.join(' ') : null;
}

export function explainSentError(err: unknown): Explained | undefined {
  if (!(err instanceof SentDm.APIError)) {
    return undefined;
  }

  const body = (err.error ?? {}) as ErrorBody;
  const code = body.error?.code;
  const requestId = body.meta?.request_id;
  const detail = Object.values(body.error?.details ?? {})[0]?.[0];
  const reason = [body.error?.message, detail].filter(Boolean).join(': ');
  const fix = explainReasonCode(code) ?? undefined;
  const base = { code, requestId, fix };

  if (code === 'AUTH_005') {
    return { ...base, status: 502, message: 'Sent will not create profiles until the organization is onboarded.' };
  }
  if (err instanceof SentDm.APIConnectionError) {
    return { status: 503, message: 'Could not reach Sent. Check the network connection and try again.' };
  }
  if (err instanceof SentDm.AuthenticationError || err instanceof SentDm.PermissionDeniedError) {
    return { ...base, status: 502, message: 'Sent rejected the organization API key. Check SENT_DM_API_KEY.' };
  }
  if (err instanceof SentDm.NotFoundError) {
    return { ...base, status: 502, message: 'Sent could not find that profile or message.' };
  }
  if (err instanceof SentDm.RateLimitError) {
    return { ...base, status: 429, message: 'Sent is rate limiting requests. Try again in a moment.' };
  }
  if (err instanceof SentDm.BadRequestError || err instanceof SentDm.UnprocessableEntityError) {
    const nothingToInherit = NO_INHERIT.test([body.error?.message, ...Object.values(body.error?.details ?? {}).flat()].join(' '));
    return { ...base, ...(nothingToInherit && { fix: NO_INHERIT_FIX }), status: 400, message: `Sent rejected the request${reason ? `: ${reason}` : ''}` };
  }
  return { ...base, status: 502, message: `Sent returned an error${reason ? `: ${reason}` : ` (${err.status})`}` };
}

// An error that carries the HTTP answer. Handlers throw it, `createApi` turns it into an ApiErrorBody.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: { code?: string; fix?: string; extra?: Record<string, unknown> } = {},
  ) {
    super(message);
  }

  body(): ApiErrorBody & Record<string, unknown> {
    const { code, fix, extra } = this.details;
    return { error: this.message, ...(code && { code }), ...(fix && { fix }), ...extra };
  }
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
