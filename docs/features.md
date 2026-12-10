# Features

What the operator and a tenant can do in the app, in the order a user meets it.

The demo pages use fictional businesses (Maple Street Dental, Lakeside Fitness, Harbor Realty) and `+1555010xxxx` phone numbers. Real Sent rejects those numbers with `VALIDATION_002`, so a run against the real API needs a phone number that belongs to the tester.

## The landing page

`/` links to the two sign in pages and shows `PLATFORM_NAME`. When `SENT_SANDBOX=true`, a sandbox badge in the top bar of every page says that Sent answers with sample data and delivers nothing. The footer links to `PRIVACY_URL` and `TERMS_URL` when they are set.

## The first run

- With no tenants, the operator home shows a "Create your first tenant" card and a dismissible "Getting started" panel with five steps: check Platform setup, create a tenant, share the one time owner password, let the tenant create a template, let the tenant send. Each step links to its page. The dismissal is kept in local storage, and when the browser blocks storage the panel stays hidden for the rest of the visit.
- The empty states of the tenant portal name the next step. No contacts points to the add form. No messages says a first message needs an approved template and links to Templates. No templates says to fill the form and wait for review. No usage says days appear after the first text and links to Messages.
- A 401 in the middle of a session sends the user to the sign in page, which shows "Your session ended".
- The Copy button reports its result. When the browser blocks the clipboard, or the page is not served over https, it says so, selects the text so Ctrl+C or Cmd+C works, and asks the user to copy by hand.
- On every form, a second click or Enter while a request runs does nothing.
- When validation fails, focus moves to the first invalid field.

## The operator console

One password, `OPERATOR_PASSWORD`, opens `/operator`.

### Platform setup

`/operator/setup` checks the Sent organization before any tenant exists. The Setup link in the top bar opens it. The checks are read only and carry no `x-profile-id`, so they describe the organization itself. Each item is done, pending or blocked, and every item that is not done says what to do next:

- Organization key: the key works. The page shows the organization name.
- Organization brand: the US market has a brand. Without it, tenants cannot inherit one.
- Organization campaign: the US market has a registered campaign, with its status when Sent reports one. Review takes 1 to 7 business days. Until a campaign is active, tenants can be created without a US number, and US texts fail with `DELIVERY_003`.
- Organization US sender: informational. A sender is never inherited by a tenant.
- Webhook: Sent holds an inheritable webhook for `<address>/webhooks/sent` that receives message events. If not, the page gives the exact `npm run setup:webhook` command. The address is `PUBLIC_BASE_URL`, or the address of the request.
- Webhook secret: `SENT_DM_WEBHOOK_SECRET` is set in the app.
- Live mode: pending while `SENT_SANDBOX` is true. In sandbox mode the page makes no call to Sent and shows only this item with a note.

A missing key, brand, webhook or webhook secret blocks creating tenants (`canCreateTenants`). A done brand and a done campaign allow tenants to request a US number (`canRegisterUsNumbers`). Every read from Sent is best effort: when one fails, only its own items turn pending with "Could not read this from Sent". The result is cached for 60 seconds, and Check again reads fresh. Commands for open items appear in a copy box.

The operator dashboard shows a banner, "Platform setup: N of M done", that links to the page. It is red when something blocks creating tenants and green otherwise. When Sent refuses to create a profile because the organization has no brand or campaign to inherit, the error says to open Platform setup.

### The tenant list

Each tenant row has a status pill (Provisioning, Ready, Needs attention, Failed), one sentence explaining the status, the owner email and the usage of the last 30 days. An overview adds counts per status and totals. One grouped query computes the usage of all tenants. While any tenant is provisioning, the list reloads every 10 seconds when the page is visible. A failed tenant has a Retry button in the list.

### Creating a tenant

`/operator/tenants/new` starts with a choice. Create a new Sent profile is the default. Link an existing Sent profile uses a profile the organization already has on Sent. The link choice shows a select of the profiles that no tenant uses yet, read from `GET /api/operator/profiles`. It has a plain empty state, an error state with Try again, and it hides the registration, billing and US number options, because a linked profile keeps its own. Picking a profile fills an empty business name and sender name from it. The profile itself is never changed on Sent. [tenants-and-profiles.md](tenants-and-profiles.md#creating-or-linking-a-profile) says when to link and when to create.

Behind the form, the app creates the profile with `POST /v3/sender-profiles`, the endpoints Sent documents for platforms. A new profile is complete on creation, with no completion step. It has no sender of its own until Request a US number is chosen, so it reaches only the countries where Sent runs a shared route, and a US text from it fails with `DELIVERY_003`. Templates are per profile and need review.

For a new profile the page asks for:

- The business name, 2 to 40 characters.
- The sender name, 3 to 11 letters, numbers or spaces with at least one letter. It is the SMS sender ID and must be unique across tenants.
- The owner email address.
- Whether the tenant uses the organization's 10DLC brand and campaign or registers its own.
- Whether billing stays with the organization or belongs to the profile.
- Whether to request a US number now. The default is No number yet. While the organization has no registered brand and campaign, the option is off with a reason and a link to Platform setup, and the tenant can still be created without a number. When the setup cannot be read, the option stays on. Request a US number now asks Sent for one US number in the create call, claims it from the Sent account and can cost money. It needs the organization's brand and campaign, so it locks the registration choice to the organization's, and the form and the API refuse the other combination.

For a linked profile it asks only for the business name, the sender name, the owner email and the profile. The sender name and business name belong to this platform and can differ from the name of the profile at Sent.

A duplicate business name, sender name or owner email is refused before Sent is called. On success the page shows the owner's one time password in a copy box. The operator passes it to the tenant, who can change it in Settings. If Sent refuses to create the profile, the tenant appears in the list as Failed with the reason, and nothing is half created. [tenants-and-profiles.md](tenants-and-profiles.md) has the sequence.

### The tenant detail page

`/operator/tenants/[id]` shows:

- The profile: Sent profile id, whether it is a Created profile or a Linked profile, status, owner, and the inherit choices made at creation. For a linked profile the brand and campaign, billing and US number read Set on the Sent profile, because this app did not choose them.
- US number: requested or none. A tenant with a requested number shows the sender as pending until Sent activates it.
- The readiness checklist with the next step for each missing item. When the app holds no recent readiness for the tenant, opening the page asks Sent for a fresh one once. Refresh readiness asks again and updates the status.
- Usage by day for the last 30 days, with zeros for quiet days.
- The 20 most recent messages with status, reason and fix.
- The owner users.
- Actions: Retry (failed tenant), Refresh readiness, Reset owner password (shows a new one time password and ends nothing else) and Delete. Delete asks for confirmation. For a created tenant it removes the Sent profile first and keeps the tenant when Sent refuses. For a linked tenant the button reads Unlink and delete tenant, the text says the profile stays on Sent, and only the tenant, its users, contacts and messages are removed here. After either delete the page shows what happened.

## The tenant portal

A tenant user signs in at `/tenant/login` with an email and a password. The pages are Messages, Templates, Readiness, Usage and Settings.

### Messages

`/tenant` is the inbox:

- A notice when texts to the home country cannot be delivered yet, linking to the readiness page.
- The contact list with an add form. Phone numbers are normalized to the international format, and numbers without a plus sign get `DEFAULT_COUNTRY_CODE`. A phone number appears once per tenant, and two tenants can hold the same number.
- The send form. A tenant picks contacts, types extra numbers and chooses the message type. In Template mode the tenant picks an approved template, fills one field per variable (1 to 200 characters, no line breaks) and sees a live preview. When no template is approved, Template mode says so and links to Templates. In Free text mode the tenant writes up to 1000 characters, and a notice says Sent blocks free text unless the contact has replied. Duplicate recipients are sent once and reported as skipped. The limits are `MAX_RECIPIENTS_PER_SEND` recipients per send and `SENDS_PER_HOUR_PER_TENANT` messages per hour.
- The message log, newest first, with a status filter and a Load more button. Each row shows the status pill, the channel, the price once known, and for a failure the reason and a fix sentence. The log refreshes every 10 seconds while the page is visible.

A send answers once all messages are handed to Sent. When Sent refuses a message, that row shows `failed` with the explained reason and the others go on. A message that Sent accepts and then blocks, such as free text to a contact that has not replied, arrives as a webhook event and shows `blocked` with the reason and the fix. A template send stores the rendered text that Sent reports in `recipients[0].body` as the message body.

### Templates

`/tenant/templates` lists the templates of the tenant's profile and creates new ones. Templates are per profile and never shared between tenants. A new profile has three system templates for the keywords HELP, OPT_IN and OPT_OUT, which the app hides.

- The list shows each template with its name, a status pill (In review, Approved, Rejected, or another state Sent reports), the text with variables highlighted, the variable names and the creation time. The status is read live from Sent and cached for 60 seconds. The page reloads every 30 seconds while a template is pending.
- The create form takes a name and the message text. The name has 3 to 40 lowercase letters, digits and underscores and starts with a letter. Names that start with `sent_` are reserved by Sent. The text writes each variable as `{{name}}`, for example `Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it.`
- While the tenant types, the form lists the variables it finds and every rule the text breaks, before anything is sent: 20 to 1000 characters, 1 to 8 variables each used once, valid variable names, a letter before the first and after the last variable, at least two words for every variable plus one more, no two variables side by side, and no more than two line breaks or four spaces in a row.
- Submitting creates the template at Sent with a `multiChannel` body (Sent refuses a body with only `sms`) and an example value for each variable. The template starts `PENDING`, and only an approved template can be sent. The same draft always carries the same idempotency key, so a retry after a lost answer is meant not to create a second template.
- In sandbox mode the page says so, the list is empty, creating a template answers 409 `sandbox`, and a template send answers 404.

### Readiness

`/tenant/readiness` shows the checklist the operator sees, with the exact next step for each pending or blocked item. [tenants-and-profiles.md](tenants-and-profiles.md#the-readiness-checklist) defines the items. The page shows a value up to 60 seconds old and Check again reloads it. A tenant cannot force a fresh read at Sent through the API, so only the operator's Refresh readiness bypasses the cache.

### Usage

`/tenant/usage` shows messages sent, delivered and failed per UTC day, with totals and the price as reported by Sent. The operator list and the tenant detail show the same numbers for the last 30 days. Usage is computed in SQL from the message rows. `tests/usage.test.ts` covers each definition, the UTC day boundary, the zero filled gaps and the operator totals.

| Number | Definition |
| --- | --- |
| Day | The UTC day on which the message row was created, which is when the tenant sent it. It does not move when the delivery arrives later |
| Sent | Messages that Sent accepted, which means the row has a Sent message id. A message Sent refused at send time is not counted. A message that was accepted and failed later counts here and as failed |
| Delivered | Messages whose current status is `delivered` or `read` |
| Failed | Messages whose current status is `failed`, `blocked` or `filtered`. This includes sends that Sent refused at send time |
| Price | The sum of the known prices, rounded to 6 decimal places. A price is read from Sent once, when a `delivered` event arrives, so a message without a price adds nothing. The unit is whatever Sent reports, shown as "price as reported by Sent". The app never claims a currency |

The window is `days` UTC days ending today, 1 to 90 (default 30), with zeros for days without messages. Counts follow the current status, so a message counts as delivered once its event arrives. The operator list gets the usage of all tenants from one grouped query and the owners from another.

### Settings

`/tenant/settings` changes the password. The new password needs at least 10 characters. Five wrong current passwords in five minutes lock the form.

## From first message to first delivery

A new tenant needs five things before a first text reaches a customer. The readiness checklist shows the state of each.

1. Profile. The operator creates the tenant, which creates the Sent sender profile. This needs an onboarded organization, otherwise Sent answers `AUTH_005`.
2. Sender. The profile needs its own, or a text to a US number ends `FAILED` with `DELIVERY_003` ([why](tenants-and-profiles.md#the-sender-is-the-part-that-blocks-sending)). Add one with `POST /v3/channels/sms` and the profile's `x-profile-id` header, or in the Sent dashboard. A tenant created with Request a US number now gets the number after the create call. Sent may answer 202 while it assigns it, so the Sender item reads pending until the number and its market are `ACTIVE`. Refresh readiness reads it again.
3. Registration. US texts need a registered 10DLC brand and campaign, the organization's or the profile's own. This takes 1 to 7 business days.
4. Template review. A first message must use an approved template, because free text only works after the contact has replied. The tenant creates a template and waits for Sent to approve it.
5. Send. The tenant picks the approved template, fills the variables and sends. The webhook moves the message from `queued` to `delivered`, or to a failure with a reason and a fix.

Steps 2, 3 and 4 were observed on the real API only up to their first state: a new profile has no sender, a new template starts `PENDING`, and a send with a pending template is blocked with `BUSINESS_005`. No dedicated US sender, no 10DLC registration and no approved template were reached, so a delivered message was not seen.

## Behavior that applies everywhere

- Every page works at 390 pixels wide, has visible focus states, labelled form controls and `aria-live` regions for results and errors. Motion is off for visitors who ask for reduced motion.
- Errors show the explained Sent message and, when one exists, a fix sentence. Reason codes such as `DELIVERY_003` map to a fix in `explainReasonCode`.
- Delivery status moves through webhooks and only moves forward. A late `sent` event never replaces `delivered`, and a late `queued`, `scheduled` or `sent` never replaces a later state. A terminal failure can still be followed by `delivered`, because a route can fall back.

## Helper scripts

- `npm run demo` runs the whole app offline. See "Trying the app offline" below.
- `npm run init` writes `.env` from `.env.example` with a generated `SESSION_SECRET` and operator password, and asks nothing. Options are `--api-key`, `--operator-password`, `--public-url` (written to `PUBLIC_BASE_URL`), `--database-url`, `--live` (sets `SENT_SANDBOX=false`) and `--force` (overwrite an existing `.env`). Without `--api-key` it uses `SENT_DM_API_KEY` from the calling shell, which keeps the key out of the shell history. `SENT_DM_WEBHOOK_SECRET` stays empty until `npm run setup:webhook` creates it. The file has permissions 600 and secrets are never printed.
- `npm run setup:webhook -- <public url>` registers the webhook at Sent and prints the signing secret once. `--write-env` saves it to `.env`, and `--force` replaces an existing webhook for the same address.
- `npm run mock:sent` starts a development stand in for the Sent API on port 4010. The app uses it with `SENT_BASE_URL=http://127.0.0.1:4010` and `SENT_SANDBOX=false`. `-- --demo` preloads the three demo profiles.
- `npm run seed:demo` fills the local database with three demo tenants and prints the password `Demo-passw0rd-2026`. `-- --reset` deletes and recreates them. It refuses to run when `DATABASE_URL` points at Postgres, because the demo owners share a public password. `-- --force` overrides this for a database that holds no real data.
- `npm run simulate -- --url http://localhost:3000` posts signed status events to the webhook so message statuses move without Sent. Options are `--tenant <name or id>`, `--status delivered|read|failed` and `--code <reason code>` with `--status failed`. `--help` prints them all.

The demo, the mock, the seed and the simulator are for development.

### Trying the app offline

`npm run demo` creates a temporary database with three fictional demo tenants, starts the offline mock of Sent (`npm run mock:sent -- --demo`) and the app, and prints the sign in details. Ctrl+C stops both and deletes the temporary files. It reads no `.env` file and never uses a key from the shell or from `.env`. The printed sample values are listed in the [README](../README.md#quick-start).

- The app runs as `next dev`. `npm run demo -- --production` runs `next start` on an existing build, `npm run demo:production` builds first, and `-- --verbose` shows the output of the app and the mock.
- The ports are 3000 for the app and 4010 for the mock. When one is taken, the demo picks the next free port and stops nothing.
- On 2026-12-08 the main path was run against the mock this way: the Platform setup page, creating a tenant with a US number, template review, a template send, and a delivered message with a price.

To run the pieces by hand, put these in `.env` next to `OPERATOR_PASSWORD` and `SESSION_SECRET` (values that start with `change-me` are refused):

```text
SENT_DM_API_KEY=local-mock-key
SENT_SANDBOX=false
SENT_BASE_URL=http://127.0.0.1:4010
SENT_DM_WEBHOOK_SECRET=whsec_<the output of: openssl rand -base64 24>
```

```bash
npm run mock:sent -- --demo        # terminal 1: the stand in for Sent on port 4010
npm run seed:demo                  # terminal 2: three demo tenants in the local database
npm run dev                        # terminal 2: the app on port 3000
```

The mock accepts any non empty API key. The webhook secret must be the same value for the app, the mock and the simulator, because the app verifies events and the other two sign them. `SENT_SANDBOX=false` makes the app send requests, which the mock answers.

What the mock and the seed data do:

- `npm run seed:demo` writes only to the local database and makes no call to Sent. It creates Maple Street Dental, Lakeside Fitness and Harbor Realty, each with 6 contacts and 30 days of messages, and prints the sign in details. The sign in values are the ones in the [README](../README.md#quick-start).
- `npm run mock:sent` reads `.env` and posts the signed webhooks to `MOCK_WEBHOOK_URL`, which defaults to `http://localhost:3000/webhooks/sent`. It listens on 127.0.0.1 only. `MOCK_SENT_PORT` and `MOCK_DELAY_MS` (default 800) change its port and the pause before each webhook step.
- With `-- --demo`, Maple Street Dental and Lakeside Fitness have an active sender and two approved templates, `appointment_reminder` and `visit_confirmed`, so they are ready. A text from them is accepted, and the mock posts signed `message.sent` and `message.delivered` events, so the status moves on its own. Harbor Realty has no sender, so its texts to US numbers fail with `DELIVERY_003`, its tenant shows Needs attention and its readiness page shows the missing sender with the fix.
- To give Harbor Realty a sender, post to the control route with the profile id from the operator console, then use Refresh readiness:

  ```bash
  curl -X POST http://127.0.0.1:4010/__mock/profiles/<profile-id>/sender \
    -H 'Content-Type: application/json' \
    -d '{"country":"US","numberType":"TEN_DLC","status":"ACTIVE"}'
  ```

- Free text to a contact that never replied is accepted and then ends `BLOCKED` with `CONVERSATION_TEMPLATE_REQUIRED`, as at real Sent. Send an approved template, or tell the mock the contact replied with `POST /__mock/profiles/<profile-id>/replied` and the body `{"phone":"+15550100123"}`.
- A template created in the app stays `PENDING` for `MOCK_TEMPLATE_APPROVAL_MS` (default 4000, and 0 approves at once) and is then `APPROVED`. `POST /__mock/profiles/<profile-id>/templates/<template-id>` with `{"status":"APPROVED"}`, `PENDING` or `REJECTED` sets a status for good.
- `GET /v3/sender-profiles` lists the profiles the mock holds, newest first, with `page` and `page_size`, so the link form has something to show. `POST /__mock/profiles` with `{"name":"Cedar Hill Bakery","shortName":"CedarHill","sender":"ACTIVE"}` adds a profile that already exists in the organization, as if it had been set up in the Sent dashboard (`sender` is optional: `ACTIVE` or `PROVISIONING` adds a US sender). Link it from the create form, then check that deleting the tenant leaves it in `GET /__mock/profiles`.
- `GET /v3/me`, `GET /v3/webhooks` and `GET /v3/channels` without `x-profile-id` answer for the organization, so Platform setup works offline. With `-- --demo` the organization has a brand, an active campaign and one active US number. Without it nothing is registered, as on a new account. `POST /__mock/organization` with `{"brand":true,"campaign":"none","usNumber":false}` changes it (campaign is `none`, `pending` or `active`, and keys may be left out). `GET /v3/webhooks` returns one inheritable webhook for `MOCK_WEBHOOK_URL`.
- A number requested with `usNumber: true` is one made up US number on a `TEN_DLC` market. The create answers 202, and the market and its number read `PROVISIONING` until `MOCK_SENDER_ACTIVATION_MS` has passed (default 3000, and 0 makes it `ACTIVE` at once with a 201). The mock answers 400 when the request has no inherited brand and campaign, as Sent is documented to do. `GET /v3/channels` shows the market.

### Where the mock differs from real Sent

- The mock accepts the fictional `+1555010xxxx` numbers. Real Sent rejects them.
- The mock approves a template after a few seconds. Real Sent reviews a template, which can take longer, and the review of the template created in the 2026-12-07 real run had not finished when that run ended.
- The mock's delivery webhooks, prices and senders are made up. A number requested at creation is a fixed made up number that becomes `ACTIVE` after a delay. The mock does not model 10DLC registration, a brand of its own or any market other than a US `TEN_DLC` market and what a control call adds.
- The mock does not refuse a tenant for a missing brand or campaign, as real Sent does.
- It implements only the endpoints this app calls, and its state is in memory.
- It reproduces two blocks that real Sent was seen to apply: free text outside an open conversation (`CONVERSATION_TEMPLATE_REQUIRED`) and a send with a template that is not approved (`BUSINESS_005`).

