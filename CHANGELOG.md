# Changelog

Notable changes to Docket. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Docket is below 1.0.0, so a minor version bump can still contain a breaking change.
Anything needing manual work on upgrade is called out under **Upgrade notes**.

## [0.13.0] - 2026-12-24

### Added

- **AI ticket summaries for agents.** Admins can configure an OpenAI-compatible summary provider under **Admin → Integrations**. Agents can summarize a ticket from the thread, see when new messages made it stale, edit the summary, and regenerate it. Generation runs in the worker, updates live, preserves the previous summary on failure, and requires confirmation before replacing a manual edit.
- **AI English translations for ticket messages.** A separately configured translator provider translates the ticket description and comments into English on request or with **Translate all to English**. Translations are cached per message until its text changes, shared with other agents, and can be hidden per message or across the thread. Long threads are translated in batches.
- **AI provider settings and connection tests.** Separate summary and translator base URL, API key and model settings, with save-time testing and saved-key checks when changing the base URL. Credentials are trimmed and encrypted at rest.

### Security

- **AI provider requests are restricted to safe destinations.** Base URLs must use HTTPS (except `http://localhost` for local Ollama), reject embedded credentials and private, link-local or internal addresses, and disable redirects. Connection tests and chat calls time out, and the admin test route applies the same checks.
- **AI features fail safe.** API keys that cannot be decrypted are treated as not configured instead of breaking ticket pages or summary requests. Summary generation and translation are rate-limited, unexpected worker errors store a generic message, and regenerating an edited summary requires explicit confirmation.

### Upgrade notes

- **Migration 0022 must run before the new version serves traffic.** It adds `ticket_summaries`, `ticket_translations` and the AI columns on `integration_settings`, all additive with no changes to existing rows. The default `DOCKET_ROLE=all` and the compose `migrate` step apply it on start. If you set `DOCKET_RUN_MIGRATIONS=false` or run `DOCKET_ROLE=app` on its own, run `DOCKET_ROLE=migrate` (or `pnpm db:migrate`) first.
- **AI is opt-in and off by default.** Configure the summary and translator providers separately in **Admin → Integrations**; no ticket content is sent to a provider until configured.

## [0.12.0] - 2026-12-21

### Changed

- **Reply drafts are private to the agent who wrote them.** Other agents no longer see your unsent draft: the read-only colleague drafts above the composer, the "Use this draft" button and the `/tickets` marker for a colleague's draft are removed. Your own draft still autosaves, restores on return, shows the "Draft" marker on `/tickets`, and is deleted once you send or discard it. `GET /api/tickets/drafts` now answers `{ ticketIds }` with your own drafts only; the `colleagueDrafts` key is gone. No database change.

## [0.11.0] - 2026-12-08

### Added

- **`POST /api/v1/customers/change-email` keeps a customer's tickets when they change their email.** An integrating backend sends `from` and `to` once the change has happened on its side. If `to` is not a customer yet, the customer is renamed (`renamed`). If `to` already belongs to a customer, the tickets of the `from` customer move to that customer and the `from` customer is removed (`merged`). Calling it again with the same body is safe and answers `already`, and `none` means nobody has `from`. Calling it with `from` and `to` swapped undoes a rename. A merge cannot be split, so the swapped call after a merge is refused with `400` ("This change can't be undone.") and changes nothing. Both addresses are trimmed and lower-cased, and are limited to 254 characters. The writes run in one transaction and are limited to 60 per minute per key. The change appends a line to the customer's note (on a merge, the removed customer's own note goes under it, so nothing is lost) and adds a **Customer Email Changed** entry to the audit log with the API key that made it.
- **Old addresses keep resolving to the same customer.** The former address is stored in a new `customer_aliases` table, which also records whether it came from a rename or a merge. `findOrCreateCustomer` looks an alias up before it creates a customer, so a ticket submitted from an old address lands on the existing customer instead of creating a duplicate. `GET /api/v1/tickets?email=` lists the customer's tickets for an old address too.
- **Any active API key may call the endpoint, like every other `/api/v1` route.** There is no per-key permission for it. The Postman collection and the generated OpenAPI document describe the endpoint, and `docs/api.md` has the full reference, including what happens when `to` is a former address of another customer.

### Changed

- **The confirmation email for a new ticket goes to the customer's current email when the address typed on the form is an old one.**
- **`/my-tickets` and the emailed My tickets link still match the customer's exact current email.** An old address does not get a My tickets link and has to use the current one. `POST /api/tickets/mine/send` behaves the same way.

### Upgrade notes

- **Migrations 0019, 0020 and 0021 must run before the new version serves traffic.** 0019 creates the `customer_aliases` table, and 0020 adds its `kind` column (default `rename`). 0020 also adds an `api_keys` column that 0021 drops again, so a database that goes through all three ends with no change to `api_keys`. No existing row changes. The default `DOCKET_ROLE=all` and the compose `migrate` step apply them on start. If you set `DOCKET_RUN_MIGRATIONS=false` or run `DOCKET_ROLE=app` on its own, run `DOCKET_ROLE=migrate` (or `pnpm db:migrate`) first. Until 0019 and 0020 have run, the lookup that reads `customer_aliases` fails: the first ticket from an address that is not a customer yet, `GET /api/v1/tickets?email=` for such an address, and the new endpoint all answer an error. Tickets from existing customers, and API key requests in general, do not depend on the migrations.

## [0.10.0] - 2026-12-03

### Security

- **Orbit is now behind the proxy.** `/orbit/*` was missing from the proxy matcher, so a request with forged `x-user-*` headers was treated as an admin. It is now guarded like `/admin/*`, and layouts, pages and server actions validate the real session instead of trusting those headers. Banning a user from Orbit also revokes their sessions.
- **Fixed path traversal in `/api/files`.** A crafted key (for example `..%2F..%2F…`) could read arbitrary files the server process could access on the local storage driver. Keys are now validated against an allowlist of prefixes (`tickets/`, `branding/`), and the local driver refuses any path outside `./uploads`.
- **Fixed stored XSS through uploaded SVG.** Attachment extensions are now derived from the validated MIME type instead of the client filename, and `/api/files` sends `X-Content-Type-Options: nosniff`, forces download for anything that is not an image, PDF or plain text, and serves SVG with a sandboxing Content-Security-Policy. This also covers files uploaded before the fix.
- **Closed open password sign-up.** `POST /api/auth/sign-up/email` created an account and a session for anyone, even with password sign-in switched off, and its "user already exists" error revealed which emails belong to staff. HTTP sign-up is now refused with `403`. Accounts are still created by the setup wizard, `pnpm create:admin`, the Zammad user migration and **Admin → Users → Add User**, which all run in-process and are unaffected.
- **Deactivated users lose ticket-API access.** Banning only stopped a user from signing in again, while their existing session cookie kept working on the ticket and tag APIs, the Pusher channel auth and the profile actions. Those paths now treat a banned user as signed out and return the same response they already give a missing session. A just-banned user can still be served from Better Auth's 60-second cookie cache for up to a minute.
- **Names outside Latin-1 no longer crash protected routes.** The proxy copied the user's name into a request header, and `Headers.set()` throws on characters above U+00FF (for example "张伟", "Иван" or an emoji) and on newlines, so that user got a 500 on every proxy-covered page and API route. The name and email headers are now percent-encoded and decoded where they are read.
- **Upgraded Next.js to 16.4.6 and React to 19.3.1.** Next.js 16.2.9 had 25 open security advisories, including Server Actions denial of service (GHSA-m99w-x7hq-7vfj, GHSA-p3m5-59mp-jv5r) and image-optimizer remote code execution (GHSA-2xp9-vwfh-vxw4, GHSA-2464-fhr4-w9xw). `pnpm audit` no longer reports any advisory for `next`, `react` or `react-dom`. `@types/react` and `@types/react-dom` move to 19.3.3 and 19.3.0. No application code or `next.config.mjs` change was needed.
- **Upgraded Better Auth to 1.7.29.** The old 1.6.18 had open advisories, among them GHSA-965c-763c-88jm (critical: an OAuth `state` value was accepted as a magic-link token, so anyone able to start a Google sign-in could sign in as another user) and GHSA-qq9h-g4jm-xgf3 (pre-account hijacking through magic link). `zod` moves to 4.6.7, which Better Auth now requires (4.5.4 or newer) and which also fixes GHSA-mrhx-c7xc-m3w5. No database migration is needed, and the sign-in, reset and admin code paths needed no changes. Two behaviours to know: magic links requested before the upgrade stop working (request a new one), and a magic-link sign-in by a user whose `email_verified` is false now removes that user's password and linked accounts and ends their other sessions, because their ownership of the mailbox was never proven. A new test, `tests/better-auth-integration.test.ts`, runs the real library to keep the HTTP sign-up block, the setup-token flow and the Drizzle schema in step with what Better Auth expects.
- **Upgraded Tiptap to 3.35.1 and Nodemailer to 10.6.2, plus in-range tooling bumps.** The old Tiptap pulled in `prosemirror-view` 1.41.9, where pasting crafted HTML into the editor could run script (GHSA-c8x8-7fp4-3x9w, fixed in 1.42.3 and now at 1.44.0), and `@tiptap/core` with a `mergeAttributes` prototype-pollution issue. Nodemailer 8.0.11 had 15 open advisories, among them address-parser denial of service (GHSA-2x7j, GHSA-v53p). Stored descriptions and replies are unchanged and still render and round-trip; the sandbox around `@tiptap/html`'s parser is intact. Nodemailer 10 ships its own types, so `@types/nodemailer` is removed, and it needs Node 20 or newer (Docket already requires 22). It parses addresses more strictly: an address with an extra `@` or a leading dot, which the ticket form's check still lets through, is now sent with a quoted local part instead of as typed. `react-email` 6.11.17 with `@react-email/render` 2.3.1, `files-sdk` 2.6.1, `@scalar/api-reference-react` 0.9.98, `vitest` 4.1.12, `tsx` 4.23.15, `concurrently` 10.0.7, `postcss` 8.5.34 and `drizzle-kit` 0.31.11 move within their current major. `files-sdk` is pinned to 2.6.1, because 2.6.2 imports the optional `@aws-sdk/lib-storage` in a way that stops `next build` unless that package is installed. `pnpm audit` goes from 107 advisories to 75, and none are new. New tests cover the HTML sandbox and round trip, address handling, and email rendering.
- **Email change needs proof, and never leaves the email unverified.** The profile page used to rewrite your email on the spot and set `email_verified` to false, so one later magic-link sign-in made Better Auth delete your password and Google link and end your sessions. With SMTP configured, the change now emails a single-use link (24 hours, stored only as a SHA-256 hash) to the new address, notifies the old address, and happens only when the new address's owner presses **Confirm email change** on `/confirm-email` (a POST, so mail scanners that prefetch the link cannot spend it). Without SMTP it asks for the current password, checked with Better Auth, and a user with no password is told to set one or ask an admin. In both cases the email ends up verified, and sessions are left alone.
- **Setting a first password from the profile page needs a fresh session.** **Set a password** gave any session holder a setup link, even for an account that already had a password. It now refuses if a password exists, and refuses a session older than Better Auth's `freshAge` (24 hours): the user is asked to sign out and sign in again.
- **Password resets and admin-set passwords end sessions.** `emailAndPassword.revokeSessionsOnPasswordReset` is now on, so a completed reset signs the user out everywhere (the reset page signs them straight back in on the device they used). Setting a user's password from **Admin → Users** deletes that user's sessions too, keeping the admin's current session when they set their own password. Better Auth's cookie cache can still serve a revoked session for up to 60 seconds.
- **Weak `APP_SECRET` is refused.** Docket refuses to start with the placeholder secrets published in `.env.example` and the Dockerfile, and logs a warning for a secret shorter than 32 characters. See the upgrade note below; `next build` is unaffected. The Dockerfile's build-stage placeholder is not inherited by the runtime image.
- **Rate limits can no longer be bypassed by rotating `X-Forwarded-For`.** The per-IP limits on ticket submission (which also sends confirmation email), customer comment, close and reopen, and my-tickets send used the left-most `X-Forwarded-For` entry, which a client controls behind a proxy that appends. The client IP is now detected automatically, with nothing to configure. The app starts through a small wrapper (`server.mjs`) that records the real connecting address; a connection from a private or loopback address (a reverse proxy on the same machine or Docker network) is trusted to speak for the visitor through `X-Forwarded-For`, which is then read from the right, while any other connection is the visitor and `X-Forwarded-For` is ignored. `X-Real-IP` is no longer read, and one helper (`lib/client-ip.ts`) is the only place an IP is derived.
- **Sign-in, magic-link and password-reset limits now hold.** Better Auth had no rate-limit settings, so it used an in-memory counter (reset on every restart, multiplied by the number of replicas) keyed on the same spoofable header, which allowed unlimited password guessing and magic-link or reset mail-bombing. Better Auth now reads the same trusted IP, through a private header that `app/api/auth/[...all]/route.ts` always overwrites, and keeps its counters in the existing `rate_limit_hits` table, so they survive restarts and are shared across replicas. Its default rules are unchanged and, as before, only apply in production.
- **Per-account limits on sign-in, magic link and reset.** Over HTTP, sign-in is limited to 10 attempts per email per 15 minutes, and magic-link and password-reset requests to 5 each. They count whether or not the account exists and answer the same way, so they reveal nothing about who has one. Because attempts are counted, someone can lock a known address out of password sign-in for up to 15 minutes by guessing at it; magic link and Google sign-in are unaffected.
- **The no-SMTP email change no longer allows unlimited password guesses.** Checking the current password there ran in-process, outside every limiter. It is now limited to 5 attempts per user per 15 minutes.
- **First-run setup can no longer create several admins.** `POST /api/setup` checked "no admin yet" and created the admin in two separate steps, so requests arriving together on a fresh install could each create one. It now takes a Postgres advisory lock and checks again inside it: a second request that arrives while the first is working gets `409` ("Setup is already being completed"), and one that arrives afterwards gets `403` as before.
- **Better Auth's admin-plugin endpoints are refused over HTTP.** `/api/auth/admin/*` let any admin session set a role to an arbitrary string, delete a user without Docket's anonymization or last-admin guard, and impersonate a user with no audit entry. Docket's own `/api/users` and Orbit actions do those jobs with the guards, and nothing in the app called the plugin's endpoints, so they now answer `403`. In-process calls, such as the admin password reset, are unaffected.
- **Magic-link tokens are stored hashed.** The `verification` table held the raw token of every pending magic link, so a database read or backup yielded working sign-in links for the next five minutes. Only a hash is stored now. See the upgrade note: links already sent stop working.
- **Turning a sign-in method off also stops its in-flight links.** The toggles blocked requesting a magic link and starting Google sign-in, but not completing them, so a link emailed before the switch, or a Google round trip already started, still signed the user in. `/magic-link/verify` and the Google callback now follow the toggle and send the user to `/login` with a message instead of a JSON error. A refused magic link is not used up.
- **Password-reset response time no longer reveals whether an account exists.** The reset email was rendered, queued and audited before the response only when the account existed. It now runs after the response (Better Auth's `advanced.backgroundTasks`; a failure is logged, never raised). This assumes a long-running Node process, which is how Docket deploys. Magic-link requests already took the same path for every address.
- **Every `/api/admin/*` handler checks the admin role itself.** The `GET` handlers for categories, custom fields, priorities, statuses, email templates, integration settings and platform settings relied on the proxy alone. They now call `requireAdminFromRequest()` like the rest. Behaviour is unchanged: agents already got `403` from the proxy, and nothing agent-facing fetches these routes. Comments and `CLAUDE.md` that said agents could read `GET /api/admin/settings` are corrected.
- **Ticket channel auth compares the token in the database.** `POST /api/pusher/auth` read the ticket's stored token and compared it in the app; it now matches ticket id and token in one query, as the other customer routes do. No such ticket and a wrong token were already the same `403`.
- **Assigning a ticket checks the assignee.** `PATCH /api/tickets/[id]` stored any `assignedAgentId`, including an unknown user, a non-agent or a deactivated agent. It now answers `400 Invalid agent.` before changing anything; `null` still unassigns. The bulk assign already checked the user and role, and now also refuses a deactivated agent.
- **Smaller hardening.** Indexes on `session.user_id`, `account.user_id` and `verification.identifier`, the columns Better Auth looks up on every sign-in and reset. `pnpm create:admin` and `pnpm make:admin` lower-case the email they are given, since Better Auth looks users up by the lower-cased address and a mixed-case row could never sign in.
- **Cleared the remaining dependency advisories that can be reached.** `happy-dom` 20.10.6, which `@tiptap/html` uses to turn HTML from `POST /api/v1/tickets` into stored descriptions, had two high-severity advisories (GHSA-834v-8h66-3h79, GHSA-c8p4-j97h-3vg8). It is now a direct dependency pinned to `^21.0.4`, a range `@tiptap/html` already accepts, and the JavaScript-evaluation sandbox test still passes. The rest were transitive packages re-resolved inside their parents' declared ranges, with no source change: critical `cross-spawn` and `proxy-addr`, `body-parser`, `fast-uri`, `ip-address`, `qs`, `hono` and `@hono/node-server` (under the optional MCP SDK that `files-sdk` lists and Docket never loads), `ws`, `engine.io` and `socket.io-parser` (the `react-email` preview server), `vite` and `esbuild` (test and build tooling), `nanoid`, `source-map-js` and `baseline-browser-mapping`. A `pnpm-workspace.yaml` override covers drizzle-kit's `@esbuild-kit/core-utils`, which hard-pins `esbuild` ~0.18.20; it has a comment saying why it is safe. A second override, for `@tailwindcss/postcss` pinning `postcss` 8.5.15, was dropped again once Tailwind CSS was upgraded. `pnpm audit` goes from 75 advisories (2 critical, 24 high, 42 moderate, 7 low) to 2 moderate, both in `ultracite`'s `glob` and `minimatch`, which are developer tooling and need a major upgrade of `ultracite`.

### Changed

- **Toasts follow the app's light and dark mode, and four redundant dependencies are gone.** The toaster read `next-themes`, but nothing renders that provider, so toasts followed the operating system instead of the mode an admin chose under **Admin → Appearance**. It now follows the `dark` class on the page, which the agent and admin portals set and the customer portal clears, so the customer portal's toasts stay light. `next-themes` is removed. `@tiptap/extension-link` and `@tiptap/extension-underline` are removed because `@tiptap/starter-kit` already bundles them at the same version, and the editor's link options still apply. `@react-email/render` is removed because `react-email` re-exports the same `render`, which `lib/email/renderer.ts` now imports.
- **Routine minor and patch dependency updates.** Within each package's current major (current minor for 0.x): the three `@aws-sdk` packages (client-s3, s3-presigned-post, s3-request-presigner) 3.1086.0 to 3.1181.0, kept on one version for `files-sdk`; `daisyui` 5.7.16 to 5.8.3; `tailwindcss` and `@tailwindcss/postcss` 4.3.1 to 4.3.5; `recharts` 3.8.0 to 3.11.3; `linkifyjs` 4.3.3 to 4.4.0; `tailwind-merge` 3.6.0 to 3.7.1; `sonner` 2.0.7 to 2.0.8; `react-day-picker` 10.0.1 to 10.0.2; `pusher-js` 8.5.0 to 8.6.0; `drizzle-orm` 0.45.2 to 0.45.4; `postgres` 3.4.9 to 3.4.10. The temporary `@tailwindcss/postcss>postcss` override in `pnpm-workspace.yaml` is removed, because Tailwind CSS 4.3.5 resolves `postcss` 8.5.34 on its own. `@scalar/api-reference-react` stays at 0.9.98, because 0.9.99 is still inside pnpm's release-age window. No application code changed. The compiled CSS still contains every daisyUI class the app uses; 55 daisyUI size and position variant classes the app never references are no longer emitted, and daisyUI 5.8 wraps its transitions in `prefers-reduced-motion: no-preference`. Visible effects: `tailwind-merge` 3.7.1 no longer lets a later font-size class such as `text-lg` drop an earlier `leading-*` class (3.7.2 restores the old result and is not yet installable), and `linkifyjs` 4.4.0 also links a query string or fragment that directly follows a bare domain. A new `tests/chart-dom.test.ts` pins the Recharts DOM that `components/ui/chart.tsx` styles.
- **Upgraded pg-boss from 12.19.1 to 12.40.0**, the job queue behind email and webhook delivery. It stays within 12.x, so the API Docket uses (`createQueue`, `schedule`, `work` with `includeMetadata`, `send` with `startAfter` and `singletonKey`, `stop`, the `error` event) is unchanged, and every queue keeps its policy, retry and expiry settings. Scheduled jobs are now created by the scheduler itself instead of through pg-boss's internal `__pgboss__send-it` queue, and a schedule that is new or changed sends its first job for the next occurrence after it was stored. Re-registering an unchanged schedule, as the worker does on every boot, changes nothing. The web server's pg-boss instance now registers an `error` listener (`lib/worker/enqueue.ts`). 12.40 makes every pg-boss instance write a heartbeat to the database every 30 seconds and report a failed one as an `error` event, and Node throws on an `error` event nobody listens to, so without the listener one dropped database connection at the wrong moment ended the web process. The worker already had a listener. pg-boss 12.40 also pulls in `rrule-temporal`, a second copy of `pg` (8.23.1, beside the 8.21.0 the rest of the app uses) and a newer `cron-parser`; `@opentelemetry/api`, already present through Next.js and Better Auth, becomes a non-optional peer.
- **Upgraded the lint tooling: `ultracite` 7.8.3 to 7.12.4 and `@biomejs/biome` 2.5.0 to 2.5.15.** Both stay pinned exactly and move as a pair. `ultracite` 7.11 dropped its `glob` dependency, which clears the last two `pnpm audit` advisories (`glob` GHSA-qxr8-q827-836c and `minimatch` GHSA-g3hv-75wg-m249); `pnpm audit` now reports none. `ultracite` 8.x was evaluated and not taken: it needs Biome 2.6, renames `useSortedClasses`, reformats Markdown and YAML, and adds rules that report about 1,000 findings, most of them not mechanical. Even 7.12 enables rules the code was never written against (about 2,200 findings, mainly inline JSX handlers, possible leaked renders and key ordering), so `biome.jsonc` switches those 16 off, each marked `since ultracite 7.12`; the rule set enforced on the code is unchanged. Biome 2.5.15 formats `it.each(...)` calls differently, so three test files were reformatted with no change to what they test. No application code changed.
- **Major upgrades of storage, test and dev tooling.** `files-sdk` 2.6.1 to 3.2.1 (pinned exactly): 3.0 changes the bulk result shape, `cache()` namespacing, the API gateway, `signedUploadUrl({ minSize })` and Google Drive, none of which Docket uses. It only calls single-key `upload`, `download` and `delete` on the `s3` and `r2` adapters built in `lib/storage.ts`, and those constructors, the `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` fallback and the AWS credential chain behave as before. 3.2.1 still imports the optional `@aws-sdk/lib-storage` for multipart uploads, which Docket does not install, but unlike 2.6.2 it no longer stops `next build`. `vitest` 4.1.12 to 5.1.2: all 564 tests pass with no config or test change. `@types/node` goes from 25.9.3 down to 22.20.7 to match the Node 22 runtime (`.node-version`, the Dockerfile), and `tsc --noEmit` finds no use of an API newer than Node 22. `embedded-postgres`, used only by `pnpm db:local`, goes from 18.4.0-beta.17 to 18.7.0-beta.19, still PostgreSQL 18. No operator action is needed. Still held back by pnpm's release-age rule on the day of this change: the three `@aws-sdk` packages at 3.1182.0 and `tailwind-merge` 3.7.2.
- **The Docker image and CI now run Node.js 26 (Active LTS).** `.node-version` and the Dockerfile move from Node 22 to 26. The `package.json` `engines.node` stays `>=22`, so installs from source may stay on Node 22 until its end of life in April 2027, and `@types/node` stays on 22 so `tsc --noEmit` keeps rejecting any API newer than the oldest supported runtime. Official `node` images from 25 on no longer ship Corepack, so the Dockerfile installs pnpm 11.6.0 from npm (`ARG PNPM_VERSION`, kept equal to `packageManager`) instead of running `corepack enable`. No operator action is needed for Docker installs. If you run on bare metal Linux with an official Node.js 25+ binary, install `libatomic` (`libatomic1` on Debian and Ubuntu).

### Fixed

- **Downloading an attachment with a non-ASCII filename through the public API no longer fails with a 500.** `GET /api/v1/tickets/:id/attachments/:attachmentId` put the stored filename straight into `Content-Disposition`, which throws on characters above U+00FF. It now sends an ASCII `filename` fallback plus `filename*=UTF-8''…`.
- **The login form explains a refused sign-in method.** `/login?error=magic_link_disabled` and `?error=google_disabled` show a message. The documentation that claimed an expired magic link shows "This link has expired…" on `/login` is corrected: it lands there without a message.

### Upgrade notes

- **`APP_SECRET` must be a real secret.** Docket now refuses to start (web server, worker and
  database scripts) when `APP_SECRET` is one of the sample values published in this repository:
  `replace-with-at-least-32-random-characters` (from `.env.example` / `.env.docker.example`) or
  `build-time-placeholder-secret-not-used-at-runtime` (the Dockerfile's build stage). An install
  still running on one of them must set a real secret first (`openssl rand -base64 36`) and
  restart. A secret shorter than 32 characters only logs a warning. Rotating `APP_SECRET` signs
  everyone out, invalidates existing my-tickets and ticket links, and makes encrypted
  integration secrets (SMTP password, OAuth and Pusher secrets, webhook secrets) unreadable, so
  re-enter them in **Admin → Integrations** afterwards. `next build` is unaffected.
- Resetting a password (the emailed link, or **Set a password** on the profile page) now signs
  that user out of all devices, and an admin setting a user's password ends that user's
  sessions. The device where a user does the reset signs straight back in. No database
  migration is needed.
- Changing your email on the profile page now needs proof (see Security). With SMTP configured
  it sends a confirmation link to the new address, so the new address must be able to receive
  mail.
- **Start the app with `pnpm start` or the Docker image, not `next start`.** Both now run
  `server.mjs`, which the per-IP rate limits need in order to see the real connecting address.
  The image and the compose files already do this; no setting is needed. If you run `next start`
  yourself, the app logs a warning and every visitor shares one rate-limit bucket. In rootless
  Docker, Docker Desktop, or with IPv6 published ports, internet clients can appear to connect
  from Docker's private gateway, so do not publish port 3000 to the internet there (bind
  `127.0.0.1:3000:3000` or use `expose`). Behind a CDN such as Cloudflare all visitors may share
  the CDN's address and so one bucket per limit. See `docs/deployment-and-zammad-migration.md`.
  No database migration is needed.

- **Magic links sent before this upgrade stop working at deploy.** Tokens are now stored hashed,
  so a link that was emailed under the old scheme (stored raw) no longer matches. They last five
  minutes anyway; anyone caught mid-sign-in requests a new one.
- **A database migration (`0018`) adds three indexes** on the Better Auth tables (`session.user_id`,
  `account.user_id`, `verification.identifier`). It runs with the usual migrate step
  (`docker compose` migrate service, the image entrypoint, or `pnpm db:migrate`) and needs no
  manual work. It takes a short write lock on `session`, `account` and `verification` while each
  index builds, which on a normal install is a fraction of a second.
- **pg-boss migrates its own database schema on first start.** pg-boss keeps its tables in the
  `pgboss` schema and upgrades them itself, not through Drizzle, so the migrate step and CI's
  migration check do not cover it. The first process that starts on 12.40.0, the web server or
  the worker, whichever comes first, takes a Postgres advisory lock and moves the schema from
  version 31 (pg-boss 12.19) to 48 in one transaction. Any other process that starts at the
  same time waits for the lock and then continues; nothing is applied twice. In testing this
  took well under a second on a small install. It adds columns and tables and rewrites no rows.
  The new indexes are built afterwards in the background, concurrently and without blocking
  reads or writes, so an install with a very large job table can show higher database load for
  a while after the first start. The transaction stops waiting for a lock after 30 seconds; if
  that happens the process fails to start, and the worker retries on its own. Jobs already
  queued, delayed or scheduled survive the upgrade and run as before.
- **Rolling back the pg-boss upgrade needs no schema change.** pg-boss 12.19.1 does not refuse
  a newer schema, and in testing it started, ran its handlers and processed new jobs against the
  version 48 schema, so you can redeploy the previous image without touching the database.
  That is a tested workaround rather than a supported combination. A real downgrade of the
  schema is possible one version at a time with pg-boss's own `pg-boss rollback` command, which
  drops the columns and tables the newer versions added. Stop all Docket processes first and
  take a backup. For the same reason a rolling deploy, where old and new processes overlap
  briefly, is expected to work; it was tested with each version on its own against the migrated
  schema, not with both running at once.
- `POST /api/setup` can now answer `409` while another setup request is running. Better Auth's
  `/api/auth/admin/*` endpoints answer `403`; if you called them directly with an admin session,
  use the Docket admin screens or `/api/users` instead.

## [0.9.0] - 2026-11-27

### Added

- **See colleagues' reply drafts.** Other agents' unsent drafts now show read-only above the composer on a ticket, with a "Use this draft" button that copies one into your own composer, and `/tickets` marks tickets where a colleague has a draft. Drafts remain per agent and are never visible to customers.
- **Logo for dark backgrounds.** Admin → Appearance has an optional second logo shown in the sidebar, which is dark in every theme. Upload a light/white version so a dark wordmark stays readable; without one the sidebar keeps using the main logo.

### Fixed

- **Links in conversations are clickable and copyable.** URLs and email addresses in ticket descriptions and replies now always render as links that open in a new tab — including ones at the very end of a message, in older plain-text replies and in API-created tickets, which previously showed as plain text. Hovering or focusing a link shows a small card with **Copy** and **Open** buttons.
- **Branding uploads show up immediately.** Uploading or removing the logo, dark-background logo or favicon in Admin → Appearance now updates the sidebar and browser tab right away instead of after a page reload.

## [0.8.0] - 2026-10-22

### Added

- **Filter the ticket list by tag.** The Filters popover has a new **Tag** dropdown listing the
  shared tag pool. The choice is kept in the URL (`?tag=<name>`), shows as a removable chip, and
  also applies to the queue-tab counts, pagination and the ticket page's Previous/Next.
- **Single-container deploys now migrate and run the worker.** The image has an entrypoint
  (`scripts/docker-entrypoint.sh`): with no command it applies pending migrations, then runs the web
  server and one worker. Previously a platform that runs the image once (Dokploy, Coolify,
  `docker run`) started only the web server, so a release that added a column failed with a Server
  Components render error and no email was ever sent. Pick a role with `DOCKET_ROLE`
  (`all`/`app`/`worker`/`migrate`); skip migrations with `DOCKET_RUN_MIGRATIONS=false`. The compose
  files are unchanged: their explicit `command:` per service passes straight through.

### Fixed

- **Dropdown menus.** The selected row now keeps one colour instead of flipping between light and
  dark as the cursor moves, and a row being pressed no longer looks selected. Applies to the
  Status/Priority/Category selects and the searchable selects (Assigned, Rows per page, filters).
- **Rows per page** shows the new size immediately instead of the old one until the list reloads.
- **Popovers** now fade in and out instead of appearing abruptly.

### Upgrade notes

- If a platform deployment sets the command to `pnpm start` to work around the missing worker,
  clear it. An explicit command overrides the entrypoint, so migrations and the worker stay off.

## [0.7.0] - 2026-10-19

### Added

- **Configurable attachment limits.** Admin → Ticket Config → Attachment Limits sets the files
  per message (default 5), size per file (default 10 MB) and **combined attachment size per
  ticket** (default 250 MB). The number of attachments per ticket is not limited; a message that
  would push a ticket over its storage limit is rejected whole, on every upload path, and the
  check is atomic under concurrent uploads. Existing attachments are never deleted when a limit
  is lowered or a merge pushes a ticket over it.

- **Merge several tickets at once.** The Merge dialog (ticket sidebar, and new in the ticket
  list's bulk bar for 2+ selected tickets) lets an agent tick any number of the customer's
  tickets and pick the primary one to keep. Everything merges in one all-or-nothing step,
  and the customer gets a single **Ticket Merged** email listing every merged ticket. New
  endpoint: `POST /api/tickets/merge`.
- **Agents can select tickets in the list to merge them.** Agents now get the row
  checkboxes, and their bulk bar shows only **Merge**; assign, status, priority, tag and
  delete stay admin-only.

## [0.6.0] - 2026-10-05

### Added

- **Merge tickets.** Agents can fold a duplicate ticket into another open ticket from the
  same customer (sidebar → Merge). The thread, attachments, tags, custom-field values and
  links move to the surviving ticket; the merged ticket is closed and hidden from lists,
  counts and reports. Its old portal link and API id keep working for reads and replies.
  The customer gets a **Ticket Merged** email (can be turned off).
- **Split a reply into a new ticket.** A customer's public reply can be moved out into a
  new ticket for the same customer, linked back to the original. The customer gets the
  usual "ticket created" email.
- **Link tickets** as *related to*, *duplicate of* or *blocks*, shown in the sidebar.
- **Ticket Actions settings** (Admin → Ticket Config): switch merge, split and linking
  on or off, each with its own notification switch, plus the merge customer email.
- **Reply drafts.** The agent reply composer autosaves per agent and ticket, restores on
  return, shows a "Draft" marker in the ticket list, and has a Discard button.
- **Web Push as an alternative to Pusher Beams** for OS-level agent notifications.
  **Admin → Integrations → Push Notifications** now has a provider dropdown, and it shows
  only the chosen provider's settings. Web Push uses the browser's built-in push service
  directly, so it needs no third-party account. A **Generate keys** button creates the
  VAPID key pair, and **Test connection** sends a real notification to the admin's own
  browser. Both providers cover every agent notification (new tickets and customer replies).
- New opt-in webhook events `ticket.merged` and `ticket.split`. Existing endpoints don't
  receive them unless subscribed.

### Changed

- `PATCH /api/v1/tickets/:id/status` on a merged ticket returns `409` (naming the ticket it
  was merged into) instead of acting on that ticket, so a stored id can never close or reopen
  a different conversation. Status changes on non-merged tickets are unchanged.

### Upgrade notes

- Run migrations (`pnpm db:migrate`, or automatic on container start). They only add
  things — no existing data is changed: the `ticket_reply_drafts`, `push_subscriptions` and
  `ticket_links` tables, `tickets.merged_into_ticket_id` / `merged_at`, new
  `integration_settings` columns, and the ticket-action switches on `platform_settings`.
- **Merge, split and linking are switched on after upgrading** (all switches default to
  on). Turn any of them off under **Admin → Ticket Config → Ticket Actions**.
- Existing Pusher Beams setups keep working unchanged, because the push provider defaults
  to `pusher`. No new environment variables are required.

## [0.5.0] - 2026-08-27

### Added

- The ticket list's **Waiting Time** column is now sortable (ascending/descending),
  same as the Updated column. Sorting uses the actual waiting-time duration
  (derived from `waitingSince`/`createdAt`/`closedAt`, the same source the
  waiting-time badge already reads), not the formatted "2h"/"1d 4h" display
  text. Works together with all existing filters, including Status, and with
  pagination and the detail page's Previous/Next navigation.

### Changed

- The Updated column's sort indicator now uses plain up/down arrow icons
  instead of the previous caret/sort-glyph style, for a clearer ascending/
  descending affordance. Sorting behavior is unchanged.

## [0.4.3] - 2026-08-26

### Fixed

- Agents and admins could delete a customer's own ticket attachments —
  the delete button was shown regardless of who uploaded the file, and
  `DELETE /api/tickets/[id]/attachments/[attachmentId]` never checked
  ownership either. Customer attachments are now immutable to staff: the
  delete affordance no longer renders on them, and the endpoint rejects
  the request server-side (`403`) even if called directly. Agent/admin
  attachments are unaffected — deletion still works as before for those.

## [0.4.2] - 2026-08-25

### Changed

- Continued hiding SLA (see 0.4.1): the SLA policy CRUD API
  (`/api/admin/sla-policies`), the "Show SLA & Overdue" preference API
  (`/api/tickets/sla-display`), and the default SLA policy seeded on setup are
  now disabled too — commented out, not removed, same as the rest of the SLA
  code. None of these had a UI path to them, so this closes the last
  directly-reachable SLA surface.
- The ticket list's Waiting Time column is no longer internally identified as
  `sla` — renamed to `waitingTime` (label "Waiting Time"), so the always-on
  Waiting Time feature isn't named after the disabled SLA feature it happens
  to share code with. Also fixes the "Columns" toggle dialog showing "SLA" as
  the option label even though the column itself always displayed "Waiting
  Time".

## [0.4.1] - 2026-08-22

### Changed

- SLA is hidden from the UI for now: the admin SLA policy manager, the
  per-agent "Show SLA & Overdue" setting, and the SLA metric/outcome badges no
  longer render anywhere. The underlying SLA code (`lib/sla.ts`,
  `lib/sla-policies.ts`, the policy manager, the display-preference card) is
  untouched, just commented out at each call site, and can be restored by
  uncommenting. The **Waiting Time** badge ("Open for…" / "Waiting for
  agent"/"Waiting for customer") is unaffected — it doesn't depend on an SLA
  policy.

### Fixed

- The reply composer's "Internal note" toggle no longer stays on after
  sending. Previously, if an agent left it on, their next reply — intended as
  a public, customer-facing reply — would silently stay internal, so the
  customer never saw it and the ticket's waiting state never flipped to
  "Waiting for customer".

## [0.4.0] - 2026-08-20

### Added

- Zammad migration: a **sync mode** (`pnpm migrate:zammad:sync`, or
  `MIGRATION_SYNC=1`). A plain re-run of `migrate:zammad` only ever imported
  tickets that didn't exist yet and skipped already-imported ones whole, so
  anything that changed in Zammad afterwards — a ticket being closed, new
  replies, priority/assignee/subject/tag edits, files added to a thread —
  never arrived. Sync mode re-reads those tickets and updates them in place,
  appending only the articles it hasn't copied before. It is additive: nothing
  in Docket is deleted, and work done by agents inside Docket survives.
  See `docs/deployment-and-zammad-migration.md` §7.4.
- A per-agent **"Show SLA & Overdue" preference** on the Settings page. Off,
  the ticket list's SLA column collapses to just the waiting-time badge
  instead of the full SLA/overdue badges. Stored in
  `user_ticket_table_prefs.show_sla_and_overdue`.
- **Queue tabs** ("Awaiting Our Reply" / "All Open Tickets" / "All Tickets")
  and a **quick date-range filter** ("Today" / "7d" / "30d" / "90d" / "All
  time") above the ticket list, both writing the same `view`/`range` query
  params the Filters popover already used.

### Changed

- Ticket detail URLs now use the ticket number instead of the internal id
  (`/tickets/{ticketNumber}` instead of `/tickets/{id}`) — the internal id is
  no longer exposed in the URL. Old links using the internal id no longer
  resolve.

## [0.3.1] - 2026-08-19

### Added

- A new personal **Settings** page (`/settings`, agents/admins only) for
  per-agent preferences, starting with a **"Send reply on Enter"** toggle for
  the ticket reply composer. On (the default, matching prior behavior) Enter
  sends the reply and Shift+Enter inserts a newline; off, Enter always
  inserts a newline and only the Send button submits. Stored per agent in
  `user_ticket_table_prefs.send_reply_on_enter`.

## [0.3.0] - 2026-08-18

### Changed

- Replaced Radix UI/shadcn with Headless UI + daisyUI across every
  `components/ui/*` primitive and their call sites. daisyUI component classes
  now carry appearance (`btn`, `badge`, `card`, `modal-box`, `menu`, `input`,
  `table`, …) while Headless UI supplies behavior only (focus trap, roving
  tabindex, typeahead, ARIA) for `Dialog`, `Menu`, and `Listbox`. `Popover`
  and `Tooltip` are built on `@floating-ui/react` instead. Radix UI and
  shadcn are fully removed from the project.

## [0.2.0] - 2026-08-07

### Added

- SMTP, Google OAuth, Pusher (Beams + Channels) and file storage (S3/R2) can
  now be configured at runtime from **Admin → Integrations**, not just
  `.env`. A value saved there overrides the matching env var; an install that
  only ever used `.env` sees no change in behavior.

### Changed

- Finished the rename to Docket: the Postgres database and Docker volumes
  (`support_tool` → `docket`, `support_tool_pgdata` → `docket_pgdata`,
  `support_tool_uploads` → `docket_uploads`) and the `X-Support-Tool-*`
  webhook header aliases are gone. `X-Docket-*` headers are unaffected.
- New brand mark: favicons, PWA icons and the in-app logo are regenerated
  from the new navy-and-off-white logo.

### Fixed

- The `ghcr.io/stack256org/docket` package was private, so every
  `docker pull` in the README failed with 403 for anyone not signed in to
  GHCR. The release workflow now verifies anonymous pullability and fails
  the run if a customer couldn't actually pull what was just published. The
  README's version/tag references are also now generated from
  `package.json` instead of hand-written, so they can't drift again.

#### Upgrade notes

- No manual steps. Existing `.env`-based SMTP/OAuth/Pusher/storage
  configuration keeps working unchanged; Integrations settings are optional.

## [0.1.0] - 2026-07-31

First public release.

Docket is self-hosted customer support software. Customers send a request without
creating an account and follow it through a private link sent by email. Your team
answers from a shared queue with private notes, reply targets, assignment and saved
replies. Everything lives in your own PostgreSQL database.

### What is in it

- **Customer side.** A form and an emailed private link. No account, no password. Rich
  text and attachments up to 10 MB, five per request. Customers can see their own
  history, reply, and close a request themselves.
- **Team side.** A queue with search, filtering, sorting and bulk actions. Private notes
  in the conversation that the customer never receives. Saved replies, assignment, and
  stages, priorities, categories and tags you name yourself.
- **Reply targets** per priority, whose clock pauses while you are waiting on the
  customer.
- **Admin.** User management and roles, editable stages and categories, email templates,
  API keys, an audit log, six colour presets with light and dark modes, and a first-run
  setup wizard.
- **Reports** covering per-agent volume and response times, with breakdowns by category,
  priority and tag, and a spreadsheet export.
- **Public REST API** at `/api/v1`, with hashed bearer keys, an OpenAPI 3.1 description,
  a Postman collection and a browsable reference. Enough to build both a "send a request"
  and a "my requests" page on your own site.
- **Outgoing webhooks** on ticket events, signed with HMAC-SHA256, retried with backoff,
  with delivery history and one-click redelivery.
- **Durable email** through a background worker, so a failing mail provider is retried
  rather than dropping the message.
- **Attachments** on local disk, S3 or Cloudflare R2, chosen with one setting.
- **Zammad importer** for requests, people, replies and attachments. Safe to re-run.

### Running it

- Prebuilt images for `linux/amd64` and `linux/arm64`, published to GitHub Packages as
  `ghcr.io/stack256org/docket`, rebuilt on every change and tagged on every release.
- Three Compose files: prebuilt image with PostgreSQL included, build-from-source, or
  bring your own database.
- `GET /api/health` reports database reachability and the running version, and is wired
  in as the container's own health check.
- The container runs as an unprivileged user.
- Data lives on two named Docker volumes that survive `down`, `pull`, `build` and
  `up -d`. Only `down -v` removes them.

### Known deprecations

- Every webhook delivery carries both the current `X-Docket-Event`, `-Delivery`,
  `-Timestamp` and `-Signature` headers **and** the older `X-Support-Tool-*` names with
  identical values. The old names date from before the product was renamed and are sent
  only so existing endpoints keep working. Read the `X-Docket-*` set. The aliases will be
  removed in a later release, which will be a breaking change.
- API keys issued before the rename start `stk_live_`; new ones start `dk_live_`. Old
  keys stay valid, because verification matches a hash of the whole secret and never the
  prefix.

### Known gaps

Replying by email, satisfaction ratings after a request is closed, a spreadsheet export
of the request list itself, one-click deploy buttons, and attachments and webhooks in the
public API. See the Roadmap in the README.

[Unreleased]: https://github.com/stack256org/docket/compare/v0.13.0...HEAD
[0.13.0]: https://github.com/stack256org/docket/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/stack256org/docket/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/stack256org/docket/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/stack256org/docket/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/stack256org/docket/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/stack256org/docket/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/stack256org/docket/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/stack256org/docket/compare/v0.5.0...v0.6.0
[0.2.0]: https://github.com/stack256org/docket/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/stack256org/docket/releases/tag/v0.1.0
