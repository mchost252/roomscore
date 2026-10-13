# KRIOS — Data Management Plan (v2)
### Messages in Supabase · Media in Cloudinary · Room chats expire after 5 days · Privacy awareness for users

**What changed from v1**
- Cloudinary now handles **media and attachments only**. It never stores messages.
- All messages live in **Supabase Postgres**. Right now they are stored locally for testing, so this plan includes a clean migration path (§7).
- **Room chats expire after 5 days max. DMs have no expiry.** (§4)
- Media is compressed on the phone, then Cloudinary creates the small delivery versions from URLs.
- New: a **Privacy and safety** section with user-facing copy, like WhatsApp's chat notice, written to match what Krios actually does (§10).

**Stack:** Expo / React Native, Expo Router, Supabase (Postgres, Auth), Cloudinary (attachments), Express on Railway, Socket.io, Zustand + MMKV, expo-sqlite.
**Target user:** low-budget Android, expensive mobile data, limited phone storage.

---

## 1. GOALS

1. A user on mobile data is never surprised by data usage.
2. Krios never fills a 32–64GB phone without the user seeing why and being able to fix it.
3. Chats stay fast on weak networks: text first, media second.
4. Cloudinary and Supabase bills stay predictable.
5. Users are in control (delete, clear cache, export, leave) and are told honestly how their data is handled.

---

## 2. WHAT LIVES WHERE

| Data | Where | Notes |
|---|---|---|
| Messages (text, reactions, replies, status) | **Supabase Postgres** | Local-only during testing, see §7 |
| Images, videos, voice notes, documents | **Cloudinary** | Only the file. The message row holds a reference |
| Accounts, profiles, settings | Supabase Postgres + Auth | Settings mirrored in MMKV |
| Rooms, tasks, streaks, points | Supabase Postgres | Not affected by chat expiry |
| Krios AI intentions, tasks, preferences | Supabase Postgres | Structured records, editable by the user |
| Krios AI chat transcript | **Not stored long-term** | Session only |
| Recent messages, offline cache | expo-sqlite on the phone | Rebuildable from the server |
| Downloaded media | Phone disk via `MediaCache` | Capped by cache limit |
| Settings, usage counters | MMKV | |

---

## 3. DATA INVENTORY (lifetimes)

| Data | Lifetime |
|---|---|
| DM messages and their media | Until deleted by the user (delete for me / everyone), account deletion, or optional disappearing messages later |
| Room chat messages and their media | **5 days maximum**, then removed automatically |
| Tasks, streaks, points, leaderboards | Kept (they are not chat) |
| Profile, avatar | Until replaced or account deletion |
| Push tokens | Until logout, device removal, or marked stale |
| Network usage counters | On device until the user resets |

---

## 4. RETENTION RULES

### 4.1 Rooms: 5-day expiry
- Every room message gets `expires_at = created_at + 5 days` when it is inserted. DM messages have `expires_at = NULL`.
- A scheduled job removes expired messages and queues their Cloudinary assets for deletion (§9).
- Task completions, streaks, points and leaderboard history are **not** chat, so they are not deleted by this rule. Confirm this is what you want (decision 1).
- The room chat shows a small notice: *"Messages in this room disappear after 5 days. Tasks, streaks and points are kept."*
- Expiring messages disappear from the screen at their `expires_at` even before the cleanup job runs, so users never see a message that should be gone.

### 4.2 DMs: no expiry
- DMs stay until someone deletes them. This means DM media grows forever, so §6's compression and Cloudinary caps matter more here than in rooms.
- Optional later: per-chat disappearing messages (24h, 7d, 90d).

### 4.3 Reinstall and new phone
- **DMs:** log in and the full history returns, newest first.
- **Rooms:** only the last 5 days return, because older messages no longer exist. Say this in the restore screen so it does not look like a bug.
- **AI chat:** does not return, but the intentions and tasks it created do.
- Settings restore from the server.

### 4.4 Delete for me / Delete for everyone
- **Delete for me:** hides that message for that user only. The message and media stay for others.
- **Delete for everyone:** the sender removes the message for all members, leaving a tombstone ("This message was deleted"), and its Cloudinary asset is deleted (subject to §6.5 reference counts). Decide the time window (decision 2).

---

## 5. THE "STORAGE AND DATA" SETTINGS SCREEN

Settings → Storage and data.

```
Storage and data
─────────────────────────────
📁 Manage storage          2.4 GB
📶 Network usage           3.4 GB sent · 8.8 GB received
⚡ Data saver              [toggle]
─────────────────────────────
🖼 Media upload quality     Standard
⬇ Auto-download quality    Auto
─────────────────────────────
Media auto-download
Voice messages are always downloaded.
  When using mobile data    Photos
  When connected on Wi-Fi   All media
─────────────────────────────
🧹 Cache limit              500 MB
🗑 Clear cache
─────────────────────────────
🔒 Privacy and safety
```

**Manage storage:** total and breakdown by Chats, Rooms, Voice, Avatars and covers, Soundtracks, Other cache. Tap a chat or room to see items by size, multi-select delete. Deleting local media never deletes the message, it shows "Tap to download again". Warn when free phone storage is low (`FileSystem.getFreeDiskStorageAsync()`).

**Network usage:** Krios's own approximate counters (sent/received, by category and by Wi-Fi vs mobile), labelled "Approximate, counted inside Krios". Reset button.

**Data saver (one master toggle):** forces Standard upload quality, no auto-download on mobile data except voice, no GIF or video autoplay, lower-resolution avatars and covers (`w_` URLs), soundtrack streaming paused on mobile data, background prefetch off.

**Media upload quality:** Standard (default) or HD, with an estimated size hint.

**Auto-download quality:** Auto, Low, High. Maps to Cloudinary URL presets (§6.3).

**Auto-download matrix:** per network, choose Photos / Audio / Video / Documents.

| Network | Default |
|---|---|
| Mobile data | Photos |
| Wi-Fi | Photos, Audio, Documents (video on tap) |
| Voice messages | Always downloaded |

**Roaming:** skip the "When roaming" row. React Native cannot reliably detect roaming (NetInfo reports `cellular`).

**Cache limit:** 250 MB, 500 MB (default), 1 GB, No limit. When full, evict least-recently-used media. Never evict a user's own file that has not finished uploading.

### Settings schema (MMKV, synced to the server)

```ts
type StorageDataSettings = {
  dataSaver: boolean;
  uploadQuality: 'standard' | 'hd';
  autoDownloadQuality: 'auto' | 'low' | 'high';
  autoDownload: { mobile: MediaType[]; wifi: MediaType[] };
  cacheLimitMB: 250 | 500 | 1000 | 0;
  usage: { sentBytes: number; receivedBytes: number; byCategory: Record<string, number>; resetAt: string };
};
```

Download decision order: Data saver → network type → per-type setting → file size guard.

---

## 6. MEDIA PIPELINE (Cloudinary)

### 6.1 Compress on the phone first
The upload is the user's data, so shrink before sending. Cloudinary only shrinks what is downloaded.

| Media | Standard | HD |
|---|---|---|
| Image | Long edge 1280px, JPEG ~0.7 (aim under 250 KB) | Long edge 2048px, JPEG ~0.85 |
| Voice | AAC mono, 16 kHz, ~32 kbps (~240 KB/min) | same |
| Video | Max 720p, bitrate and length capped | 1080p, higher caps |
| Documents | Not compressed, hard cap (e.g. 20 MB) | same |

Tools: `expo-image-manipulator`, `expo-av` recording presets, `react-native-compressor` for video (native module, needs a dev build). If the result is still over the cap, step quality down and retry. Re-encoding images also strips EXIF data such as GPS.

You do **not** need to upload a separate thumbnail. Cloudinary derives it from the same file by URL.

### 6.2 Upload flow (signed, direct to Cloudinary)
1. Show the message instantly with a local preview, status **Sending**.
2. Compress on the phone (§6.1).
3. Ask the Express API for a **signed upload signature** (it checks the user belongs to the conversation and enforces size and rate limits). The API key secret never goes in the app.
4. The phone uploads directly to Cloudinary, so Railway never handles file bytes.
5. Store the result in `media` and insert the message row with `media_id`.
6. Emit the socket event with ids only, never file data.
7. If the upload fails, keep the compressed file on disk and retry from that file with backoff when the network returns.

**Upload preset (server side safety net):** incoming transformation such as `c_limit,w_2048` plus a max file size, so a modified client cannot store huge originals. This protects your storage, not the user's data.

### 6.3 Delivery (small versions by URL)

```
.../image/authenticated/f_auto,q_auto,w_320/<signature>/krios/chat/<conversationId>/<mediaId>
```

| Use | URL transformation |
|---|---|
| Chat list / bubble thumbnail | `f_auto,q_auto,w_320` |
| Full view, Standard | `f_auto,q_auto,w_1080` |
| Full view, HD | `f_auto,q_auto,w_2048` |
| Data saver / Low | `f_auto,q_auto:low,w_480` |
| Blur placeholder | tiny `w_20` version |
| Avatars | `f_auto,q_auto,w_128,c_fill,g_face` |

Chats load thumbnails first. Full media downloads only if the matrix allows, otherwise show thumbnail plus size and a tap-to-download. Anything over ~10 MB never auto-downloads on mobile data.

### 6.4 Privacy of media links
- Upload chat media as **authenticated** assets with random, unguessable ids under `krios/chat/{conversationId}/…`.
- Your API gives signed URLs **only to members** of that conversation.
- Cloudinary signed URLs are not time-limited by default, so a leaked link keeps working until the asset is deleted. If you want expiring links, check whether your Cloudinary plan includes token-based authentication. Until then, do not describe media links as "expiring".
- Avatars and room covers can be public.

### 6.5 Forwarding without re-uploading (and why it needs reference counts)
Forwarding should reuse the stored file so the sender uploads nothing. But that creates a trap: a photo forwarded from a room into a DM would vanish at the 5-day room expiry if the room message "owned" the file.

Fix: a `media` table with `ref_count`.
- Forwarding creates a new message pointing at the same `media_id` and increments `ref_count`.
- Deleting or expiring a message decrements `ref_count`.
- The Cloudinary asset is destroyed only when `ref_count` reaches 0.

Side effect to accept (decision 3): forwarded room media can outlive the room's 5-day window, because the forwarder now has their own copy.

---

## 7. MESSAGES: FROM LOCAL TESTING TO SUPABASE

### 7.1 Do this before migrating
Put all message reads and writes behind one interface so swapping local for Supabase touches one file.

```ts
interface MessageRepository {
  list(conversationId: string, cursor?: string, limit?: number): Promise<Message[]>;
  send(draft: MessageDraft): Promise<Message>;
  hideForMe(messageId: string): Promise<void>;
  deleteForEveryone(messageId: string): Promise<void>;
  markSeen(conversationId: string, upToMessageId: string): Promise<void>;
}
// LocalMessageRepository (now)  →  SupabaseMessageRepository (later)
```

Make the **local schema identical to the Supabase schema** now (same field names, same ids as UUIDs, same status values) so no screen code changes at migration.

### 7.2 Supabase schema (starting point)

```sql
messages (
  id uuid primary key,
  conversation_id uuid not null,
  conversation_type text check (conversation_type in ('dm','room')),
  sender_id uuid not null,
  kind text,               -- text | image | voice | video | file | system
  body text,
  reply_to uuid,
  media_id uuid,
  status text,             -- sending | sent | delivered | seen
  created_at timestamptz default now(),
  expires_at timestamptz,  -- null for DMs, created_at + 5 days for rooms
  deleted_for_all_at timestamptz
);
create index on messages (conversation_id, created_at desc);
create index on messages (expires_at) where expires_at is not null;

message_hidden (user_id uuid, message_id uuid, primary key (user_id, message_id));

media (
  id uuid primary key,
  owner_id uuid,
  conversation_id uuid,
  cloud_public_id text not null,
  resource_type text,      -- image | video | raw
  bytes int, width int, height int, duration_s numeric,
  ref_count int default 1,
  created_at timestamptz default now()
);

media_delete_queue (cloud_public_id text, resource_type text, attempts int default 0, created_at timestamptz default now());
```

**Row Level Security:** a user can read messages only for conversations they belong to; only the sender can delete for everyone; `message_hidden` is per user. Test this with two real accounts, never trust UI hiding.

### 7.3 Migration steps
1. Freeze the message shape (§7.1).
2. Create tables, RLS, indexes in a dev Supabase project.
3. Implement `SupabaseMessageRepository` and switch it on behind a flag.
4. Wire Socket.io: the server writes to Postgres, then broadcasts the message id, and clients fetch or receive the row.
5. Keep the local cache as an offline cache (§8), not as the source of truth.
6. Test: send, receive, offline send, reinstall restore, delete for me/everyone, room expiry, forward.
7. Local test data is throwaway, do not try to import it.

---

## 8. LOCAL DATA ON THE PHONE

| Store | Use |
|---|---|
| MMKV | Settings, flags, usage counters |
| expo-sqlite | Recent messages per conversation, tasks and rooms snapshot, sync cursors |
| expo-file-system | Downloaded media managed by `MediaCache` |
| expo-image cache | Avatars, covers, thumbnails |

- Keep the latest ~200 messages per conversation offline, page older ones in (30 per page, cursor-based). Open a chat from cache instantly, then sync the gap.
- Room cache must obey the 5-day rule: purge expired room messages locally too.
- Logout wipes SQLite, account MMKV values, and the media cache.

---

## 9. SERVER LIFECYCLE AND JOBS

**Realtime rules (Socket.io):** ids and small payloads only, throttled typing events, batched delivered/seen updates, one socket per session, offline outbox that flushes in order, paginate everything, select only needed columns, compress API responses.

**Network usage counting:** one `trackBytes(category, direction, bytes)` helper used by the upload/download wrapper and socket handlers, batched into MMKV.

**Jobs (Railway cron or Supabase scheduled functions):**

| Job | Frequency | What it does |
|---|---|---|
| Room expiry | Every few minutes to hourly | Find messages with `expires_at < now()`, decrement `media.ref_count`, queue Cloudinary deletes, delete message rows |
| Media delete worker | Continuous / every few minutes | Process `media_delete_queue`: call Cloudinary destroy with `invalidate: true` so cached CDN copies stop serving, retry failures with backoff |
| Orphan sweep | Nightly | Cloudinary assets with no `media` row, `media` rows with no message |
| Stale tokens and invites | Daily | Remove stale push tokens and expired invites |
| Cost report | Monthly | Largest conversations, growth, bandwidth |

Cloudinary admin and delete APIs have rate limits, so batch deletes and use the queue. Check the current limits for your plan.

**Account deletion:** delete or anonymise profile, messages, media (including Cloudinary assets), push tokens, AI structured data and settings. Run as a background job with confirmation and an optional grace period.

**Abuse protection:** per-file caps by type, daily upload cap per user, rate limits on signature requests, server-side file type validation, optional per-room media caps.

**Backups:** Supabase backups may keep deleted rows for a while depending on your plan. State this honestly in the privacy policy (§10.4) rather than promising instant, total erasure.

---

## 10. PRIVACY AND SAFETY AWARENESS

WhatsApp tells users "messages are end-to-end encrypted" and users feel safe. **Do not copy that sentence.** Krios stores messages on a server so history survives reinstall and rooms work, which means it is **not end-to-end encrypted**, and claiming that would be false. Trust here comes from being clear and accurate. Below is wording that is true for the design in this plan.

### 10.1 Chat notice (top of every DM, shown once, tap for details)
> 🔒 **Your chats are protected.** Messages are encrypted while they travel and stored securely. Only members of this chat can read them in Krios. You can delete messages for everyone at any time. **Learn more**

### 10.2 Room notice (top of every room chat)
> ⏳ **Room messages disappear after 5 days.** Your tasks, streaks and points are kept. Media shared in the room is removed with its messages.

### 10.3 Privacy and safety screen (Settings → Privacy and safety)

**How your chats are protected**
- Messages and files are encrypted in transit and stored securely.
- Chats can only be opened by their members through access rules on our servers.
- Shared photos, videos and files use private links given only to the people in that chat.

**What you control**
- **Delete for me** removes a message from your view only.
- **Delete for everyone** removes it for all members and deletes the attached file.
- **Room chats** are removed automatically after 5 days.
- **Clear cache** removes downloaded media from your phone.
- **Download my data** and **Delete my account** are available in Settings.

**About Krios AI**
- Your AI conversation is not saved as a transcript. Only things you confirm, like an intention or a task, are saved, and you can edit or delete them anytime.
- Voice dictation is used to turn your speech into text. Audio is not kept unless you send it as a voice message.

**What to know (the honest part)**
- Krios is **not end-to-end encrypted**. Stored messages are protected by encryption and strict access rules, but they are not hidden from Krios's systems the way end-to-end encrypted apps are. [CONFIRM: who at Krios can technically access message content, under what circumstances, and how that is logged. Write the real answer here.]
- Other people in a chat can still screenshot or save what you send before you delete it.
- Deleted data may remain in secure backups for a short period before it is permanently removed. [CONFIRM: your actual backup retention.]
- [CONFIRM: your policy on selling or sharing data, advertising, and responding to legal requests. State it plainly.]

### 10.4 What must be true before you ship this copy
- Messages are actually encrypted in transit (HTTPS/WSS everywhere) and at rest (Supabase and Cloudinary default encryption, verify for your plans).
- RLS tested with real accounts, media links issued only to members.
- Delete for everyone really deletes the Cloudinary asset (reference counts and queue working).
- Room expiry really runs and the UI hides expired messages immediately.
- The privacy policy page matches this section word for word. Write the policy from this plan, not the other way round.

### 10.5 Small trust signals worth adding
- A "Your data" row in Settings showing storage used and an export button.
- A short first-launch line at registration, linking to the privacy page.
- Never use the words "end-to-end", "military-grade", or "100% private" anywhere in the app or store listing.

---

## 11. MONITORING AND COST

- Track: Cloudinary storage, bandwidth and transformation credits, Supabase DB size, top 10 largest conversations, average media per message, delete-queue backlog.
- Alert when you pass a set percentage of your plan limits. Check current Cloudinary and Supabase pricing and free-tier limits yourself, since they change.
- Biggest cost levers, in order: phone-side compression (§6.1), thumbnails-first loading, `f_auto,q_auto` on every URL, the room 5-day expiry, orphan cleanup. DM media is your long-term growth risk since it never expires.

---

## 12. BUILD ORDER

**Phase A — Foundations**
- [ ] `StorageDataSettings` store (Zustand + MMKV), synced to the server
- [ ] `MessageRepository` interface + `LocalMessageRepository`, schema matching §7.2
- [ ] `MediaCache` (download, size tracking, LRU eviction, clear, per-category sizes)
- [ ] `trackBytes` helper and usage counters
- [ ] Network type via `@react-native-community/netinfo`

**Phase B — Media**
- [ ] Phone-side compression for images and voice (video if in v1)
- [ ] Express endpoint for signed Cloudinary uploads with membership check and limits
- [ ] Direct upload from the phone with retry queue
- [ ] Delivery URL builder (thumb, standard, HD, low, blur)
- [ ] Auto-download decision function and tap-to-download placeholders
- [ ] Upload preset with incoming transformation and size cap

**Phase C — Messages to Supabase**
- [ ] Tables, indexes and RLS in a dev project
- [ ] `SupabaseMessageRepository` behind a flag
- [ ] Socket.io wired to Postgres writes
- [ ] `expires_at` on room messages, hidden-for-me table, tombstones
- [ ] Reinstall restore tested on a real device

**Phase D — Retention and deletion**
- [ ] `media` reference counts and forwarding
- [ ] Room expiry job + immediate UI hiding
- [ ] Media delete queue worker with `invalidate`
- [ ] Orphan sweep, stale token cleanup
- [ ] Delete for everyone end to end (message, Cloudinary asset, local caches)

**Phase E — Screens**
- [ ] Storage and data screen (§5), Manage storage, Network usage, low storage warning
- [ ] Chat notices (§10.1, §10.2)
- [ ] Privacy and safety screen (§10.3)

**Phase F — Privacy and account**
- [ ] Account deletion job (including Cloudinary assets)
- [ ] Data export
- [ ] Privacy policy written from §10, all [CONFIRM] items answered

---

## 13. DECISIONS TO LOCK BEFORE BUILDING

1. **Room expiry scope:** does the 5 days apply to room chat only, or also to task-thread messages and task comments inside rooms? Are pinned messages exempt?
2. **Delete for everyone window:** unlimited, or limited (e.g. 1 hour, 2 days)?
3. **Forwarded room media:** OK that it outlives the 5-day window once forwarded?
4. **Video in v1:** it is the biggest cost and complexity jump. Photos, voice and documents first?
5. **Private link strength:** unguessable signed URLs now, or upgrade for expiring links if your plan supports token-based authentication?
6. **Staff access and backups policy:** you need real answers for the [CONFIRM] lines in §10.3 before launch.
7. **Optional disappearing messages for DMs:** include in v1 or later?

Lock these in writing before Phase B so the schema and storage rules do not change mid-build.
