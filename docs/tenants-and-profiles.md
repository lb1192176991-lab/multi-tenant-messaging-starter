# Tenants and sender profiles

How a tenant maps to a Sent sender profile, what a profile inherits from the organization and what it does not, and which code does the work.

## The model

Sent has one organization per account, and an organization holds many sender profiles. A sender profile is a customer of the organization. It has its own contacts, templates and sender, and optionally its own billing and its own 10DLC brand and campaign. This app maps one tenant to one sender profile.

| In this app | At Sent |
| --- | --- |
| The operator | The organization, reached with the organization API key |
| A tenant such as Maple Street Dental | One sender profile, stored as `tenants.profile_id` |
| A tenant user | Nothing. Users exist only in this app's database |
| A tenant's contacts | Rows in this app's `contacts` table, scoped by `tenant_id` |
| A text sent by a tenant | One `messages.send` request for one recipient, carrying `x-profile-id: <profile id>` |

A tenant gets its profile in one of two ways: the app creates it, or the operator links one that already exists in the organization ([below](#creating-or-linking-a-profile)). Either way the tenant row holds the profile id and, in `profile_origin`, which of the two it was.

Sent returns the profile id when the profile is created. The app keeps it, and Sent puts the same id in `payload.account_id` of every webhook about that profile. That value ties the outgoing request and the incoming event to the same tenant.

## What a profile inherits

| Item | Behavior |
| --- | --- |
| Sender (the numbers and sender IDs that texts leave from) | Never inherited. Every profile needs its own |
| Contacts | Never inherited or shared between profiles. The organization sees all of them |
| Templates | Never inherited or shared between profiles. The organization sees all of them. A new profile has only three system templates (`Auto-Reply (HELP)`, `Auto-Reply (OPT_IN)`, `Auto-Reply (OPT_OUT)`), which the app hides |
| 10DLC brand and campaign | Inherited or owned. Inheriting takes all of the organization's. A profile with its own brand cannot inherit the campaign |
| Billing | Inherited from the organization, or owned by the profile |

The create form maps to these rules:

| Form choice | Request sent to Sent | Effect |
| --- | --- | --- |
| Brand and campaign: use the organization's (`inheritCompliance: true`) | `compliance: { brand: { inherit: true }, campaign: { inherit: true } }` | No separate 10DLC registration for the tenant |
| Brand and campaign: register separately (`inheritCompliance: false`) | The `compliance` field is left out | The profile starts with neither. A brand and a campaign must be registered for it before it can send to US numbers |
| Billing: organization (`billing: "organization"`) | `billing: { inherit: true }` | Usage is billed to the organization |
| Billing: profile (`billing: "profile"`) | The `billing` field is left out | The profile pays first, and Sent bills the organization for what the profile's balance cannot cover. Add a payment method to the profile in Sent |
| US number: none (`usNumber: false`, the default) | The `channels` field is left out | The profile has no sender. Add one later in the Sent dashboard or with `POST /v3/channels/sms` |
| US number: request one (`usNumber: true`) | `channels: { sms: { country: 'US', number_type: 'TEN_DLC' } }` next to the inherited `compliance` | Sent assigns one number to the profile. The create can answer 202 while it does. The number can cost money |

`createProfile` in [`src/sent.ts`](../src/sent.ts) builds the request, and `tests/sent.test.ts` checks the exact body.

The app creates profiles with `POST /v3/sender-profiles`, the endpoints Sent documents for platforms, and deletes the ones it created with `DELETE /v3/sender-profiles/{id}`. It does not call the deprecated `/v3/profiles` endpoints or their completion step. A new profile is complete when it is created: Sent answers 201 when nothing is left to provision and 202 while a requested number is still being set up, and both answers carry the profile id. The answer also carries an `api_key` that Sent shows once. The app does not keep or log it, because it calls Sent with the organization key and the profile's `x-profile-id` header. A profile has no sender of its own until `usNumber` is requested, so it reaches only the countries where Sent runs a shared route, and a US text from it fails with `DELIVERY_003`. Templates are per profile and each one needs review.

A US number is a `TEN_DLC` sender, and `TEN_DLC` needs the brand to be inherited or owned. This app only inherits, so `usNumber: true` is accepted only with `inheritCompliance: true`. `parseNewTenant` in [`src/tenants.ts`](../src/tenants.ts) refuses the other combination with 400 and the sentence "A US number needs the organization's brand and campaign. Turn on the organization's registration or leave the US number off.", before the database or Sent is touched. The form shows the same sentence from `validateUsNumber` in [`lib/client/validate.ts`](../lib/client/validate.ts), and choosing the number locks the registration choice to the organization's. A profile that inherits the campaign keeps one number. The choice is stored in the `us_number` column of `tenants`, which a database created before that column existed gets when the store opens it (`PRAGMA table_info` then `ALTER TABLE` on SQLite, `ADD COLUMN IF NOT EXISTS` on Postgres), with old rows reading false. A retry after a failed create asks for the number again under a new idempotency key.

## The sender is the part that blocks sending

A new profile has no sender. Without a dedicated sender a profile only reaches countries where Sent runs a shared route, and the US is not one of them. A send to a US number from such a profile is accepted by Sent and then ends `FAILED` with `DELIVERY_003`.

A tenant that texts US numbers needs a US sender, and for 10DLC that sender needs a registered brand and campaign (the organization's when the profile inherits them, or its own). Sent states that a US 10DLC registration takes 1 to 7 business days, so a new US tenant is usually not ready on the day it is created.

The app shows this in three places:

- The readiness checklist in [`src/readiness.ts`](../src/readiness.ts) reads the profile's channels and shows the sender and registration state with the next step.
- A tenant whose profile cannot send to `HOME_COUNTRY` has the status `needs_attention`, and the tenant inbox shows a notice linking to the checklist.
- A message that fails with `DELIVERY_003` or `BUSINESS_029` shows the fix sentence from `explainReasonCode` in [`src/errors.ts`](../src/errors.ts) and moves the tenant to `needs_attention`.

To add a sender to a profile, call `POST /v3/channels/sms` with the profile's `x-profile-id` header, or use the Sent dashboard.

With `usNumber: true` the number is requested in the create call. Sent answers 201 when the profile is complete and 202 while something is still provisioning. The number then appears in `GET /v3/channels` with the profile's `x-profile-id` as an `sms` market with its status and numbers. While the market or its number is `PROVISIONING`, the Sender item is pending with the 1 to 7 business day note. A market with status `ACTIVE` and an `ACTIVE` number gives `canSendHome` true, and the tenant becomes `ready` after the next readiness read, which Refresh readiness forces. A number that Sent still owes on an `ACTIVE` market also reads pending, not blocked.

## Creating a profile

`POST /api/operator/tenants` runs this sequence in `create` and `provision` in [`src/tenants.ts`](../src/tenants.ts):

1. Validate the input. The business name is 2 to 40 characters. The sender name is 3 to 11 letters, numbers or spaces with at least one letter. The owner email must look like an email address.
2. Insert the tenant row (`provisioning`) and its owner user in one transaction. The business name, the sender name (compared without case and extra spaces) and the owner email must be unique. A duplicate answers 409 with `name_taken`, `short_name_taken` or `email_taken` before Sent is called, so two tenants with the same sender name never reach Sent.
3. Call Sent with the idempotency key `tenant-<tenant id>-create-<attempt>`. The attempt counter grows on every retry, so a retry is a new request to Sent.
4. Save the profile id. Sent answers 201 when the profile is complete and 202 when something is still provisioning. On 202 the tenant stays `provisioning` until a readiness check runs.
5. Read the readiness once, best effort, and set the status.

The organization must be onboarded before it can create profiles: KYC done and a payment method on file. Otherwise Sent answers `AUTH_005`, and the app shows "Sent will not create profiles until the organization is onboarded" with the fix "Finish KYC and add a payment method in the Sent dashboard, then try again."

If Sent refuses, the tenant is marked `failed`, the API answers 502 with the failed tenant, and no profile id is stored. If Sent succeeds and saving the id fails, the app deletes the new profile again. If that delete also fails, the tenant is marked `failed` and `failureReason` carries the profile id, so the operator can delete it by hand in the Sent dashboard before retrying.

In sandbox mode (`SENT_SANDBOX=true`) the create call carries `sandbox: true` and the answers are sample data. If Sent returns no id for a sandbox create, the app uses a local id of the form `sandbox-<uuid>`. Deleting a tenant with such an id in sandbox mode makes no request to Sent.

## Creating or linking a profile

Create a new profile when the customer is not on Sent yet. The app makes the profile, and the form decides its registration, billing and whether to request a US number.

Link an existing profile when the platform already has customers on Sent and the profile is already set up: it may have an active sender and approved templates that took days to get. Linking reuses all of that. In the operator console choose Link an existing Sent profile, or send `existingProfileId` to `POST /api/operator/tenants`. The sequence differs from a create in these steps:

1. The business name, sender name and owner email are validated as usual. `existingProfileId` must look like a profile id. `inheritCompliance`, `billing` and `usNumber` must be absent, otherwise the answer is 400 and nothing is called, because they describe a profile that is being created.
2. The app lists the organization's profiles at Sent and looks for the id (`GET /v3/sender-profiles`, read only). An id that is not there answers 404 `profile_not_found`. If another tenant already holds the profile the answer is 409 `profile_linked`. No create call is made.
3. The tenant is stored with the profile id and `profile_origin = 'linked'` in one transaction, together with its owner. The unique index on `profile_id` settles a race between two links of the same profile.
4. The first readiness check runs and sets the status. The owner login and the one time password work as for a created tenant.

From then on a linked tenant is treated like any other. Readiness, templates, sends, usage and webhooks all go through its profile id, so the tenant sees the templates of that profile and its webhooks arrive with `payload.account_id` equal to it.

The `GET /api/operator/profiles` list offers only profiles that no tenant uses. Sent keeps no status on a profile, so each entry shows the best state of its text senders (`ACTIVE`, `PROVISIONING`, `NO_SENDER` and so on) and the state of its US sender. The list stops at 1000 profiles.

Limits of a linked profile:

- It keeps its own settings. The app does not change its registration, billing, sender or templates, and the detail page shows them as Set on the Sent profile instead of showing a choice this app never made. The stored `inheritCompliance`, `billing` and `usNumber` of a linked tenant are fixed placeholders and mean nothing. The readiness Registration item reads the profile's own market.
- The tenant name and sender name are this platform's. They can differ from the profile's name at Sent, and the app never writes them to Sent.
- If the profile is deleted at Sent, the tenant stays here. Sent decides what its calls answer for that profile, so delete the tenant to clean up.
- One profile belongs to one tenant of this platform.

## Statuses

| Status | Meaning | How it is reached |
| --- | --- | --- |
| `provisioning` | The row exists and the profile is being created, Sent answered 202, or the readiness has not been read yet | Set when creation starts. It stays when Sent answers 202 or the first readiness read fails |
| `ready` | The profile exists and its readiness says it can send to `HOME_COUNTRY` | A readiness check finds an active sender and the last 10 messages show no sender failure |
| `needs_attention` | The profile exists but cannot send to `HOME_COUNTRY` yet | A readiness check finds no usable sender, or one of the last 10 messages failed with `DELIVERY_003` or `BUSINESS_029`. `statusDetail` holds one sentence with the next step |
| `failed` | Creating the profile failed | Sent refused the create, or the profile could not be saved. The row stays visible with `failureReason` and a Retry action |

`computeStatus` in [`src/tenants.ts`](../src/tenants.ts) recomputes the status when the operator refreshes readiness, when the operator opens a tenant page with no cached readiness (the page asks for a fresh one once), when a tenant opens the readiness page with no cached value, and after a send or a webhook that reports a sender failure code. The readiness read is cached for 60 seconds per profile.

Retry (`POST /api/operator/tenants/:id/retry`) only works for a `failed` tenant that has no profile id. Any other state answers 409 `not_retryable`.

In sandbox mode the app shows a marked sample checklist in which the sender is missing, so a sandbox tenant has the status `needs_attention`. [going-live.md](going-live.md#5-test-in-sandbox-first) lists the other sandbox behavior.

## Deleting a tenant

A linked tenant is different: the app never calls Sent's profile delete for it. The delete only unlinks, which removes the tenant, its users, contacts and messages here and ends its sessions. The profile, its templates and its history stay on Sent, and the profile can be linked again. The answer is `{ "ok": true, "profileDeleted": false, "message": "..." }`, and the console shows that message. For a created tenant `profileDeleted` is `true`. The rule is enforced by `profile_origin` in `remove` and again in the one function that deletes a profile, and a stored value other than `created` is read as linked.

For a created tenant, `DELETE /api/operator/tenants/:id` deletes the Sent profile first. Sent performs a soft delete and answers 204, and a 404 counts as already deleted. Only then does the app delete the tenant and everything it owns (users, contacts, messages). If Sent refuses, the tenant is kept and the API answers 502 with the explained error, so the app never loses the link to a profile that still exists. Deleting a tenant ends its sessions at once, because every tenant request checks that the user and tenant rows exist.

If the tenant requested a US number, deleting the profile releases that number to Sent's pool. The confirmation dialog says so, and a released number cannot be promised back to this account.

## The per profile API key

Sent returns an `api_key` for the new profile in the create response, once. This app discards it: it is not read, stored or logged. The app calls Sent with the organization key and an `x-profile-id` header, and the `ProfileApi` object in [`src/sent.ts`](../src/sent.ts) always adds that header, so tenant code cannot send a request for a profile without it.

Consequences:

- One secret to protect and rotate, and nothing per tenant to store.
- A leak of the organization key reaches every profile. A per profile key would limit a leak to one tenant.

The per profile key pattern, which this repository does not implement:

1. Read `data.api_key` from the create response and store it encrypted, for example with a key held in a secrets manager or the host's key service. Never store it in plain text and never log it.
2. Build one Sent client per tenant from that key and call Sent without `x-profile-id`.
3. Provide a way to rotate the key and to recover when the encrypted value is lost. The key cannot be read again, so a lost key means creating a new one.

That would replace the body of `forProfile` in `createSent` and add an encrypted column to the `tenants` table. Nothing else changes, because tenant code only sees the `ProfileApi` interface.

## Templates are per profile

Templates are never inherited, so each tenant lists and creates its own through `ProfileApi` (`listTemplates`, `retrieveTemplate`, `createTemplate`, always with `x-profile-id`). A tenant's template routes read only that tenant's profile, so a template id of another tenant is not in the list and answers 404 on a send.

Sent allows free text only inside an open conversation window. A first message to a customer must use an approved template, and free text to a contact that has not replied is accepted and then blocked with `CONVERSATION_TEMPLATE_REQUIRED`. The app creates a `UTILITY` template in `en_US` with a `multiChannel` body, because Sent refuses a body with only `sms` (400 `VALIDATION_001`). The template starts `PENDING`. The app reads the status live from Sent, caches the list for 60 seconds per profile, and refuses a send with a template that is not approved (409 `template_not_approved`), because Sent accepts such a send with 202 and then blocks it with `BUSINESS_005`. The rules a body must follow are in [`lib/client/template-draft.ts`](../lib/client/template-draft.ts), and the service is in [`src/templates.ts`](../src/templates.ts).

## Webhooks and attribution

`POST /webhooks/sent` is the only endpoint Sent calls. One webhook registered with `npm run setup:webhook` receives message events for the organization and for every profile (it is created with `event_types: ['message']` and `is_inheritable: true`). The handler is [`src/webhook.ts`](../src/webhook.ts).

- Signature. Verified as described in [security.md](security.md#webhook-verification). A missing `SENT_DM_WEBHOOK_SECRET` answers 503, an invalid signature 401, invalid JSON 400 and a body over 100 KB 413. On 2026-12-07 a real webhook arrived with the v2 headers and verified.
- Replay. The event id is claimed before processing. A repeated id answers `200 {"received":true,"duplicate":true}`. If processing fails, the claim is released and the answer is 500, so Sent delivers the event again. Claimed ids are pruned after 30 days.
- Attribution. For an event about one of the organization's profiles, `payload.account_id` is the profile id. The app finds the tenant by that id and updates the message by `(tenant_id, sent_message_id)` only, so an event can never change another tenant's message. On the real API `payload.account_id` equaled the profile id.
- Early events. A status event can arrive before the send call has returned and the message row has its Sent id. The status is kept in `pending_status` and applied when the id is saved.
- Status order. Statuses only move forward. `queued`, `scheduled` and `sent` never replace a later state. `delivered` and `read` are final against everything except `read`, and `read` may follow `delivered`. A terminal failure (`failed`, `blocked`, `filtered`, `cancelled`) can still be followed by `delivered`, because a route can fall back.
- Price. When a `delivered` event is applied, the app reads the message once from Sent to get the price. A failure of that read never fails the webhook.
- Sender failures. A message that fails with `DELIVERY_003` or `BUSINESS_029` makes the app re-evaluate the tenant status.
- Unattributed events. An event whose `account_id` is not a known profile is stored in `unattributed_events` (the newest 500, each body capped at 20,000 characters), acknowledged with `200 {"received":true,"ignored":true}` and never attributed to a tenant. No page shows them, so query the table to inspect them.
- Outbound only. `message.received` events and any field other than `message` are acknowledged and ignored.

## The readiness checklist

The checklist answers one question for a tenant: can this profile send, and what is missing. [`src/readiness.ts`](../src/readiness.ts) builds it. In sandbox mode neither the channels call nor the templates call is made, and a marked sample is returned.

| Item | Done when | Otherwise |
| --- | --- | --- |
| Profile | The profile exists at Sent | Always done, because the checklist is only read for a tenant that has a profile |
| Sender | An SMS market for `HOME_COUNTRY` is `ACTIVE` with an active number or sender. A plain local number in the US or Canada does not count | Pending while a market is provisioning or in review, with the 1 to 7 business day note for a US 10DLC registration. Blocked when there is no usable sender, with the fix and `DELIVERY_003` |
| Registration | The profile inherits the organization's brand and campaign, or the market's own brand and campaign are active. Markets that need no registration are done | Pending or blocked with the status Sent reports |
| Replies | A number that can receive replies, WhatsApp or RCS is active | Pending, because an alphanumeric sender sends one way |
| Templates | At least one approved template exists, so the profile can start a conversation. Sent blocks free text outside an open conversation window | Pending while a template waits for review, or when Sent could not be asked. Blocked, with `CONVERSATION_TEMPLATE_REQUIRED`, when the profile has no template or none is approved. This item never changes `canSendHome` or the tenant status |
| Other countries | Always done. Texts to countries where Sent runs a shared route work without a sender of the profile's own, and the US is not one | Never blocks |

`canSendHome` follows the Sender item. The result is cached for 60 seconds per profile. A new profile on the real API returns `sms: []`, `whatsapp: null` and `rcs: null` from the channels call, and the mapping reported the sender as blocked with the `DELIVERY_003` fix. That case was seen live. The mapping of active, provisioning and registration states comes from the SDK types and was not checked against a live account.

## Why a tenant may not be able to send

A tenant account always works in the app. Whether a text reaches a phone depends on the sender and registrations of its Sent profile. The checklist shows the state. The usual causes:

| What happens | Why | What fixes it |
| --- | --- | --- |
| A text to a US number ends `FAILED` with `DELIVERY_003` | A sender is never inherited. A profile without a dedicated sender only reaches countries where Sent runs a shared route, and the US is not one of them | Add a US sender to the profile with `POST /v3/channels/sms` and the profile's `x-profile-id` header, or in the Sent dashboard |
| The sender is added but texts to US numbers still do not work | US business texting needs a registered 10DLC brand and campaign, which takes 1 to 7 business days | Wait for the registration. The checklist shows it as pending |
| Creating a tenant with a US number fails with "Your organization has no brand to inherit" | The organization has no registered brand and campaign to inherit, and the number needs them | Register the brand and the campaign (open Platform setup), or create the tenant without a number |
| A text fails with `BUSINESS_029` | The number it was sent from is not an active sender yet | Wait until the sender shows `ACTIVE` under Channels in the Sent dashboard |
| A text fails with `BUSINESS_004` or `BUSINESS_003` | The recipient opted out | Do not send again unless the recipient opts back in |
| A text fails with `DELIVERY_007` | The recipient is not registered on this channel | Send to a number that can receive texts, or use another channel |
| A free text is accepted and then ends `BLOCKED` with `CONVERSATION_TEMPLATE_REQUIRED` | Sent allows only a template message outside an open conversation window, and a contact that has not replied has no open window | Send an approved template. After the contact replies, free text works inside the conversation. This starter does not receive replies |
| A template send ends `BLOCKED` with `BUSINESS_005`, or the app answers 409 `template_not_approved` | Only an approved template can send. A new template starts `PENDING`. Sent accepts a send with a pending template and blocks it later, and the app refuses it earlier | Wait for the review, then check the status on the Templates page. A `REJECTED` template needs a corrected copy under a new name |
| A message is stored as `failed` with `VALIDATION_002` | Sent rejected the phone number, as it does for the fictional `+1555010xxxx` numbers | Use a real number that belongs to the tester |
| Customers cannot reply | An alphanumeric sender sends one way. This starter also ignores inbound messages | Add a number that can receive texts, WhatsApp or RCS. Handling replies needs code this starter does not have |
| In production, sends are accepted but nothing arrives | Sandbox is still on. Sent answers 202 and delivers nothing | Set `SENT_SANDBOX=false` and restart |

## Billing

When billing is inherited, Sent bills the organization for the profile's usage. When the profile owns its billing, the profile needs its own payment method, added in Sent and not in this app. The app reads and stores no billing data. The usage page shows message counts per UTC day and the price Sent reports for delivered messages, without a currency, because the app does not know the currency.

## What was verified and what was not

[going-live.md](going-live.md#what-has-been-verified-against-the-real-sent-api) lists what was seen on the real Sent API on 2026-12-07, 2026-12-08 and 2026-12-09, and what was not.

The shapes of the markets and compliance objects that `computeReadiness` reads for provisioning and rejected registration states come from the types in the pinned SDK (`@sentdm/sentdm` 0.55.0) and were not compared with the answers of a live account. The active US 10DLC case was read from a linked profile on 2026-12-09. The mapping of registration states to the checklist (`done`, `pending`, `blocked`) is the app's reading of those types. Run a profile with a real sender through the readiness page before relying on it in production.

The create call with `channels.sms` for a US number was refused by Sent on 2026-12-08 and again on 2026-12-09, so the 202 answer, the time Sent needs to assign a number, its cost and what happens to a released number were never seen. The payload follows the SDK documentation in `node_modules/@sentdm/sentdm/resources/sender-profiles.d.ts`. The mock answers 202 and a delayed activation by design, which is not evidence of what Sent does.
