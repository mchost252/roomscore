# Krios Master Implementation Checklist

**Canonical specification:** [KRIOS_MASTER_IMPLEMENTATION_PLAN_2026.md](./KRIOS_MASTER_IMPLEMENTATION_PLAN_2026.md)  
**Tracking started:** 12 October 2026  
**Current phase:** Phase 1 — Security and data foundations (Phase 0 evidence gaps remain tracked below)  
**Status key:** `[ ]` not started · `[~]` in progress · `[x]` verified complete · `[!]` owner decision or external evidence required

Use this checklist as the durable project-facing progress record. The session todo list tracks the same phase gates and dependencies. Do not mark an item complete without evidence; do not implement behavior that is explicitly gated on owner approval.

## Phase 0 — Product decisions and current-state audit `[~]`

- [x] Read and reconcile the three source plans; establish the master plan as the canonical specification.
- [x] Confirm the repository architecture represented in source: Express API, Prisma schemas, PostgreSQL production schema, SQLite local schema/configuration, Expo/React Native clients, Socket.IO, and Cloudinary integrations.
- [~] Confirm the deployed production database/provider and the actual production role of the Supabase client. Source files alone do not prove deployment configuration or live usage.
- [~] Trace and document authoritative write/read paths for messages, read/delivery receipts, room membership, media upload/deletion, AI actions/context, reminders/notifications, and account deletion.
- [ ] Build the data lifecycle registry: data class, purpose, owner, provider/location, retention, deletion/export, backup behavior, logs, and access role.
- [ ] Record existing security/privacy gaps and name an owner or mitigation for each before implementation.
- [ ] Approve migration, rollback, backup/restore, and operational ownership conventions.
- [!] Approve product/privacy/legal decisions in the master plan's decision register before shipping affected behavior.
- [ ] Pass the Phase 0 exit gate: no unresolved source-of-truth conflict; accountable owners identified; destructive schema work has an approved recovery plan.

### Initial audit notes

- The Prisma production schema declares PostgreSQL and reads `DATABASE_URL`; the local schema/configuration supports SQLite. The deployed database provider, connection settings, and backup policy still require deployment-owner confirmation.
- `mobile/src/services/supabase.ts` is only imported by itself in the mobile source tree; no active mobile feature imports it. Production environment configuration and whether another deployed service uses Supabase still require owner/deployment confirmation.
- Message write/read paths are the authenticated Express/Prisma routes; Socket.IO distributes events. Room delivery receipts are durable per-user rows, and DM delivery timestamps are durable, but these acknowledge message receipt/metadata, not completed attachment download or durable local storage.
- Room status currently compares receipts against members who are active at read time; there is no persisted message-time recipient snapshot. That is not yet a safe eligibility contract for deleting a room attachment after “all intended users” receive it.
- Mobile attachments upload directly to Cloudinary: images use `image/upload`, videos and other files use `raw/upload`. The picker currently enforces 10 MB; the backend JSON parser is also 10 MB, but it stores Cloudinary URLs rather than receiving attachment bytes. Backend cleanup currently deletes expired room message rows, not their Cloudinary assets. The existing backend Cloudinary delete helper and URL parser handle image resources only, so raw/video cleanup needs a verified provider-resource implementation.
- **100 MB and remote deletion gate:** do not raise the limit or purge remote media based on message delivery/read ticks. Phase 2 must validate actual stored resource size, upload/provider limits and retries; persist the intended recipient set; add a separate per-recipient attachment-download acknowledgement; and make deletion idempotent and reference-safe. A bounded expiry/retention fallback is required for recipients who never return, and needs owner approval.
- The AI route contains a timezone/local-context helper, but it is scoped inside the rate-limit function and the chat prompt currently derives time using server-local time/`en-US`; user timezone/locale correctness remains unverified. Context retrieval errors are also swallowed in the route. Trace task suggestion confirmation and durable task creation before changing behavior.
- Account deletion removes the Prisma user and cascades relational data, but source-level evidence does not establish provider-file deletion, backup expiry, or operational recovery policy.
- Room chat rows and room task nodes are deleted by a periodic retention worker; attachment provider objects are not deleted by that worker. Scheduled invocations currently suppress rejected promises after the service logs errors, which needs operational review.
- Socket.IO authenticates connections, and both `room:join` and the legacy `join_room` event now route through the same active-membership/owner check. The legacy event had allowed any authenticated client to subscribe to an arbitrary room's messages, including room typing; the bypass is closed and has focused tests for both event names, authorized members, and rejected non-members. Other socket event authorization remains part of the Phase 1 inventory.
- Notification rows are created durably before realtime emission, but notification creation catches errors and returns `null`; room-message HTTP success precedes fire-and-forget notification work. Push-provider acceptance is not device receipt, despite a “delivered” log line. Radar sweeps process batches without a durable worker claim, so multi-instance behavior and side-effect idempotency need review.
- The account context supplied to general AI chat includes task titles and profile data. The route's swallowed context-read error can silently produce a generic response, and its user-local time helper is not used by that chat path. Review data minimization, prompt/log handling, limits, timezone source, and structured action confirmation in Phases 1 and 4.
- Trophy cache isolation is fixed in `mobile/services/trophyService.ts`, `mobile/app/(home)/trophies.tsx`, `mobile/app/(home)/profile.tsx`, and `mobile/context/AuthContext.tsx`: cache and in-flight state are account-scoped, stale responses are guarded, and logout/account transitions clear the trophy cache. Focused type-check and lint passed.
- The tagged trophy service now validates the API/cache response shape before treating it as a `TrophyResponse`; unlocked/recompute endpoints also reject missing or malformed arrays rather than presenting empty success. Mobile type-check passes. The mobile package has no existing Jest/Vitest test setup, so no test dependency or unrelated runner configuration was added.
- Trophy refreshes now invalidate the user's current cache epoch. A forced fetch or recompute will not reuse an older in-flight request, and an older request cannot overwrite or remove the newer request's in-flight entry. Mobile type-check passes.
- The `trophyService.connectSocket` method has no mobile call sites. The shared `syncEngine` already subscribes to `trophy:unlocked`, and `CelebrationHost` consumes that event; do not add a second socket connection. The account-scoped HTTP/offline cache remains the trophy service's active responsibility.
- Room typing is wired end-to-end in mobile room chat: the composer emits typing state, the screen listens for room events and renders member names/avatars; the server requires a valid boolean state and an already-authorized room subscription. A non-member cannot send typing into an arbitrary room channel. The socket tests cover server-side allowed and denied cases.
- Room-presence lookups now require both a joined room socket and a current active membership/ownership check. Denied lookups receive an explicit callback result when using acknowledgements; successful callbacks retain the `{ roomId, users }` data alongside `success: true`.
- Room message acknowledgement events now require a joined room, current active membership/ownership, a supported `delivered`/`read` state, and message IDs that actually belong to the target room. Own messages and unknown IDs are excluded; batches are capped at 100 IDs.
- Direct-message socket delivery acknowledgements now verify the authenticated recipient, sender/message relationship, block state, and unread/undelivered status; the durable delivery timestamp is written before emitting the delivered event.
- Direct-message read events now require a valid non-self sender and unblocked pair, and emit a read receipt only after unread messages addressed to the authenticated user are persisted as read.
- Both HTTP and socket DM read-receipt paths now also require an existing conversation relationship; arbitrary sender IDs cannot mark another user's messages read or trigger a fabricated read acknowledgement.
- HTTP DM delivery acknowledgements now derive sender IDs from message rows addressed to the authenticated user, deduplicate input IDs, suppress acknowledgements involving blocked users, and persist before emitting only the eligible message IDs.
- Direct-message presence and typing now require an accepted, unblocked friendship; typing also permits the initiator of an active pending request. Bulk online-user payloads are filtered to accepted, unblocked friends rather than exposing every connected user ID. Presence transitions re-check current friendship and block state before emission and prune stale subscriptions; regressions cover both friendship removal and blocking.
- Room-created realtime events no longer broadcast formatted room objects or join codes: public rooms emit only a room ID as a refresh signal, and private-room signals go only to the owner's personal channel. Mobile refreshes through its authenticated room API.
- Room update/settings events now omit the join code unless the owner has explicitly enabled `showJoinCode`; the owner's authenticated HTTP response retains it.
- Public room discovery now omits join codes entirely; joining a discovered public room uses the existing authenticated room-ID join flow.
- The room join endpoint now rejects private-room ID joins unless the matching invite code is also supplied; public room ID joins remain supported. Room-not-found logs no longer include user-supplied invite codes.
- AI task-assist logging no longer writes task titles, and AI route failure logs no longer include raw provider/exception messages that may contain request or provider details.
- Login and registration now have separate IP-based rate limits (10 failed login attempts per 15 minutes; 5 registration attempts per hour by default), with environment overrides and regression tests. The limiter uses the package's in-memory store; production must confirm a single process or configure a shared store before relying on these limits across instances.
- Routine authentication, room, task, and push route logs no longer include user emails, room names, task titles, or timezone values. The broader service/worker/proxy/crash-diagnostic sweep remains open.
- The worktree contains many pre-existing edits and untracked files. Keep implementation changes limited to a coherent, verified phase task; do not overwrite unrelated work.

### Progress and test readiness

- **Verified milestones:** trophy-cache account isolation passed mobile type-check and focused lint in the previous work, and mobile type-check passes after response-validation and cache-concurrency changes; a manual device check takes about 5–10 minutes (account A, logout, account B offline, confirm no A data, then reconnect). Room join authorization, typing-event authorization, room-presence authorization, kicked-member socket revocation, guarded room message acknowledgements, persisted DM delivery/read acknowledgements, friendship-scoped DM presence/typing, privacy-minimized room creation events, and join-code-safe room update/discovery/join paths are implemented. HTTP and socket receipt authorization have regression coverage for blocked/unrelated IDs. Dedicated authentication rate-limit tests now cover login and registration. The full backend suite currently passes 54 tests across 7 suites, including stale-presence revocation tests for friendship removal and blocking.
- **Current work:** Phase 1 remains open. The remaining checklist items are the sensitive HTTP/socket authorization matrix and any resulting boundary fixes; high-risk write validation/limits/rate limits/idempotency review; a complete log/diagnostic privacy sweep; confirming whether the existing notification/Radar side effects need durable outbox/worker claims; and verified account export/deletion/provider cleanup/backup behavior plus final recovery tests and named residual-risk owners. Deployment configuration, provider deletion guarantees, backup/restore evidence, shared rate-limit store availability, and product/legal approvals cannot be verified from repository code and require owner evidence.
- **Next user test window:** none is needed for the unfinished audit. Before the later 100 MB/media-lifecycle release, the planned device matrix will include boundary files (under/at/over 100 MB), Wi-Fi loss/retry/app restart, DM and room delivery with an offline recipient, saved/local playback after server purge, late room joins/member removal, forwarded/shared media, and duplicate cleanup attempts. Do not test this as a claimed feature yet; it is not implemented.
- **ETA:** no reliable Phase 1 completion estimate until the remaining route/event and write-path inventories are completed; deployment, backup, provider, and policy evidence depends on owner input.

## Phase 1 — Security and data foundations `[~]`

- [x] Close the legacy Socket.IO `join_room` membership bypass and test both room-join event names for authorized and unauthorized users.
- [x] Immediately remove all of a kicked member's authenticated sockets from the room channel after deleting membership, so already-connected devices cannot keep receiving room events.
- [x] Require authenticated room-channel membership and a boolean state before broadcasting room typing events.
- [x] Restrict room online-presence lookups to an active room member/owner with an authorized room-channel subscription.
- [x] Restrict room message acknowledgements to a joined room, a current active member/owner, valid in-room messages, and supported delivered/read states.
- [x] Persist DM delivery acknowledgements only for validated messages addressed to the authenticated recipient before notifying the sender.
- [x] Emit DM read acknowledgements only after unread messages from the specified sender are persisted as read for the authenticated recipient.
- [x] Require an existing conversation relationship for both HTTP and socket DM read receipts before changing message state.
- [x] Derive HTTP DM delivery receipts from messages addressed to the authenticated user and suppress receipts for blocked senders.
- [x] Limit DM online-status lookup/subscriptions and typing broadcasts to unblocked friendship conversations; filter bulk online-user IDs to accepted, unblocked friends.
- [x] Replace globally broadcast full room-creation payloads with an ID-only refresh signal; private-room creation signals are owner-only.
- [x] Omit the room join code from room update socket payloads unless the owner has explicitly enabled member sharing.
- [x] Remove join codes from public discovery API results; public joins use room IDs through the authenticated join route.
- [x] Prevent private-room join-code bypass through a room-ID-only join request; redact submitted codes from not-found logs.
- [~] Map authorization checks on sensitive HTTP routes and Socket.IO events to the authenticated owner/member/role.
- [~] Close and test cross-user and cross-room access boundaries.
- [~] Audit validation, size limits, rate limits, idempotency, and retry behavior for high-risk writes.
- [~] Remove sensitive content, credentials, tokens, signed URLs, and full prompts from logs and diagnostics.
- [~] Add durable outbox/job claiming only where current side effects need it.
- [~] Define and test account data export/deletion, provider deletion, and backup behavior.
- [~] Pass Phase 1 security and recovery tests; record evidence and residual-risk owners.

## Phase 2 — Messaging and media integrity `[ ]`

- [ ] Document the existing Prisma/API source of truth; do not create a parallel message store without an approved architecture decision.
- [ ] Verify sent, delivered, read, retry, deduplication, socket replay, and offline reconciliation semantics.
- [ ] Validate media type, size, ownership, delivery authorization, quotas, and provider resource identifiers.
- [ ] Define safe shared-media deletion/reference behavior and retryable provider cleanup; message delivered/read receipts are not attachment-download receipts.
- [ ] Build and wire Settings → Storage and data in the app: storage usage/category breakdown, clear-cache action, data-saver and per-network auto-download controls, quality/cache-limit preferences, and enforce/persist each setting.
- [ ] Remove “Made with love” from the Settings footer during the Settings UI pass.
- [ ] Raise attachment limit to 100 MB only after validating picker, actual file size, provider plan/resource limits, mobile memory/network behavior, server metadata validation, and release/device test coverage.
- [ ] Persist the intended room recipient set and track per-recipient successful attachment download before deleting the remote object; define an owner-approved bounded fallback for recipients who never receive it.
- [ ] Bound local caches and queues; isolate account data and clear the correct state on logout/account switch.
- [x] Audit and fix the tagged trophy cache so offline snapshots cannot cross account boundaries (per-user cache keys and in-memory state; stale async responses are guarded; logout/account change clears trophy caches).
- [ ] Test duplicate sends, offline queue/reconnect, app restart, account switch, forwarded attachments, deletion, and cache eviction.

## Phase 3 — Room retention and lifecycle `[ ]`

- [ ] Approve and document what expires with room chat versus task threads, nodes, proof, pinned content, reactions, and completion history.
- [ ] Implement prospective immutable message expiry and enforce it consistently in reads, pagination, search, sockets, cache restore, notifications, and exports.
- [ ] Add member-visible retention rules and a privacy-safe audit of authorized changes.
- [ ] Define and implement room freeze/end/renew/delete state transitions and permissions.
- [ ] Add idempotent reminder/expiry/media-deletion jobs with bounded retries, observability, and dry-run/recovery.
- [ ] Verify expiry, concurrent settings changes, renewal, thread survival, and deletion with clock-controlled tests.

## Phase 4 — Onboarding and structured AI actions `[ ]`

- [ ] Keep onboarding short, skippable, and explicit about what is stored.
- [ ] Map new task/intention flows onto existing authenticated APIs and models.
- [ ] Constrain AI to untrusted proposals; validate ownership, allowed transitions, confirmation, and idempotency server-side.
- [ ] Keep ordinary AI turns ephemeral by default and distinguish them from user-confirmed durable records.
- [ ] Test ambiguous requests, prompt injection, provider outage, cancellation, correction, and clear/delete behavior.

## Phase 5 — Radar and notification delivery `[ ]`

- [ ] Separate user-scheduled reminders from optional AI nudges.
- [ ] Implement timezone/DST-aware scheduling, quiet hours, deduplication, stale cancellation, and frequency caps only after product approval.
- [ ] Provide pause, snooze, not-today, and inspectable reminder controls.
- [ ] Revalidate task/reminder state at dispatch and keep push payloads privacy-safe.
- [ ] Verify duplicate workers, simulated time, token changes, and in-app fallback.

## Phase 6 — Voice input `[ ]`

- [ ] Compare providers for quality, privacy terms, region, latency, cost, and data retention.
- [ ] Implement tap-to-record → transcribe → review/edit → confirm/cancel; never auto-send or silently save a transcript.
- [ ] Clean up temporary audio/transcripts on success, cancellation, and partial failure.
- [ ] Test native permissions, interruption/background behavior, accessibility, and typed fallback.
- [!] Obtain privacy/provider approval before enabling a production transcription flow.

## Phase 7 — Optional room audio `[ ]`

- [ ] Keep room audio out of core releases until the independent feasibility/legal/operations gate passes.
- [ ] Validate rights/licensing, moderation/takedown operations, background/audio-focus behavior, costs, and weak-network performance.
- [ ] Prototype only with licensed/original test tracks and no public user uploads.
- [!] Require separate owner/legal approval and real-device evidence before any production launch.

## Release evidence and closeout

- [ ] Attach test results, migration/recovery notes, dashboards/alerts, rollout flags, stop conditions, and rollback/forward-fix steps to each phase.
- [ ] Reconcile every phase checklist with the master plan and session todo dependencies.
- [ ] Record deferred items and accountable owners; do not claim “100% secure.”
