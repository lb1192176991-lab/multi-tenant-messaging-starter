// The rules a template draft must pass before it goes to Sent, written once for the API and the Templates page.
// Sent applies the same rules when it reviews a body, so a draft that passes here is not refused for its shape.
// The API stays the source of truth. This file has no imports so that the browser bundle can use it.

export const TEMPLATE_NAME = /^[a-z][a-z0-9_]{2,39}$/;
export const VARIABLE_NAME = /^[a-z][a-z0-9_]{0,29}$/;
export const BODY_MIN = 20;
export const BODY_MAX = 1000;
// Sent caps the body at 1024 characters after each variable is written as {{index:variable}}.
export const SENT_BODY_MAX = 1024;
export const MAX_VARIABLES = 8;
export const MAX_VALUE_LENGTH = 200;

// Everything between a pair of braces, valid or not, so that a mistake can be named.
const BRACES = /\{\{([^{}]*)\}\}/g;
const SENT_VARIABLE = /\{\{(\d+):variable\}\}/g;

export const RESERVED_PREFIX = 'sent_';

export const TEMPLATE_RULES: readonly string[] = [
  `Use ${BODY_MIN} to ${BODY_MAX} characters.`,
  `Write each variable as {{name}}. A name has lowercase letters, digits and underscores, starts with a letter and has at most 30 characters.`,
  `Use 1 to ${MAX_VARIABLES} variables, and use each one once.`,
  'Put at least one letter before the first variable and after the last one. Punctuation alone does not count.',
  'Write at least 2 words for every variable, plus one more. The variables themselves are not words.',
  'Never put two variables next to each other with only spaces between them.',
  'Leave no more than two line breaks in a row and no more than four spaces in a row.',
];

export function templateNameProblem(name: string): string | null {
  if (name.toLowerCase().startsWith(RESERVED_PREFIX)) return `Names that start with ${RESERVED_PREFIX} are reserved by Sent. Choose another name.`;
  if (!TEMPLATE_NAME.test(name)) return 'Use 3 to 40 characters for the name: lowercase letters, digits and underscores, starting with a letter. For example appointment_reminder.';
  return null;
}

export const normalizeBody = (raw: string): string => raw.replace(/\r\n?/g, '\n').trim();

const hasControl = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code < 0x20 && code !== 0x0a) || code === 0x7f) return true;
  }
  return false;
};

export interface BodyAnalysis {
  // The body after line endings were unified and the ends were trimmed.
  body: string;
  // The distinct variable names in order of appearance. Only valid names are listed.
  variables: string[];
  // Every rule the body breaks, as plain sentences. Empty when the body can be sent to Sent.
  problems: string[];
}

export function findVariables(body: string): string[] {
  const names: string[] = [];
  for (const match of body.matchAll(BRACES)) {
    const name = match[1] ?? '';
    if (VARIABLE_NAME.test(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

// Every name between braces in a body that came from Sent, valid or not, once each and in order.
export function tokensOf(body: string): string[] {
  const names: string[] = [];
  for (const match of body.matchAll(BRACES)) {
    const name = match[1] ?? '';
    if (name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

export function analyzeBody(raw: string): BodyAnalysis {
  const body = normalizeBody(raw);
  const problems: string[] = [];
  const found = [...body.matchAll(BRACES)].map((match) => match[1] ?? '');
  const variables = findVariables(body);

  if (body.length < BODY_MIN) problems.push(`The text is ${body.length} characters. Use at least ${BODY_MIN}.`);
  if (body.length > BODY_MAX) problems.push(`The text is ${body.length} characters. Use at most ${BODY_MAX}.`);
  if (hasControl(body)) problems.push('The text contains control characters such as tabs. Remove them. Line breaks are fine.');

  for (const name of found) {
    if (!VARIABLE_NAME.test(name)) {
      problems.push(`{{${name.slice(0, 40)}}} is not a valid variable. Use lowercase letters, digits and underscores, start with a letter and use at most 30 characters, for example {{customer_name}}.`);
      break;
    }
  }
  if (body.replace(BRACES, '').match(/[{}]/)) problems.push('Curly braces are only for variables, written like {{customer_name}}. Remove the stray brace.');

  const repeated = found.filter((name, index) => VARIABLE_NAME.test(name) && found.indexOf(name) !== index);
  if (repeated.length > 0) problems.push(`Use each variable once. {{${repeated[0]}}} appears more than once.`);
  if (found.length === 0) problems.push('Add at least one variable, for example {{customer_name}}.');
  if (found.length > MAX_VARIABLES) problems.push(`The text has ${found.length} variables. Use at most ${MAX_VARIABLES}.`);

  if (found.length > 0) {
    const parts = body.split(BRACES).filter((_, index) => index % 2 === 0);
    const first = parts[0] ?? '';
    const last = parts[parts.length - 1] ?? '';
    if (!/\p{L}/u.test(first)) problems.push('Start with some words before the first variable. At least one letter must come before it.');
    if (!/\p{L}/u.test(last)) problems.push('End with some words after the last variable. Punctuation alone does not count, so add at least one letter.');
    if (parts.slice(1, -1).some((part) => part.trim() === '')) problems.push('Two variables sit next to each other. Put words between them.');
    const words = parts.join(' ').split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
    const needed = 2 * found.length + 1;
    if (words < needed) problems.push(`The text has ${words} words besides the variables. With ${found.length} ${found.length === 1 ? 'variable' : 'variables'} it needs at least ${needed}.`);
  }

  if (/\n{3,}/.test(body)) problems.push('The text has more than two line breaks in a row. Remove the extra blank lines.');
  if (/ {5,}/.test(body)) problems.push('The text has more than four spaces in a row. Remove the extra spaces.');

  const sentLength = toSentBody(body, variables).length;
  if (body.length <= BODY_MAX && sentLength > SENT_BODY_MAX) {
    problems.push(`Sent writes each variable as {{0:variable}}, which makes the text ${sentLength} characters. The limit is ${SENT_BODY_MAX}. Shorten the text.`);
  }
  return { body, variables, problems };
}

// {{customer_name}} becomes {{0:variable}}, numbered in order of first appearance.
export function toSentBody(body: string, variables: readonly string[]): string {
  return body.replace(BRACES, (whole, name: string) => {
    const index = variables.indexOf(name);
    return index === -1 ? whole : `{{${index}:variable}}`;
  });
}

// The reverse of toSentBody. `names` maps the variable index to its name.
export function fromSentBody(template: string, names: ReadonlyMap<number, string>): string {
  return template.replace(SENT_VARIABLE, (_whole, index: string) => `{{${names.get(Number(index)) ?? `variable_${index}`}}}`);
}

export function renderTemplate(body: string, parameters: Readonly<Record<string, string>>): string {
  return body.replace(BRACES, (whole, name: string) => (Object.hasOwn(parameters, name) ? (parameters[name] as string) : whole));
}

const SAMPLES: Record<string, string> = {
  customer_name: 'Emily',
  first_name: 'Emily',
  name: 'Emily',
  business_name: 'Maple Street Dental',
  visit_time: 'Friday at 3 pm',
  date: 'March 14',
  time: '3 pm',
};

// Sent wants an example value for every variable when it reviews the template.
export function sampleValue(name: string): string {
  const known = SAMPLES[name];
  if (known) return known;
  const words = name.replace(/_+/g, ' ').trim();
  return words === '' ? 'Sample' : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

// A value for a variable in a send: 1 to 200 characters without control characters.
export function valueProblem(name: string, value: unknown): string | null {
  if (typeof value !== 'string') return `The value for ${name} must be text.`;
  if (value.trim() === '') return `Enter a value for ${name}.`;
  if (value.length > MAX_VALUE_LENGTH) return `The value for ${name} is ${value.length} characters. Use at most ${MAX_VALUE_LENGTH}.`;
  if (hasControl(value) || value.includes('\n')) return `The value for ${name} contains control characters or line breaks. Remove them.`;
  return null;
}

export interface BodySegment {
  // Where the segment starts in the body, which is also a stable key.
  at: number;
  text: string;
  // The variable name when the segment is a {{name}} token, otherwise null.
  variable: string | null;
}

// Cuts a readable body into plain text and variable tokens, for highlighting and for the live preview.
export function splitVariables(body: string): BodySegment[] {
  const segments: BodySegment[] = [];
  let last = 0;
  for (const match of body.matchAll(BRACES)) {
    const at = match.index ?? 0;
    if (at > last) segments.push({ at: last, text: body.slice(last, at), variable: null });
    segments.push({ at, text: match[0], variable: match[1] ?? '' });
    last = at + match[0].length;
  }
  if (last < body.length) segments.push({ at: last, text: body.slice(last), variable: null });
  return segments;
}
