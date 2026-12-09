import { createHmac, randomUUID } from 'node:crypto';

// Shared by the Sent stand in (mock-sent.ts) and the status simulator (simulate.ts).
// The signature follows the Sent v2 webhook scheme that src/signature.ts verifies:
// the key is the base64 decoded secret (after an optional whsec_ prefix), the signed text is
// `${id}.${timestamp}.${body}` and the header value is `v1,<base64 hmac sha256>`.

export interface SignedHeaders {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
}

export function signWebhook(secret: string, body: string, options: { id?: string; timestamp?: number } = {}): SignedHeaders {
  const id = options.id ?? `msg_${randomUUID()}`;
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}` };
}

export interface MessageEventInput {
  messageId: string;
  // Lower case message status such as sent, delivered, read or failed.
  status: string;
  // The sender profile id. Sent reports it as payload.account_id.
  profileId: string;
  channel?: string;
  reasonCode?: string;
  reason?: string;
}

export interface WebhookEvent {
  field: 'message';
  event: string;
  payload: {
    message_id: string;
    message_status: string;
    channel: string;
    account_id: string;
    reason_code?: string;
    reason?: string;
  };
}

export function messageEvent(input: MessageEventInput): WebhookEvent {
  const status = input.status.toLowerCase();
  return {
    field: 'message',
    event: `message.${status}`,
    payload: {
      message_id: input.messageId,
      message_status: status.toUpperCase(),
      channel: input.channel ?? 'sms',
      account_id: input.profileId,
      ...(input.reasonCode && { reason_code: input.reasonCode }),
      ...(input.reason && { reason: input.reason }),
    },
  };
}

export interface PostResult {
  // The HTTP status of the receiver, or null when no answer arrived.
  status: number | null;
  // A short description of the failure when status is null.
  error?: string;
}

const POST_TIMEOUT_MS = 5000;

// Posts one signed event. It never throws: a refused connection or a timeout comes back as `error`.
export async function postEvent(url: string, secret: string, event: WebhookEvent, options: { fetch?: typeof fetch } = {}): Promise<PostResult> {
  const send = options.fetch ?? fetch;
  const body = JSON.stringify(event);
  try {
    const response = await send(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signWebhook(secret, body) },
      body,
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    await response.arrayBuffer().catch(() => undefined);
    return { status: response.status };
  } catch (err) {
    const cause = err instanceof Error ? (err.cause as { code?: string } | undefined)?.code : undefined;
    const message = err instanceof Error ? err.message : String(err);
    return { status: null, error: cause ? `${message} (${cause})` : message };
  }
}
