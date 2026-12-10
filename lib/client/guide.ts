// What a first time user sees: the getting started steps, the empty state texts and the helpers behind them.
// Everything here is pure or takes its browser pieces as arguments, so the tests can run it.

export const GETTING_STARTED_KEY = 'multi-tenant-starter:getting-started-dismissed';

export interface GuideStep {
  title: string;
  detail: string;
  href?: string;
  linkText?: string;
}

export const GETTING_STARTED_STEPS: readonly GuideStep[] = [
  {
    title: 'Check Platform setup',
    detail: 'It shows whether the organization key, brand, campaign and webhook are ready. Fix anything blocked before creating a tenant.',
    href: '/operator/setup',
    linkText: 'Open Platform setup',
  },
  {
    title: 'Create a tenant',
    detail: 'Add a business. The platform creates its Sent sender profile, or links one your organization already has, and an owner login.',
    href: '/operator/tenants/new',
    linkText: 'Create a tenant',
  },
  {
    title: 'Share the owner password',
    detail: 'The one time password is shown once after the tenant is created. Copy it and pass it to the owner over a private channel.',
  },
  {
    title: 'The tenant creates a template',
    detail: 'The owner signs in, opens Templates and submits one. Sent must approve it before it can start a conversation.',
    href: '/tenant/login',
    linkText: 'Open the tenant sign in',
  },
  {
    title: 'The tenant sends',
    detail: 'The owner adds a contact on the Messages page, picks the approved template and sends. The status of each message updates as Sent reports it.',
    href: '/tenant',
    linkText: 'Open Messages',
  },
];

export const shouldShowGettingStarted = (input: { tenantCount: number; dismissed: boolean }): boolean => input.tenantCount === 0 && !input.dismissed;

// The part of Storage the guide uses. Reading or writing can throw when the browser blocks storage.
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readDismissed(store: KeyValueStore | null): boolean {
  try {
    return store?.getItem(GETTING_STARTED_KEY) === '1';
  } catch {
    return false;
  }
}

// Returns false when the choice could not be saved. The guide is still hidden for the rest of the visit.
export function writeDismissed(store: KeyValueStore | null): boolean {
  try {
    if (!store) return false;
    store.setItem(GETTING_STARTED_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

export function browserStorage(): KeyValueStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export interface EmptyState {
  title: string;
  next: string;
  href?: string;
  linkText?: string;
}

export const EMPTY_STATES = {
  tenants: {
    title: 'Create your first tenant',
    next: 'A tenant is one business customer. Creating it makes a Sent sender profile, or links an existing one, and an owner login.',
    href: '/operator/tenants/new',
    linkText: 'New tenant',
  },
  contacts: {
    title: 'No contacts yet',
    next: 'Use the form above to add the first contact, then pick them in Send a text. A number can also be typed straight into the send form.',
  },
  messages: {
    title: 'No messages yet',
    next: 'Send the first text with the form above. A first message needs an approved template.',
    href: '/tenant/templates',
    linkText: 'Open Templates',
  },
  templates: {
    title: 'No templates yet',
    next: 'Fill in the form below and submit it for review. Until a template is approved, a first message to a customer cannot be sent.',
  },
  usage: {
    title: 'No usage yet',
    next: 'Messages appear here by day once the first text is sent.',
    href: '/tenant',
    linkText: 'Open Messages',
  },
} as const satisfies Record<string, EmptyState>;

export interface CopyResult {
  ok: boolean;
  message: string;
}

export const COPY_OK = 'Copied to the clipboard.';
export const COPY_BLOCKED = 'Copy failed. The browser blocked the clipboard. Select the text and copy it by hand.';
export const COPY_UNAVAILABLE = 'Copying is not available in this browser or on this address. Select the text and copy it by hand.';

// `write` is the clipboard writer, or undefined when the browser has none, as on a page that is not served over https.
export async function copyText(write: ((text: string) => Promise<void>) | undefined, value: string): Promise<CopyResult> {
  if (!write) return { ok: false, message: COPY_UNAVAILABLE };
  try {
    await write(value);
    return { ok: true, message: COPY_OK };
  } catch {
    return { ok: false, message: COPY_BLOCKED };
  }
}

// Runs one task at a time. A call made while one is running does not start another and reports ran: false.
export function exclusive(): <T>(task: () => Promise<T>) => Promise<{ ran: true; value: T } | { ran: false }> {
  let busy = false;
  return async <T>(task: () => Promise<T>) => {
    if (busy) return { ran: false } as const;
    busy = true;
    try {
      return { ran: true, value: await task() } as const;
    } finally {
      busy = false;
    }
  };
}

// Moves keyboard focus to the first field the last validation marked invalid. Runs after the render that shows the errors.
export function focusFirstInvalid(form: HTMLFormElement | null): void {
  if (!form) return;
  setTimeout(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
}
