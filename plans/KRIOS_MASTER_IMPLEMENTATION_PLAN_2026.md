# Krios Master Product & Engineering Plan

**Consolidates and supersedes the implementation guidance in:**

- [`krios-room-lifecycle-and-audio-plan-1.md`](../krios-room-lifecycle-and-audio-plan-1.md)
- [`krios-data-management-plan.md`](../krios-data-management-plan.md)
- [`Krios_Onboarding_AI_Radar_Voice_Needs.md`](../Krios_Onboarding_AI_Radar_Voice_Needs.md)

**Prepared:** 12 October 2026  
**Status:** Architecture and delivery plan; not an assurance, legal opinion, or promise of perfect security  
**Scope:** Onboarding, structured AI context, intentions, Radar/reminders, speech input, chat/media data management, room lifecycle/retention, and optional shared room audio.

> **Important:** No plan, test suite, vendor, or architecture can make a product “100% secure.” This plan aims to reduce risk through defense in depth, measurable controls, independent verification, and incident readiness. Security and privacy claims must describe the deployed system and its actual contracts, not this proposal.

---

## 1. Executive direction

Krios should be built as an **existing-backend-first, privacy-minimising, server-authoritative system**:

1. Keep Express and Prisma as the application API and data-access boundary. Use the current PostgreSQL deployment as the durable source of truth; retain SQLite only for local development/testing where already supported.
2. Do not introduce a parallel Supabase Auth/database/message implementation just because the mobile bundle includes the Supabase SDK. Before any Supabase-specific work, inventory its live usage and decide whether it is only an existing integration or is intended to become infrastructure.
3. Treat Prisma schema and reviewed migrations as the schema source of truth. The sample SQL and UUID assumptions in the source plans are conceptual examples, not copy/paste migrations.
4. Keep durable user data structured, owned, editable, and deletable. Keep AI conversation turns ephemeral by default. Keep room chat retention explicit and enforced using server timestamps.
5. Keep authorization, scheduling, retention, media policy, and state transitions deterministic on the server. AI may interpret and phrase; it must not grant permissions or bypass policy.
6. Ship in risk-ordered stages. Core data/security and lifecycle controls precede proactive AI and voice; room audio is a separately gated, high-cost optional product feature.
7. Every phase has tests, operational visibility, rollback/recovery, and release gates. Avoid a “big bang” migration.

### Current repository baseline observed

- Mobile: Expo SDK 54 / React Native 0.81, TypeScript, Expo Router, MMKV, SQLite, Socket.IO client; Supabase client package and client module also exist.
- Backend: Express, Prisma 5, Socket.IO, PostgreSQL in production and SQLite in local development.
- Existing Prisma models include `Room`, `RoomMember`, `RoomTask`, `ChatMessage`, `ChatMessageRead`, `ChatMessageDelivery`, `DirectMessage`, `PersonalTask`, and `Notification`.
- Existing room retention field is `Room.chatRetentionDays` (default 5); room lifecycle uses `endDate` and `isActive`; task threads have `RoomTask.hasThread`.
- Existing DM delivery/read concepts already exist (`DirectMessage.deliveredAt`, `read`; room per-user delivery/read models).
- Existing package dependencies and current schema are the starting point. Verify actual production configuration and routes before implementation; repository presence alone does not prove a feature is live or configured.

---

## 2. Critical review of the source documents

Critiques are about readiness for implementation, not the value of the product goals. Strong ideas are retained in the consolidated plan; conflicting or underspecified details are corrected below.

### 2.1 `krios-room-lifecycle-and-audio-plan-1.md`

**Strong points**

- Makes room retention visible to members and limits rule changes to authorized admins.
- Correctly proposes server-calculated expiration timestamps, new-message-only policy changes, notifications, and a record of retention changes.
- Recognizes room end as a lifecycle rather than a single destructive deletion event.
- Includes idempotence-relevant concepts such as reminder regeneration, expiry, queued media deletion, and audio state versioning.
- Separates audio-control permission from upload permission and recognizes copyright, moderation, mobile background playback, data usage, and cache constraints.
- Explicitly identifies product decisions still requiring an owner.

**Gaps, conflicts, and required corrections**

1. **Conflicting persistence assumptions.** It describes Supabase Postgres as the stack. The repository currently shows Express/Prisma/PostgreSQL, SQLite local development, an existing Prisma chat schema, and a Supabase mobile client. The document must not lead to duplicate identity, messages, queues, authorization logic, or database writes. Confirm the live Supabase role before changing infrastructure.
2. **DDL is not safely executable as written.** Examples use UUID IDs and table/field names that do not match the current Prisma models, which use CUID-style string IDs and existing model names. Some foreign keys, unique constraints, cascading rules, indexes, and provider-specific types are omitted. Translate requirements into the real Prisma schema and additive migrations; do not execute these SQL snippets directly.
3. **Retention policy is not fully specified.** “Applies to new messages only” is sensible for expectation safety, but needs a fixed policy for existing rows, edits, threads, pinned messages, and messages arriving during a concurrent settings update. Expiration must be snapshotted once at message creation and must not be recalculated by later settings changes.
4. **Lifecycle states need precise timestamps and guards.** `active → frozen → ended → deleted` needs `startsAt`, `endsAt`, `frozenAt`, `frozenUntil`, `endedAt`, `deletedAt` semantics, timezone treatment, owner transfer, and behavior for task completions, invitations, reactions, uploads, and queued writes while frozen. State changes must be atomic and monotonic except for a valid renewal.
5. **Room deletion is too broad and underspecified.** Cascading delete can erase tasks, participation records, or evidence users expect to keep. Define which records are room-scoped, what aggregates survive, what support/audit metadata is retained, and which obligations override ordinary deletion. Do not leave Cloudinary assets available indefinitely while a worker retries.
6. **Reminder table uniqueness and execution safety are absent.** Schedule generation needs an occurrence key, per-member delivery records (or an equivalent dedupe model), transactional outbox, worker lease/claim strategy, retry/backoff, and cancellation/versioning. A single `sent_at` on a room-level reminder cannot represent delivery to each member or prevent duplicates across worker replicas.
7. **Local-time reminders need robust scheduling.** A named IANA timezone, DST overlap/gap rules, quiet hours, rescheduling, stale-event suppression, push-token changes, and per-recipient preference are required. “Last-day morning” is not a globally fixed instant.
8. **Premium rollover policy requires a billing source of truth.** Never trust `isPremium` or a client flag as subscription entitlement. Resolve whether “Premium room” and “owner’s premium” are equivalent using the actual billing provider and server-side entitlement verification.
9. **Audio scope is high risk and should not be in the core release.** Synchronized background audio, offline playback, a shared schedule, device clock drift, OS audio focus, foreground service requirements, licensing, takedowns, and multi-device controls form a separate product. “Keeps playing” and “stops when another audio plays” conflict with the more user-respectful requirement not to auto-resume after permanent audio-focus loss.
10. **A checkbox is not a complete copyright programme.** A user warranty does not provide Krios with a license, legal clearance, or a takedown process. Upload audio only after counsel reviews territories, terms, reporting, counter-notices, repeat infringement, and app-store obligations. Prefer a genuinely licensed catalogue for any launch.
11. **Private delivery needs specific threat controls.** Random public IDs and “signed upload” alone do not ensure private playback. Define authenticated delivery, transformation restrictions, URL expiration/token support as verified for the actual Cloudinary plan, authorization before issuing access, revocation expectations, and abuse controls.
12. **Offline sync guarantees are overstated.** An offline client cannot learn about server-side pause/skip/delete. Explain staleness, bound offline playback by policy, and reconcile on reconnect. Do not promise globally synchronized playback while disconnected.

**Disposition:** Keep room lifecycle and retention in the core roadmap after data/auth foundations. Put shared audio behind a separate discovery, legal, and technical feasibility gate.

### 2.2 `krios-data-management-plan.md`

**Strong points**

- Gives users control of local storage, data usage, cache, and deletion.
- Correctly distinguishes the message record from external media storage and calls out media reference counting for forwarding.
- Calls for thumbnails-first loading, compression, per-network download policy, an offline cache, and account deletion.
- Accurately warns against claiming end-to-end encryption when the architecture is server-readable.
- Calls out privacy-policy truthfulness, backup retention, and cost monitoring.

**Gaps, conflicts, and required corrections**

1. **Room retention conflicts with the lifecycle plan.** This file says fixed five-day expiry; the lifecycle plan says admin-configurable one-to-five days. The consolidated rule is per-room 1–5 days, default five, subject to rollout/decision approval, with expiry snapshotted on each message. User-facing copy must show the actual room value.
2. **The “migration to Supabase” may be the wrong project.** The repository already has `ChatMessage`, `DirectMessage`, delivery/read models, Express routes, Prisma, and PostgreSQL. Do not rewrite or mirror messages into Supabase without an architecture decision, migration/consistency design, and proof that current storage is actually local-only.
3. **The proposed interface/schema is not a drop-in match.** It uses UUIDs, snake_case fields, `seen`, `kind`, and `conversation_type`; the current API/schema uses CUID-style IDs and established room/DM structures/statuses. Define logical behavior first and map it to actual models; do not create a second message repository or status vocabulary prematurely.
4. **Foreign keys and tenancy rules are incomplete.** Membership scoping, sender/recipient constraints, room-membership verification, media ownership, reaction/read receipts, and relationship validation must be enforced in service/API code and database constraints where possible. Hiding data in UI is never authorization.
5. **Cloudinary details are not contractual guarantees.** Signed upload, authenticated delivery, transformation URLs, resource types, token expiry, CDN invalidation, and size limits depend on account configuration and product support. Validate vendor behavior against the actual plan; preserve provider IDs and deletion state for reconciliation.
6. **Reference counts alone can drift.** Increment/decrement must be transactional and idempotent; deletion requires a worker state machine, unique asset key, race protection, periodic reconciliation, and a defined policy for failed deletions. Avoid deleting a shared asset when another live message references it.
7. **Storage and network counters need privacy and accuracy boundaries.** The app can estimate bytes, but cannot observe every OS/network cache transfer. Label metrics approximate, never use them for billing/security decisions, bound retention, and avoid storing detailed per-message activity unnecessarily.
8. **The cache policy needs privacy and eviction semantics.** Define account-scoped encryption/key handling, logout and shared-device behavior, cache corruption recovery, per-account isolation, exclusion of pending uploads, and what happens when a user’s device has insufficient storage.
9. **Delete semantics are incomplete.** “Delete for everyone” must cover moderation/legal takedown and privacy requests, edit/tombstone policy, forwarded-media references, device caches, notification previews, backups, and retention windows. Permanent deletion from backups may be delayed; disclose actual timing.
10. **Room expiry and deletion jobs need safe operations.** “Every few minutes” is not a consistency strategy. Expiration should be enforced in reads immediately; workers should be idempotent, lease-claimed, observable, bounded, retryable, and safe under multiple replicas.
11. **“All messages live in Supabase” is inaccurate against inspected source.** The current repository has a Prisma/PostgreSQL backend. State of production data must be confirmed; this plan does not assume that local-only testing or a Supabase migration has been completed.
12. **The documentation calls a database’s encryption “secure storage” without naming access controls.** Encryption at rest is not a substitute for least privilege, tenant authorization, secret management, audited operational access, backups, and incident response.

**Disposition:** Keep the data-minimisation, storage-management, upload, cache, and truthful privacy principles. Replace Supabase migration instructions with a staged audit of the existing Prisma/PostgreSQL message source of truth.

### 2.3 `Krios_Onboarding_AI_Radar_Voice_Needs.md`

**Strong points**

- Clearly separates chat turns from saved tasks, intentions, preferences, reminders, and explicitly saved memories.
- Keeps user consent, confirmation, correction, and “no guilt” behavior central.
- Correctly assigns time, permissions, scheduling, and safety limits to deterministic application services rather than the model.
- Avoids hidden listening, accidental voice sending, transcript archives, and unconsented model training.
- Includes useful onboarding, notification, transcription, quality measurement, failure fallback, and usability-test criteria.
- Treats Radar as event-driven and user-controlled rather than a continuously thinking agent.

**Gaps, conflicts, and required corrections**

1. **MVP scope is too large as one build.** Six onboarding screens, structured memory, a generalized AI platform, task/intention APIs, Radar, notification actions, voice transcription, weekly review, and product metrics risk a long, brittle release. Deliver foundations, one confirmed task/intention path, and explicit reminders first.
2. **The 1–2 minute onboarding target is unvalidated.** Six steps and a first-task confirmation may exceed that target. Use a short, skippable flow and test completion time and comprehension with real users; do not force every product concept up front.
3. **Several proposed APIs may duplicate existing routes/services.** Treat endpoint lists as logical boundaries, then map onto existing `backend/routes`, validation middleware, auth, task, notification, and AI services. Do not create an endpoint/service for every table noun.
4. **Provider references and model names age quickly.** Verify official current docs, supported SDK/platform versions, privacy terms, regional processing, pricing, retention, and data-use controls when selecting providers. No provider name in this plan is a permanent endorsement.
5. **AI action safety needs a stronger boundary.** JSON/schema validation is not authorization. Treat model output as untrusted input; allowlist operations, bind IDs to authenticated ownership, validate transitions and policy server-side, require idempotency, and require fresh confirmation for ambiguous, recurring, destructive, or externally visible actions.
6. **Prompt injection and tool abuse need explicit coverage.** User-provided text, room content, task descriptions, retrieved memories, and transcription are untrusted data. Never execute instructions found inside retrieved content; separate policy from data, constrain tools, validate outputs, and test adversarial cases.
7. **“No transcript stored” needs a full data-flow definition.** Mobile state, API access logs, reverse proxies, crash tools, provider retention, local backups, retry queues, and analytics can all retain text. Define retention at each boundary and verify actual provider terms/configuration.
8. **Timezone and date parsing need ambiguity handling.** “Tomorrow at 6,” DST transitions, locale, travel, and device timezone changes require a resolved date/time preview and explicit disambiguation where needed. The model must not calculate the authoritative schedule.
9. **Notification numbers are hypotheses.** A one-to-three-per-day cap and four-hour gap need product testing; distinguish user-scheduled reminders from optional nudges, but still prevent overload. Preserve explicit user choice and provide immediate pause.
10. **“Ignored notification” should not be interpreted as user intent.** OS delivery/open telemetry is incomplete. Adapt only conservatively and transparently; do not infer sensitive traits or silently alter user-authored schedules.
11. **Voice privacy and persistence are underspecified operationally.** Define upload authorization, temporary-object TTL and cleanup, partial failure cleanup, provider request deletion behavior, file scanning/limits, accessibility alternatives, and retention proof before release.
12. **Success metrics could become invasive.** Measure aggregates and opt-in quality signals; minimize identifiers, define retention and access controls, and avoid transcript-level content in analytics.
13. **Human review and policy operations are missing.** AI abuse reports, harmful or erroneous action handling, prompt/version release, provider outage, model drift, and rollback need owners and runbooks.

**Disposition:** Retain the behavioral principles. Split into a small consent-first onboarding and structured actions MVP, then deterministic reminders, then optional voice. Keep Radar and AI wording subordinate to backend rules.

---

## 3. Reconciliation: canonical decisions for this plan

| Topic | Canonical starting decision | Gate / qualification |
|---|---|---|
| Application backend | Existing authenticated Express + Prisma services | Audit production deployment and actual Supabase usage before selecting any database change. |
| Durable source of truth | Existing production PostgreSQL through backend services | SQLite remains local-dev/offline cache where it already belongs; mobile must not bypass authorization via direct writes. |
| ORM/migrations | Prisma schema plus reviewed, additive migration process | No raw sample SQL copied without mapping, migration rehearsal, and rollback plan. |
| Room retention | Per-room 1–5 days, default 5; server-set expiration; new messages use the setting at creation | Product owner must approve before public UI/policy. Existing message expiry behavior must be audited before changing. |
| Retention changes | Apply prospectively; preserve stored `expiresAt` for existing messages | If retroactive change is desired, require a separately approved migration and clear member notice. |
| Threads | Existing optional `RoomTask.hasThread`/task nodes are starting point | Verify which exact message type must expire and whether it uses `ChatMessage` or `RoomTaskNode`; avoid duplicate thread storage. |
| Room life | Existing `endDate`/`isActive` are current baseline | Add explicit states/timestamps only after lifecycle state machine and data migration are approved. |
| AI transcripts | Ephemeral by default; structured data is durable only after user action | Map and remove existing client/server/provider persistence, logs, caches, and analytics that violate this. |
| AI actions | Model proposes; backend validates; user confirms where needed | No model decision can authorize resource access or bypass business rules. |
| Voice | Tap-to-record/dictate; review/edit before send/action; temporary audio by default | Provider and retention agreement must be reviewed before enabling external processing. |
| Notifications | Server-authoritative durable schedule; deterministic eligibility/dedupe; safe template fallback | Client/local scheduling may supplement, not replace cross-device source of truth. |
| Media | Existing Cloudinary path, if verified, behind backend-issued authorization and policy | Verify plan support for private/authenticated delivery, expiring links, transformations, resource types, and deletion. |
| Room audio | Not part of initial core launch | Feasibility and legal gates before any implementation. |
| Security claim | Reduce and continuously measure risk | Never claim “100% secure,” “end-to-end,” or instant erasure unless independently verified and true. |

---

## 4. Target architecture

```text
Expo mobile app
  ├─ UI / accessible review and confirmation
  ├─ typed and deliberate voice input
  ├─ MMKV preferences and encrypted/isolated local state where feasible
  ├─ SQLite offline cache and retry outbox
  └─ Socket.IO realtime updates
             │ HTTPS / WSS; short-lived authenticated requests
             ▼
Express API (authoritative boundary)
  ├─ Authentication + authorization + validation + rate limits
  ├─ Existing room, DM, task, intention, notification services
  ├─ AI orchestration (untrusted proposals only)
  ├─ Media upload/delivery authorization
  ├─ Outbox and idempotent job scheduling
  └─ Audit/security telemetry without content payloads
             │
             ├── Prisma ── PostgreSQL (authoritative durable records)
             ├── Job worker/cron (durable notifications, retention, deletion)
             ├── Cloudinary (media only, when verified/configured)
             └── Model/transcription providers (minimum necessary data)
```

### Architecture constraints

- No second durable store for messages unless an approved migration ADR documents source of truth, consistency, cutover, backfill, replay, rollback, and data deletion.
- Mobile clients never receive database credentials, Cloudinary API secret, model API keys, or privileged service tokens.
- Socket payloads are authenticated, validated, scoped, rate-limited, and treated as untrusted even after authentication.
- Database reads select only required columns; list APIs paginate and use stable cursors.
- All cross-system side effects use an outbox/worker or another durable, retryable mechanism; never rely on “DB write succeeded, socket emit probably happened.”
- Keep provider adapters behind a small interface only where there is a real need for provider replacement; avoid speculative abstractions.

---

## 5. Non-negotiable engineering invariants

1. **Ownership:** every user-owned read/write is scoped by authenticated `userId` on the server.
2. **Membership:** room operations re-check active membership and role on every sensitive API/socket action; UI visibility is not authorization.
3. **Least privilege:** separate regular member, admin/owner, upload, audio-control, and support capabilities.
4. **Validation:** validate shape, size, enum, length, ownership, state transition, rate, and media metadata on the server.
5. **Idempotence:** create/update/delete, reminders, notifications, room transitions, and media reference operations tolerate retries and duplicate events.
6. **Truthful UX:** distinguish queued, accepted, persisted, delivered, read, failed, offline, and stale states. Never show success when persistence failed.
7. **Retention:** server decides expiry; expired data is excluded from reads immediately even if physical cleanup is pending.
8. **Consent:** no durable memory, recurring reminder, persistent recording, room visibility, or action without clear user authorization.
9. **No content in operational telemetry:** never log transcripts, private message bodies, audio, signed media URLs, tokens, or full prompts by default.
10. **Accessibility and data constraints:** support low-cost devices and networks; all critical interactions work without voice, animation, or push permission.
11. **Recovery:** every destructive job has a dry-run or bounded batch mode, an observable backlog, retry policy, and documented recovery.
12. **Claims follow implementation:** privacy/security copy ships only after its statements are tested against production configuration and provider terms.

---

## 6. Data classification, ownership, and lifecycle

### 6.1 Data classes

| Class | Examples | Default handling |
|---|---|---|
| Authentication/security | Auth tokens, reset data, push tokens | Secure storage, narrow access, rotation/revocation, short logs. |
| Private user content | DMs, tasks, intentions, transcripts before action | Only required services; no general analytics; explicit ownership and delete behavior. |
| Room-shared content | Room messages, task nodes, uploaded media, room settings | Membership/role-scoped; visible retention rules; room-end policy. |
| Operational metadata | Request IDs, event IDs, job status, delivery timestamps | Minimal, access-controlled, time-bounded retention. |
| Derived product metrics | Aggregate onboarding, reminder, upload counts | Minimized/aggregated; retention and access defined; no raw content. |
| Local cache | Recent messages, media, temporary audio/transcript | Rebuildable where possible; account-isolated; bounded; clear on logout/account deletion. |

### 6.2 Required lifecycle matrix before implementation

Create and approve a registry with: data field/table, purpose, owner, lawful/product basis, location/provider, retention, deletion mechanism, backup behavior, log exposure, export behavior, and access role. Include:

- DMs and room messages;
- room chat/task thread content;
- uploaded files and Cloudinary public IDs;
- local SQLite/MMKV/files/cache;
- temporary AI turns and request bodies;
- saved user preferences, intentions, reminders, and notes;
- notification inbox, push payloads, and push tokens;
- audio upload/transcription temporary objects;
- deletion jobs, support audit events, and backups.

No feature is launch-ready until each row has an owner and deletion/export story.

### 6.3 Data subject operations

- Export structured records and user content through authenticated, rate-limited jobs with expiry-limited download access.
- Account deletion runs as an observable multi-stage job: revoke sessions/tokens, stop future reminders, delete/anonymize first-party records, queue provider assets, clear caches on active devices where possible, and record completion status without retaining content.
- Explain backup retention using the actual PostgreSQL/provider backup policy; deletion from live systems is not the same as immediate removal from immutable backups.
- “Delete for everyone,” moderation removal, legal hold, room expiry, account deletion, and user-local hide are distinct operations and must not be conflated.

---

## 7. Database and API design direction

### 7.1 Schema rules

- Modify existing Prisma models where semantics match; add a new model only where a separate lifecycle/relationship is justified.
- Do not change current CUID-style identifiers to UUIDs as part of these features. Treat IDs as opaque strings across API/mobile.
- Use explicit enums or validated constants for lifecycle/status values; avoid unbounded free-form strings where state drives authorization.
- Add foreign keys, unique constraints, compound indexes, and cascade/restrict rules deliberately. Review every cascade for user-data loss.
- Use UTC instants for persisted timestamps and IANA zones for user scheduling preferences.
- Add indexes based on measured query shapes, including room/status/end time, message conversation/time, due reminder claims, and deletion queue state.
- Prefer additive migrations; use expand → backfill → dual-read/write where unavoidable → verify → contract. Never use destructive `db push --accept-data-loss` on production.
- SQLite and PostgreSQL must both be tested for supported schema behavior; use provider-specific migrations only when the repository already requires them and document divergence.

### 7.2 Logical records to map to current schema

These are requirements, not instructions to create all-new tables:

- Room settings: `chatRetentionDays`, explicit lifecycle status/timestamps, `autoRollover` only if approved.
- Chat messages: server-generated `expiresAt` or equivalent nullable field for room messages; null for DMs.
- Retention audit: actor, room, old/new value, time, request/event id; never message content.
- Room reminder occurrence: room, schedule version/kind, target instant, dedupe key, state.
- Per-recipient notification delivery/action: target user, notification key, send attempts/state, action timestamp.
- Media asset and references: provider asset ID/resource type, owner, size/type metadata, lifecycle status, reference integrity.
- AI preferences/intention/reminder rule: user ownership, explicit confirmation/source, pause/delete and timezone fields.
- Temporary transcription: short-lived job/reference only if provider workflow requires it; no permanent recording by default.
- Audio records only after the room-audio gate: track, license/source, rights report, permission audit, room playback version/state.

### 7.3 API/service contracts

For each endpoint/socket operation specify authenticated actor, authorization rule, input schema, output, idempotency key, rate limit, expected errors, side effects/outbox events, and audit fields.

- Reuse current room/message/task/notification routes when their contract is safe; adapt code rather than building parallel endpoints.
- Socket handlers must call the same domain service/authorization logic as HTTP handlers.
- Never trust `userId`, `role`, `isPremium`, `membershipStatus`, `expiresAt`, notification time, or media ownership supplied by a client.
- Return stable error codes for validation, permission, conflict, expiry, offline, and retryable server conditions.
- Paginate messages and large lists by opaque cursor; enforce a server maximum page size.

---

## 8. Security and privacy controls

### 8.1 Threat model to maintain

Include at minimum:

- malicious/compromised mobile clients changing room IDs, user IDs, roles, expiration, or upload metadata;
- IDOR across users, DMs, rooms, task threads, media, notifications, and exports;
- stolen auth/push/device credentials and session replay;
- malicious media (spoofed MIME, polyglots, decompression bombs, oversized files, parser exploits);
- leaked or replayed Cloudinary URLs/signatures;
- socket event floods, room-join abuse, typing spam, and forged stale events;
- prompt injection from user text, retrieved memories, room posts, task descriptions, and speech transcription;
- model-generated unauthorized or duplicate writes;
- notification data exposed on a lock screen or sent to the wrong user;
- worker retry races, duplicate cron workers, partial deletion, and queue poison messages;
- secrets or content exposed through logs, crash reports, analytics, backups, or dev configuration;
- dependency compromise and insecure build/release configuration.

Revisit this model before each feature that adds a provider, data type, or privileged worker.

### 8.2 Authentication and authorization

- Keep token validation and role/membership checks server-side; verify issuer, audience, expiry, and signing-key rotation strategy.
- Apply per-resource authorization to every route and socket handler. For a DM, verify actor is sender/recipient and no applicable block/restriction exists. For a room, verify active membership and role at time of action.
- Enforce admin operations (retention changes, renewal, room settings) on the backend and persist actor attribution.
- Use per-user/per-room permission records for any future audio capabilities; revoke on member removal and role changes.
- Apply rate limits by account, IP/device as appropriate, and operation; add stricter limits to login, signing, AI, upload, report, and high-fanout event paths.
- Review account enumeration and timing differences on authentication/friend lookup APIs.

### 8.3 Input and file handling

- Validate all client input with existing Joi middleware (or repository-standard validator) plus domain checks.
- Limit message lengths, task descriptions, transcript sizes, filenames, request body sizes, and all uploads.
- For files, validate declared and detected content type, extension allowlist, magic bytes where practical, size, duration/dimensions, and provider response; do not trust client MIME.
- Strip EXIF/location metadata from images where the feature does not require it; make behavior clear.
- Keep uploaded content quarantined or inaccessible until validation completes where processing is asynchronous.
- Consider malware scanning for supported documents before distribution. If not feasible at launch, restrict file types and clearly bound risk.
- Do not expose original filesystem paths or raw provider error messages to clients.

### 8.4 Secrets, transport, and data-at-rest

- Enforce HTTPS/WSS, secure cookies where applicable, secure native token storage, and no production secrets in source or Expo public environment variables.
- Public/mobile Supabase anon keys are not service secrets, but any direct Supabase access requires correctly configured RLS and must not be assumed safe by key secrecy alone.
- Use a managed secret store/environment configuration, rotate credentials, and scan repository/build artifacts for secrets.
- Restrict database/service credentials and Cloudinary/model keys to backend processes with minimum permissions.
- Verify encryption at rest and backup protections for actual hosting plans; document that this does not make server-stored messages end-to-end encrypted.
- Avoid logging authorization headers, signed URLs, SQL parameters containing private content, model prompts, transcripts, and attachment content.

### 8.5 AI/tool boundary

- Treat all model output as untrusted data.
- Give the model a minimum, intent-specific context; do not query arbitrary user IDs or let the model choose tenant scope.
- Allowlist tool names and fields; backend derives actor/owner from auth. Validate ownership, state transitions, and business invariants before writes.
- Use idempotency keys; perform writes transactionally where supported; require confirmation for ambiguous, recurring, destructive, or externally visible actions.
- Separate instructions from retrieved/user content; retrieved records never become system instructions.
- Use strict structured output validation and fail closed for action execution. If model output is invalid, ask for correction or provide non-mutating help.
- Keep model and transcription credentials server-side. Review provider training/retention settings, DPA/terms, regions, and deletion semantics.
- Version prompts, tools, and model configuration; run regression and adversarial evaluations before deployment. Have a rapid rollback path.

### 8.6 Privacy notices and truthful claims

- Never claim end-to-end encryption unless a genuine E2EE protocol is implemented, independently reviewed, and key management supports the claim.
- Explain who can technically access server-stored content and under what operational circumstances; legal/support wording requires organization confirmation.
- Explain third-party model/transcription processing when content leaves the device.
- Explain room retention values, prospective rule changes, room-end deletion, backup delay, and limits of recipient deletion.
- Explain if downloaded audio or voice notes are retained and how a user deletes them.
- Get qualified legal review for privacy notices, consumer rights, data processing, copyright, and target-market requirements.

---

## 9. Messaging, media, cache, and storage plan

### 9.1 Establish current truth first

Before migration work:

1. Trace current send/read/delivered paths in mobile, Express routes, Socket.IO, Prisma, PostgreSQL, and local SQLite.
2. Confirm production DB/provider and whether Supabase tables are in active use. Inspect configuration securely; do not paste secrets into plan/logs.
3. Identify offline queue and cache source-of-truth behavior, data loss windows, and account switching behavior.
4. Document current delete, forwarding, read/delivery receipt, attachment, and room expiry semantics.
5. Make no schema migration until this inventory is accepted.

### 9.2 Message status and reliability

- Preserve one canonical user-facing lifecycle across DMs and rooms: local pending/sending → server accepted/sent → recipient device delivered → read/seen, with explicit failure/retry.
- Keep server persistence acknowledgment separate from recipient-device delivery and read receipts.
- Receipt updates must be authenticated, message-scoped, idempotent, and cannot advance another user's message.
- Persist first, then emit or enqueue realtime event through an outbox; reconnect fetch reconciles missed events.
- Offline send queues preserve local IDs and map idempotently to server IDs; retries never duplicate messages.

### 9.3 Media pipeline

- Ask backend for an upload intent after validating user, membership, type, size, quota, and rate.
- Use short-lived, narrowly scoped upload authorization; do not send Cloudinary API secrets to mobile.
- Store provider asset identifiers and normalized metadata in the database; do not use arbitrary client-supplied URLs as trusted media.
- Generate thumbnail/preview URLs server-side or through a shared validated helper; enforce allowed transformations.
- Private media must be access-controlled at delivery time. Confirm Cloudinary authenticated delivery/token features and CDN caching behavior for the real account before promise.
- Model asset lifecycle explicitly: pending upload → ready → referenced → deletion queued → deleted/retry/dead-letter.
- Ref counts must be changed atomically with message creation/deletion/forwarding. Add a reconciliation job against live references; avoid unsafe provider prefix deletion without enumerating/validating ownership.
- Use bounded retries with exponential backoff and jitter, dead-letter state, alert threshold, and manual replay tooling.
- User deletion/room expiry/delete-for-everyone should delete local references immediately and queue provider deletion; explain any provider/CDN/backup delay.

### 9.4 Mobile cache and data controls

- Keep a bounded recent-message cache, cursor-based history, and media cache with LRU eviction. Use actual file sizes and guard for low disk.
- Exclude pending local uploads from eviction; preserve recoverability or report when app data is cleared.
- Separate accounts on shared devices; wipe user-scoped DB/MMKV/files on logout or account removal, and verify cleanup on reinstall/switch flows.
- Keep counters approximate and on-device unless aggregate sync is essential. Never use them as an exact bill or forensic audit.
- Data saver defaults must be tested for network type uncertainty; when state is unknown, avoid large automatic transfers.
- Accessibility text and download controls must state file size and explain tap-to-download.

---

## 10. Room retention and lifecycle

### 10.1 Message retention

- Values: 1–5 days, default 5, once product owner and privacy counsel approve.
- On message creation, backend reads current room setting and writes immutable `expiresAt = serverCreatedAt + retentionDays`; never trust client time.
- Existing messages retain their original expiry when admins change settings. New value applies to future messages only.
- Exclude expired messages from every history, search, export, notification preview, and socket catch-up response immediately, even before physical deletion.
- Clarify exact scope: user/system room messages, task-thread messages/nodes, attachments, reactions, replies, pinned messages, and delivery/read receipts. Default proposed rule: all room-chat content and associated reactions/attachments expire together; task completion/points/streaks are separate durable records. Decide whether task nodes count as chat before implementation.
- Retention change requires owner/admin authorization, valid enum/range, rate limit, transactionally stored audit row, system event, user notification, and visible current setting for members.
- Avoid push on every change by default; push on shortening only is a candidate policy and must be tested against user notification preferences.

### 10.2 Room lifecycle

Use a defined server state machine and transition table before adding columns:

| Current | Event | Next | Required guard |
|---|---|---|---|
| active | end time reached | frozen | Server clock; atomic claim; write lifecycle event. |
| frozen | valid admin renewal | active | Within configured renewal window; current admin; entitlement only if applicable. |
| frozen | grace ends | ended | Worker claim/idempotency; cancel pending work. |
| ended | deletion policy satisfied | deleted/anonymized | Retention/legal policy; media cleanup state accounted for. |

Proposed starting defaults for product approval:

- Room duration up to 30 days per cycle; do not silently change existing rooms with no end date.
- 48-hour frozen/read-only grace after scheduled end.
- Renewal available in the last three days and during grace, subject to explicit product approval.
- Freeze behavior: no new messages, uploads, task completion/points, invitations, or audio control unless a documented exception; reads and export follow membership/privacy rules.
- Premium auto-renew excluded until provider entitlement, cancellation/refund/lapse, owner transfer, and member notification semantics are verified.
- Rooms do not disappear from client lists as success until the server confirms lifecycle transition.

### 10.3 Reminders and cleanup jobs

- Store schedule version and unique occurrence/dedupe key; generate individual recipient eligibility only for active members.
- Use durable outbox/queue. Claim jobs with leases or database-safe locking to prevent duplicate workers.
- Recheck room state, member status, notification preferences, quiet hours, timezone, and schedule version immediately before send.
- Renewal cancels/invalidate old schedule generation and creates a new version.
- Cleanup proceeds in bounded batches; each stage is resumable and observable.
- Preserve minimal support audit metadata for configured retention only; do not retain message contents merely to prove deletion.
- Send metrics and alerts for lag, retry rate, oldest pending job, deletion failures, and stuck room state.

### 10.4 Room-end data policy

Before release, publish an approved matrix for:

- messages, attachments, task threads/nodes, reactions, receipts;
- active room tasks and assignments;
- task completion/points/streak aggregates;
- invitations, membership and roles;
- room cover/avatar;
- audio records/cache (only if enabled);
- reminder rows and notifications;
- moderation/legal reports and audit metadata.

Do not use a broad cascade as a substitute for this policy. Personal achievements should survive only if their source is independently stored and the product/legal policy supports it.

---

## 11. Onboarding, AI context, and structured actions

### 11.1 Onboarding MVP

Use a short, skippable flow; validate rather than assume the proposed six screens:

1. Welcome and concise product promise.
2. Preferred name/tone only if useful; identity can be skipped.
3. Optional support preference (including “I’ll ask when I need help”).
4. Optional first task/intention input, typed or deliberate dictation.
5. Confirm exactly what will be saved and whether any reminder is enabled.

Save progress safely and support resume/edit. Do not request microphone/push permissions at launch. Keep core use possible after skipping or AI/provider failure. Test time-to-complete, skip rate, comprehension, accessibility, and first useful action.

### 11.2 Data distinctions

Keep distinct domain concepts:

- ephemeral chat turn;
- preference;
- explicitly confirmed saved memory;
- intention;
- task;
- reminder rule;
- persistent note/voice attachment.

Clear-chat clears only ephemeral conversation state and cache. It does not delete independently confirmed records; say so plainly. Delete/forget actions target specific durable records and cancel their jobs.

### 11.3 Context builder

- Retrieve only relevant records and only for the authenticated user.
- Use bounded recent turns for follow-up context; never assume older turns remain if cleared/expired.
- Prefer exact/status filtering and compact fields; limit records and tokens, redact irrelevant sensitive fields.
- Include provenance, timestamps, current timezone, and uncertainty in internal context where needed.
- Never tell a user “I remember” based on hidden data they cannot inspect; explain which saved intention/task is being used.
- Test that personal data cannot enter room contexts, another user's context, logs, or notifications.

### 11.4 Action execution

1. Interpret user input into a proposed action.
2. Resolve referenced records only within authenticated scope.
3. Validate schema, permissions, date/time, conflicts, recurrence, and state transition.
4. Ask a focused clarification when multiple materially different meanings remain.
5. Show confirmation of durable/recurring/destructive action.
6. Execute idempotently; return persisted outcome, then update UI.
7. If execution fails, show failure and preserve draft/input; never narrate a successful save.

No automatic task or intention from a vague aspiration. Explicit, unambiguous requests may avoid redundant confirmation only if existing product policy allows and the user sees what was saved.

---

## 12. Radar and notification delivery

### 12.1 Deterministic engine

Candidate eligibility is server-side and auditable through reason codes:

1. source task/intention exists and is active;
2. user opted in to this kind of reminder;
3. due time/window matches in user IANA timezone;
4. quiet hours and user schedules permit delivery;
5. cooldown, cap, and dedupe keys permit it;
6. no completion, deletion, pause, reschedule, or stale generation invalidated it;
7. device/token/channel supports delivery or in-app fallback is available.

AI must not choose whether a notification is authorized, override quiet hours, or turn every event into a nudge. If optional AI wording fails validation or times out, use a reviewed static template.

### 12.2 Cadence, timezone, and actions

- Start conservatively and use telemetry/usability evidence to tune. The source document’s 1–2 proactive pushes/day, hard cap 3, and four-hour spacing are candidate defaults, not validated facts.
- Separate user-scheduled reminders from optional nudges while retaining a global anti-overload policy. User can pause immediately.
- Store IANA timezone and recalculate after timezone, DST, due-time, quiet-hour, and device changes.
- Define behavior for ambiguous local times during DST jumps/repeats; preview the resolved date/time before scheduling.
- Never infer task completion from a push open. Only user action or authoritative app state completes it.
- Notification actions are idempotent and revalidate task/intention status before mutation.
- Use privacy-safe lock-screen content by default where users can choose.

### 12.3 Push/in-app reliability

- Backend is durable schedule source of truth; local notifications supplement only for supported near-term/platform cases.
- Use stable dedupe key and idempotent inbox insertion; record queued/sent/provider-accepted/failed distinctly. Do not label “sent” as device-delivered unless provider offers that evidence.
- Handle invalid tokens, denied permission, reinstall, device replacement, retry, and tap deep link to deleted item.
- Do not put private task/intention titles into payload unless user preference and platform privacy behavior explicitly permit it.
- Verify Android channels, iOS categories/actions, app foreground behavior, and native dev-build/release behavior on actual devices.

---

## 13. Voice and transcription

### 13.1 MVP interaction

- Microphone begins only on a deliberate user tap/press with a visible recording state and cancel/stop controls.
- Request permission in context; denial leaves typing usable.
- Transcription returns editable text; never auto-send or execute an action from uncertain audio.
- User chooses whether to send text to AI, save as a note, or discard. Persistent audio requires a separate explicit save flow.
- Apply the same task/intention confirmation and authorization rules as typed input.

### 13.2 Provider and temporary data controls

- Select a provider only after benchmark, security/privacy review, region/retention terms, data-processing terms, cost, latency, language coverage, and supported Expo/native SDK verification.
- Upload temporary audio through an authenticated, short-lived, size/duration-limited path. Validate actual type/size; no base64 database blobs.
- Delete audio and provider upload handles on success, failure, discard, and TTL expiry; run a sweeper for abandoned objects.
- Do not store raw transcripts/audio in analytics, crash reports, proxy logs, or generic DB logs.
- Provider errors preserve typed input and offer retry/edit/cancel; never return success-shaped empty text.
- Version benchmark set; use consented, de-identified recordings and delete test data under a stated policy.

### 13.3 Voice quality acceptance

Measure transcription quality and action-critical entity accuracy (names, dates, times, numbers), correction rate, latency, retry/abandon rate, and task/intention extraction after correction. Include target accents/languages, code-switching, noise, speech corrections, varied microphones, and long prompts. Do not show user confidence scores without calibration.

---

## 14. Shared room audio: separate feasibility and launch gate

### Decision

Do not implement shared audio in the core release. First ship room security/lifecycle, then perform a bounded technical/legal discovery.

### Discovery gate

Before a prototype, obtain written answers for:

- licensed content catalogue versus user upload, distribution rights, countries, takedown process, counter-notice, repeat infringement, and app-store policy;
- whether Cloudinary plan/terms support the intended private audio delivery/transcoding;
- platform support for Expo SDK 54 and current Android/iOS background audio policies;
- audio-focus behavior, consent, autoplay defaults, and one-room-versus-many-room product behavior;
- offline staleness and maximum offline playback duration;
- per-room/user storage caps, Wi-Fi-only defaults, cache deletion, and network usage;
- server schedule/version protocol, clock offset, queue semantics, and recovery when socket is disconnected.

### If approved

- Model explicit permissions separately for upload and control, revocable immediately by server.
- Server validates every action and increments a monotonic state version.
- Track metadata and content authorization are room-scoped; no public listing.
- Require genuine license/source metadata for library tracks. User rights checkbox is supplemental, not a license grant or legal clearance.
- Implement reporting, moderation/takedown queue, operator SLA, repeat-infringer policy, and legal escalation before upload launch.
- Do not auto-resume after permanent focus loss. Explain offline playback as stale until reconnect.
- Do not claim exact cross-device sync; define a measured drift tolerance and behavior when a track is unavailable.
- Include audio cache in storage settings and deletion jobs.

---

## 15. Performance, reliability, and UX quality

### 15.1 Mobile and network

- Design for weak Android hardware: list virtualization, stable keys, bounded local data, image thumbnails, no network dependency for cached screen first paint.
- Paginate and avoid N+1 queries; use measured query plans and indexes.
- Keep socket events small, scoped, rate-limited, and coalesced; reconnect by cursor/version rather than replaying unbounded history.
- Compress images before upload where supported; cap files server-side; avoid video/audio auto-download on cellular by default.
- Respect reduced motion, safe areas, screen readers, Dynamic Type/text scaling, contrast, and accessible tap targets.
- Test Android/iOS native dev builds; browser behavior is not proof of native behavior.

### 15.2 Reliability behavior

- Define timeout, retry, exponential backoff with jitter, maximum attempts, and cancellation for each external dependency.
- Retry only safe/idempotent operations; do not blindly retry non-idempotent AI actions or media deletion.
- Circuit-break provider outages where appropriate; keep task/room access and deterministic reminders functional if AI fails.
- Use database transactions around coupled state changes; use outbox events for cross-service work.
- Reconnect should reconcile server version/cursor and clear stale typing/presence state.
- Avoid broad catch-and-ignore behavior for critical writes/deletes. Log a redacted error with request/job ID and return an honest failure state.

### 15.3 Candidate SLOs (validate with baseline)

These are initial engineering targets to confirm with production measurements, not current guarantees:

- API p95 under 500 ms for non-AI list/detail endpoints at expected launch load.
- Message persistence acknowledgment p95 under 1 second on healthy network.
- App cached conversation first paint under 1 second on a mid-range supported phone.
- No duplicate durable messages or reminder actions under retry/reconnect tests.
- Scheduled reminder dispatch starts within five minutes of due time under normal worker health; platform push delivery is separately measured.
- Media deletion queue age and error-rate alert thresholds set before public media scale.
- Every SLO has instrumentation, dashboard owner, and an incident threshold.

---

## 16. Delivery phases and dependencies

Do not begin all tracks in parallel. A release owner maintains tickets, dependency edges, and acceptance evidence.

### Phase 0 — Product decisions and current-state audit

**Deliverables**

- Current production data-flow diagram and inventory (Express, Prisma, PostgreSQL provider, Supabase client/use, Socket.IO, Cloudinary, AI/transcription, local SQLite/MMKV).
- Trace message writes/read/delivered, room membership authorization, AI context, notification, deletion, and upload paths.
- Approve canonical retention, room-end survival, thread scope, DM deletion semantics, account deletion/backups, privacy/access claims, and audio exclusion.
- Threat model and data-lifecycle registry.
- Migration and rollback conventions; owner assigned per service.

**Exit:** No unresolved source-of-truth conflict; data/privacy/legal owners named; no destructive schema step without approved rollback.

### Phase 1 — Security and data foundations

- Normalize server-side authorization across HTTP and socket services.
- Validate and rate-limit high-risk routes/events; add idempotency to mutating operations.
- Remove private-content logging and verify all log/proxy/crash paths.
- Add outbox/job claim/lease primitives only as needed by actual worker architecture.
- Establish data deletion/export and provider asset reconciliation design.
- Add focused security tests for IDOR, membership, role checks, account isolation, and block restrictions.

**Exit:** Unauthorized cross-user/room reads and writes are denied in automated tests; error/failure semantics honest.

### Phase 2 — Messaging and media integrity

- Document current source of truth and keep existing Prisma message models unless migration evidence proves replacement necessary.
- Verify message status flow, local IDs, retry idempotency, read/delivery receipts, socket replay/reconciliation.
- Harden upload intent, media authorization, file validation, quotas, and delete/reference lifecycle.
- Bound local cache, account switching, logout cleanup, offline retry, and implement the integrated Settings → Storage and data experience: storage usage/category breakdown, clear-cache action, data-saver and per-network auto-download controls, quality/cache-limit preferences, with the related settings persisted and enforced by the app.
- Remove the “Made with love” line from the Settings footer as part of the Settings UI pass.
- Add tests for duplicate/retry send, app kill/relaunch, offline, forwarded media, deletion, and cache eviction.

**Exit:** No duplicate messages across retries; active members only can read; media deletion/references reconcile; offline behavior documented.

### Phase 3 — Room retention and lifecycle

- Add prospective immutable expiry to room chat records and cover all message endpoints, pagination, search, sockets, local cache, notifications, and exports.
- Add retention change audit/notice and member-facing current rule.
- Implement lifecycle state transitions, frozen restrictions, reminder schedule versioning, renewal and end policy.
- Add safe worker claiming/retries, deletion queues, alerting and dry-run.
- Verify task threads/nodes and durable completion history match approved survival matrix.

**Exit:** Clock-controlled tests prove expiry, no leakage after expiry, no duplicate reminders, safe renewal, and resumable deletion.

### Phase 4 — Onboarding and structured AI actions

- Implement short, skippable onboarding/preferences.
- Add structured intention/task confirmation using existing APIs/models.
- Build minimal context retrieval with ownership and token/data limits.
- Add action schema validation, prompt-injection tests, idempotency, confirmation, failure recovery, prompt versioning, and evaluation.
- Ensure clear-chat deletes ephemeral local/server state and leaves separate confirmed records intact.

**Exit:** Ambiguous prompts cannot create durable records without consent; no cross-user context; provider outage does not break core app.

### Phase 5 — Reminder/Radar MVP

- Add server-authoritative one-off task reminders and user opt-in intention nudges.
- Implement timezone, quiet hours, dedupe, stale cancellation, caps, pause/snooze/not-today, privacy-safe push, in-app fallback.
- Add simulated-clock and duplicate worker tests; measure user comprehension and notification fatigue.

**Exit:** Due/task state is revalidated at dispatch; actions are idempotent; users can inspect/pause all policies.

### Phase 6 — Voice input MVP

- Provider selection and data-processing review.
- Tap-to-record/transcribe/review/edit/cancel path and temporary data cleanup.
- Benchmark against representative consented recordings; test native permission and lifecycle behavior.

**Exit:** No auto-send; no unintended retention; correction path works; accurate disclosure and typed fallback.

### Phase 7 — Room audio discovery / optional delivery

- Run discovery/legal gate only after core reliability.
- Prototype with licensed or original test tracks and no public user upload.
- Ship only after security/legal/accessibility/performance gates and real-device tests pass.
- Add upload/report/takedown only with staffed operational process and signed-off policy.

**Exit:** Approved business/legal case; measured offline/audio focus behavior; all lifecycle/abuse controls operational.

---

## 17. Verification and test strategy

### 17.1 Automated test layers

- **Unit:** expiry math, lifecycle transitions, timezone/DST resolution, retention range, dedupe-key generation, AI action validation, notification candidate policy, file limits.
- **Service/integration:** Prisma transactions, ownership/membership authorization, outbox creation, deletion queue, media reference lifecycle, task/intention CRUD, provider timeout/failure.
- **API/socket:** every actor/role combination; unauthenticated, blocked, pending, left, kicked, expired, frozen, and nonmember behavior; socket payload forgery and rate limits.
- **Migration:** production-like Postgres migration rehearsal, SQLite local compatibility, large-room backfill, lock duration, rollback/forward-fix.
- **Mobile:** offline cache, account switching, app restart, native permissions, low storage, data saver, disabled push/mic, large text, screen reader.
- **End-to-end:** two or more test accounts/devices for DM, rooms, read/delivery, retention change, room freeze/renew, reminders, attachments, export/delete.
- **Security:** dependency and secret scans, static checks, access-control regression suite, upload abuse tests, prompt-injection/tool tests. Schedule an independent security review before broad release.

### 17.2 Required high-risk scenarios

1. Nonmember guesses room/message/media IDs and receives no content.
2. Pending/removed member cannot send, read, control, or upload after membership changes.
3. User A cannot access User B's task, intention, notification, export, or upload via forged IDs.
4. Two workers claim the same reminder/expiry job without duplicate side effects.
5. Message arriving concurrently with retention change receives one valid server-derived expiry.
6. Expired message cannot leak through socket replay, search, cache restore, notification preview, or export.
7. Media forward/delete/retry cannot delete an asset still referenced by another live message.
8. Worker/provider failure leaves a retriable, observable state rather than false completion.
9. Prompt injection in task/room/transcript data cannot change system instructions, user scope, or tool permissions.
10. Ambiguous speech date/time does not silently schedule the wrong instant.
11. A push-open event does not mark a task done; repeated taps do not duplicate a state change.
12. Logout/account switch removes or isolates cached private data.

### 17.3 Release evidence

For each gate retain test run IDs/results, migration plan, dashboards/alerts, privacy-copy approval, provider terms review, rollback steps, and known limitations. No gate passes solely because TypeScript compiles.

---

## 18. Operations, observability, and incident readiness

- Use structured logs with request/job IDs, actor ID only where necessary, resource type/opaque ID, operation, outcome, latency, and safe error code. Avoid content and credentials.
- Track API latency/error rate, socket reconnects, duplicate/idempotency conflicts, worker lag, reminder send outcomes, media queue backlog, stale temporary audio, provider cost/latency, DB growth, cache footprint, and deletion completion.
- Alert on auth failures spikes, cross-tenant policy violations, queue age, sustained provider errors, unexpected cost, and deletion backlog.
- Establish incident playbooks: leaked media link, unauthorized access, compromised secret, AI harmful/unauthorized action, stuck retention/deletion jobs, provider outage, notification flood.
- Define who can access production content for support, how access is approved, logged, limited in duration, and reviewed.
- Run periodic restore/backup tests; document RPO/RTO and data-deletion effects on backups.
- Set log, notification, temporary upload, and event-retention windows with owners.
- Review dependency vulnerabilities and native build/release changes on a scheduled cadence.

---

## 19. Product and quality metrics

Use aggregate, privacy-minimized metrics. Do not collect raw messages/transcripts to improve engagement.

**Onboarding:** completion/time by step, skip rate, first useful action, user understanding of what was saved.  
**AI:** action acceptance/correction/undo rate, invalid output rate, latency/cost, user-reported helpfulness; do not infer mental or sensitive traits.  
**Radar:** duplicate/late/cancelled sends, explicit pause/dismiss/not-today rates, task action rates, notification settings changes.  
**Voice:** transcript correction rate, critical entity accuracy, retries, latency, abandonment; only from consented/appropriately governed data.  
**Messaging/media:** message persistence/delivery errors, duplicate rate, upload success, bytes by network, cache size, deletion backlog.  
**Room lifecycle:** expiry lag, reminder dedupe, renewal success, freeze/restore errors, room deletion completion.  
**Reliability/security:** SLOs, authorization test coverage, incidents, open vulnerabilities by severity, recovery time.

Metrics must be documented with purpose, retention, access, aggregation, and opt-out where applicable.

---

## 20. Rollout, rollback, and change management

- Use feature flags for retention UX, AI action execution, Radar, voice provider, media changes, and any audio prototype.
- Roll out backend-compatible schema before client usage. Keep old client behavior safe during app-store upgrade lag.
- Start with internal/test accounts, then a small opt-in cohort, then staged expansion with defined stop conditions.
- Monitor after each stage; automatically pause high-risk side effects if error or duplicate thresholds are crossed.
- Rollback must account for data already written: compatibility fields, worker versions, queued jobs, and client caches. “Revert code” alone may not revert data.
- For every schema change define forward-fix and recovery; restore backups only under incident procedure with privacy implications understood.
- Publish release notes and user-facing retention/AI/voice changes before behavior changes take effect.

---

## 21. Decisions requiring accountable approval

Do not block low-risk architecture preparation on all decisions, but do not ship affected functionality until the owner signs off.

### Data/product owner

1. Approve per-room 1–5 day retention, default five, prospective-only updates.
2. Confirm whether task nodes/threads, pinned messages, reactions, and room media expire with room chat.
3. Confirm what survives room end and whether room deletion is permanent or archived.
4. Decide DM delete-for-everyone window, tombstone semantics, and moderator/legal takedown behavior.
5. Confirm account deletion grace and backup retention statement.
6. Decide whether ordinary AI turns ever persist for user-visible history; default this plan says no.

### Infrastructure owner

7. Confirm production database and Supabase's actual role; if any migration is needed, approve an architecture decision record.
8. Select worker/queue deployment pattern compatible with Railway and existing process topology.
9. Verify PostgreSQL provider, connection-pool settings, backup retention, and migration operations.
10. Confirm Cloudinary delivery/upload features and limits on the current paid plan.

### AI/notification owner

11. Pick initial provider only after privacy, quality, region, cost, and latency evaluation.
12. Approve user-facing Radar defaults, quiet hours, priority policy, and cap semantics.
13. Decide what constitutes explicit enough instruction to perform an action without a second confirmation.
14. Approve provider data retention and transcript deletion flow.

### Legal/operations owner

15. Approve privacy policy, access to content, backup language, deletion timelines, and target-market requirements.
16. Approve audio licensing, copyright/takedown, report review staffing, and contact details before any user upload.
17. Approve data-export/deletion obligations and incident notification process.

---

## 22. Definition of done

The consolidated initiative is complete only when:

- source-of-truth architecture is documented and no accidental dual-write exists;
- each data type has purpose, owner, retention, deletion/export, and provider map;
- authz tests cover every role and cross-tenant boundary;
- room retention and end semantics are explicit and verified end-to-end, including local cache and sockets;
- media access/deletion is private, idempotent, observable, and reconciled;
- AI actions are constrained, server-authorized, user-confirmed where required, and adversarially tested;
- notification schedules are deterministic, timezone-aware, deduped, pausable, and honest about delivery;
- voice processing is deliberate, editable, disclosed, and temporary by default;
- performance and accessibility targets pass on supported real devices and weak networks;
- security/privacy copy has been reviewed against deployed behavior and provider terms;
- operations has dashboards, alerts, runbooks, backup/restore evidence, and incident owners;
- rollout flags, stop conditions, and rollback/forward-fix procedures are ready;
- audio is either explicitly deferred or passes its independent technical, legal, and operational launch gate.

**Completion does not mean “100% secure.”** It means known risks have owners, controls have evidence, residual risk is accepted by the right people, and the system can detect, respond to, and recover from failures.

---

## 23. Source document disposition

This master plan is the canonical implementation plan for the combined scope. The three source documents should be treated as historical requirements/reference material unless separately updated to point here. Do not implement contradictory statements from the older plans alongside this plan. If a source document is revised later, update this plan and record the decision/change date rather than allowing two conflicting specifications to remain authoritative.
