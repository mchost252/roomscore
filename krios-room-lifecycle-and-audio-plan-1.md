# KRIOS — Room Lifecycle & Room Audio Plan
### The companion to `krios-data-management-plan.md`: everything decided since that plan was written

This file covers what the data management plan does **not**:

1. **Room lifecycle**: per-room retention (editable), member visibility of changes, room end date, expiry reminders, renewal, freeze period, premium auto-rollover, optional task threads.
2. **Room audio**: shared synced soundtrack, permissions, background playback, offline cache, uploads and copyright controls, library.
3. **Patch list** of what to change in the data management plan so both files agree (§9).
4. **Decisions** still open (§11).

**Stack reminder:** Expo / React Native (dev build), Supabase Postgres, Cloudinary (attachments), Express on Railway, Socket.io, Zustand + MMKV, expo-sqlite. Messages live in Supabase (local while testing).

> Where a value is marked **[DEFAULT]** it is my recommended starting value so nothing is ambiguous. Change it if you decide differently, but decide it before building that part.

---

# PART A — ROOM LIFECYCLE

## A1. The rules (as you defined them)

| Rule | Value |
|---|---|
| Message retention | Set per room, **1 to 5 days**, applies to **all messages in that room** |
| Who can edit retention | Room admins, in Room settings |
| Room lifetime | **1 month maximum** per cycle |
| Task threads | **Optional add-on per task**, off by default, follow the room's retention |
| Renewal | Admin extends the room instead of recreating it, so members, tasks and streaks stay |
| Premium | Can **auto-rollover** the room with no action needed |
| DMs | No retention, unchanged |

---

## A2. Retention: editable, but visible to everyone

### Why members must see it
Retention decides when members' messages and media vanish. If only admins can see it, members cannot make an informed choice about what to post. WhatsApp-style trust comes from people knowing the rules.

### Where it is shown
- **Room header chip:** "⏳ 3 days" (tap opens Room info).
- **Room info:** row "Messages disappear after 3 days" plus the room end date.
- **Invite and join screens:** shown before someone joins.
- **Room chat first-open notice** (copy in A9).
- **Task thread header** (if the add-on is enabled): "Follows room rule: disappears after 3 days."

### How a change works
1. Only admins can change it. Allowed values 1–5.
2. A change applies to **new messages only.** Existing messages keep the `expires_at` they were given when sent. Nothing a member already wrote vanishes sooner or later than they were told.
3. The change posts a **system message** in the room chat: "Admin [name] changed message retention from 5 days to 2 days. New messages will disappear after 2 days."
4. Every member gets an **in-app notification** (inbox). **[DEFAULT]** Send a **push** only when retention is **shortened**, since that is the case that affects privacy and expectations.
5. Rate limit: **[DEFAULT]** max 3 changes per room per day, so an admin cannot flip the rule back and forth.
6. Log every change (§A8) so there is a record of who changed what and when.

### How `expires_at` is calculated
On message insert, the server (never the client) sets:
`expires_at = server_now + room.retention_days`
Task thread messages use the same calculation. DM messages keep `expires_at = NULL`.

---

## A3. Room lifetime, expiry reminders, renewal, freeze

### Room status
`active` → `frozen` (read-only, 48h) → `ended` → `deleted`

- **active:** normal.
- **frozen:** starts at `ends_at`. Read-only: no new messages, no task completions, room audio stops. Members see "This room has ended. An admin can still renew it for 48 hours." Admins can renew and restore it to `active`.
- **ended:** frozen window passed. The deletion job runs.
- **deleted:** room data removed (see A6).

**[DEFAULT]** Freeze period = 48 hours. This protects the group if the admin was offline on the last day. Even if you keep renewal "last day only," keep the freeze so one missed day does not destroy a group.

### Expiry reminders (to all members)
Generated as scheduled rows when the room is created or renewed, relative to `ends_at`:

| When | Who | Where |
|---|---|---|
| 7 days left | All members | In-app banner + inbox + push |
| 3 days left | All members | Banner + inbox + push |
| 1 day left | All members | Banner + inbox + push |
| Last day, morning | All members | Banner + push |
| Last day, ~3 hours before end | Admins | Push (escalated) |
| Room frozen | All members | Banner + push |

Rules:
- Use each member's **local time** for "morning" delivery.
- Respect each member's notification settings. If push is off, they still get the in-app banner and inbox item.
- **Dedupe:** one reminder per member per kind, never repeated.
- Any renewal or date change **deletes unsent reminders and regenerates them**.
- Members get a **"Remind admin to renew"** button (rate limited to once per day per member) that notifies admins.
- Banner copy example: "This room ends in 3 days. [Remind admin]" for members, "[Renew room]" for admins.

### Renewal
- Admin-only button **"Renew room"**.
- **Renewal window [DEFAULT]:** visible from **3 days before the end** until the end of the freeze period. You originally wanted "last day only." The risk is a group lost because the admin was offline that day. If you want your original behavior, set `RENEW_WINDOW_DAYS = 1` and keep the 48h freeze.
- Renewing sets `ends_at = now + 30 days`. This keeps the rule "1 month at most."
- Renewal keeps members, tasks, streaks, roles, retention setting and audio library. Nothing is recreated.
- Posts a system message: "Room renewed until [date] by [admin]."
- Regenerates the reminder schedule.
- Renewal count is stored (for analytics).

### Premium auto-rollover
- Setting in Room settings: **"Auto-renew (Premium)"**, only enabled when the **room owner** has an active premium subscription **[DEFAULT: owner's subscription counts]**.
- At `ends_at`, the lifecycle job checks entitlement **server-side** (verified subscription status, never a client flag). If active: renew exactly as above, post "Room auto-renewed until [date]", notify members.
- If not active (lapsed, payment failed, cancelled): do **not** renew. Run the normal reminders and freeze path, and notify the admin: "Auto-renew is off because Premium isn't active."
- **Early warning:** 3 days before the end, re-check entitlement. If it will fail, warn the owner then, not on the last day.
- **Owner leaves or is removed:** auto-renew turns off until a new owner enables it. Notify admins.
- **Premium bought during freeze:** allow renewal immediately.
- **Monetization note:** premium sells convenience, not survival. Free rooms must always be renewable manually, otherwise it feels like holding people's groups hostage.

---

## A4. Task threads (optional add-on)

- A task in a room can have a thread enabled by an admin or the task creator. **Off by default.**
- A thread message is a room message with `thread_task_id` set, so it **uses the room's retention** and appears in the same expiry job.
- Enabling a thread does not change the room's retention and does not create a separate rule.
- Thread header shows the retention rule (A2).
- When a task is deleted, its thread messages and attached media are deleted too.
- Because threads are optional, most rooms will have less message data, which also helps storage cost.

---

## A5. What survives when a room ends

**[DEFAULT, confirm this in §11]**

| Kept | Deleted |
|---|---|
| Each user's personal streaks, points, badges, achievements (on their profile) | Room chat messages and media |
| The user's own task history summary (counts, completion stats) | Task threads |
| | Room audio files and queue |
| | Room members list, invite code, room settings |
| | Leaderboard for that room |

Show a "What happens when this room ends" explainer in Room info so nobody is surprised.

---

## A6. Room deletion job (after the freeze)

In one background job:
1. Queue all room media for Cloudinary deletion (messages, thread media), using `media_delete_queue` from the data plan.
2. Delete all room audio assets (folder prefix delete: `krios/room-audio/{roomId}/`).
3. Delete messages, thread messages, hidden-for-me rows, task rows, members, invites.
4. Remove scheduled reminders for the room.
5. Write a minimal log (room id, end reason, deleted_at) for support and debugging, with no message content.

Cloudinary delete calls are rate limited, so process through the queue with retries.

---

## A7. Realtime events (Socket.io)

| Event | Direction | Payload |
|---|---|---|
| `room:retention_changed` | server → members | roomId, oldDays, newDays, changedBy, appliesFrom |
| `room:renewed` | server → members | roomId, newEndsAt, by (admin or "auto") |
| `room:status_changed` | server → members | roomId, status (`active`/`frozen`/`ended`) |
| `room:remind_admin` | client → server → admins | roomId |

If a member is offline, they receive these through the notification inbox and sync on next open.

---

## A8. Data model (Postgres)

```sql
alter table rooms
  add column retention_days smallint not null default 5 check (retention_days between 1 and 5),
  add column ends_at timestamptz not null,
  add column status text not null default 'active' check (status in ('active','frozen','ended','deleted')),
  add column frozen_until timestamptz,
  add column auto_rollover boolean not null default false,
  add column renewal_count int not null default 0,
  add column owner_id uuid not null;

create table room_retention_changes (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null,
  changed_by uuid not null,
  old_days smallint not null,
  new_days smallint not null,
  changed_at timestamptz not null default now()
);

create table room_reminders (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null,
  kind text not null,          -- t7d | t3d | t1d | last_day_am | last_day_admin | frozen
  send_at timestamptz not null,
  sent_at timestamptz
);
create index on room_reminders (send_at) where sent_at is null;

-- messages: add thread link
alter table messages add column thread_task_id uuid;
```

Enforce in Row Level Security and in the API: only admins change retention, renew, or toggle auto-rollover. Test with real accounts.

---

## A9. User-facing copy (drafts)

**Room chat first-open notice:**
> ⏳ **Messages in this room disappear after [N] days.** This room ends on [date]. Tasks, streaks and points on your profile are kept.

**Retention change system message:**
> Admin [name] changed message retention from [X] days to [Y] days. New messages will disappear after [Y] days.

**Renewal reminder (members):**
> This room ends in [N] days. Ask an admin to renew it so you don't lose your group. **[Remind admin]**

**Frozen room banner:**
> This room has ended. An admin can renew it for the next [hours] hours.

**Join screen line:**
> Messages disappear after [N] days. Room ends [date].

(Match the existing Privacy and safety wording in the data management plan §10. Never use "end-to-end".)

---

# PART B — ROOM AUDIO

## B1. What it is

A shared soundtrack for a room. Everyone in the room hears the same track at the same point in time, controlled by admins and by members the admin gives permission. It keeps playing after the user leaves the app and stops only when another audio source takes over or the user turns it off in Room info.

---

## B2. Behavior rules (as you defined them)

1. Room audio **streams from the server** and is synced to a shared timestamp.
2. Tracks are **cached on the phone** for smooth playback.
3. **Cached tracks play offline.** When the phone is back online, it syncs to the room's current position.
4. Audio **keeps playing when the user leaves the app.**
5. It stops when **another audio plays from the phone**, or when the user **turns it off in Room info**.
6. Admins control it and can give specific members permission.
7. Admins and permitted members can **upload audio**.

---

## B3. Permissions

| Role | Play / pause / seek / skip | Reorder queue, loop mode | Upload tracks | Delete tracks | Grant permissions |
|---|---|---|---|---|---|
| Admin | Yes | Yes | Yes | Any track | Yes |
| Controller (granted) | Yes | Yes | No | Own tracks | No |
| Uploader (granted) | No | No | Yes | Own tracks | No |
| Member | No (listen only) | No | No | No | No |

- **Two separate permissions: `can_control_audio` and `can_upload_audio`.** Uploading carries the copyright risk, so grant it more carefully than control. A member can have either, both, or neither.
- Optional room setting **"Everyone can control"** (off by default).
- **The server checks the permission on every action.** UI hiding is not security.
- Per-user, per-room setting `room_audio_enabled` (the "Turn off in Room info" switch). Turning it off stops playback on that device and keeps it off until the user turns it back on.

---

## B4. The sync model: the room is a radio station

Instead of syncing play and pause clicks, the server stores a **schedule** and every phone computes what should be playing right now.

```ts
type RoomAudioState = {
  roomId: string;
  version: number;                 // increments on every change
  queue: { trackId: string; durationMs: number }[];
  loop: 'none' | 'track' | 'queue';
  isPlaying: boolean;
  anchor: { serverTimeMs: number; positionMs: number }; // position at that server time
  updatedBy: string;
};
```

**Current position (when playing):**
`pos = anchor.positionMs + (serverNow - anchor.serverTimeMs)`
- With `loop = 'queue'`: `pos = pos mod totalQueueDuration`, then walk the queue's cumulative durations to find the current track and the offset inside it.
- With `loop = 'track'`: `pos mod trackDuration`.
- With `loop = 'none'`: if `pos` is past the total, playback has ended (show "Ended", the server can set `isPlaying=false` lazily).

**Pause:** server sets `isPlaying=false` and stores the frozen `positionMs`. **Resume:** new `anchor = { serverTimeMs: now, positionMs: frozenPosition }`.

**Why this works offline:** the phone keeps computing the position from the last state it saw, using its device clock plus the stored server clock offset. A cached track keeps playing on schedule. When the connection returns, the phone fetches the latest state (compare `version`), and if anything changed it jumps to the correct track and position.

### Clock offset
On join, on reconnect, and on app foreground:
1. Send 5 quick time pings: client sends `t0`, server replies with `serverTime`, client receives at `t1`.
2. `rtt = t1 - t0`, `offset = serverTime - (t0 + rtt/2)`.
3. Keep the sample with the lowest `rtt`. Store `offset` in memory and MMKV.

### Drift handling
- Re-check position every **30 seconds** while playing (cheap: local math, no network).
- If actual playback differs from computed position by **more than 500 ms [DEFAULT]**, seek. Smaller drift is ignored so the audio does not stutter.
- Always re-sync on foreground, reconnect, and after any `audio:state` message.

### Known limitation (tell users)
An offline phone does not receive an admin's pause or skip until it reconnects. Show a small label: **"Offline, playing from saved audio. Will sync when you're back online."**

---

## B5. Socket events

| Event | Direction | Payload |
|---|---|---|
| `audio:state` | server → members | full `RoomAudioState` (sent on join, reconnect, and every change) |
| `audio:play` | controller → server | roomId (optionally position) |
| `audio:pause` | controller → server | roomId |
| `audio:seek` | controller → server | roomId, positionMs |
| `audio:skip` | controller → server | roomId, direction (next/prev) |
| `audio:queue_update` | controller → server | roomId, ordered trackIds, loop mode |
| `audio:track_added` | server → members | track metadata (for the cache to prefetch) |
| `audio:track_removed` | server → members | trackId (delete from cache) |
| `time:ping` / `time:pong` | both | for clock offset |

The server **validates permission and version**, updates the state, then broadcasts the new `audio:state`. Clients ignore any state with an older `version` than they already have.

While audio is playing in the background, the foreground service keeps the app process alive, so the socket usually stays connected and control changes arrive. If the socket drops, the sync still recovers on reconnect.

---

## B6. Playback on the phone (background, audio focus)

**Library:** `react-native-track-player` (needs a dev build, not Expo Go). Check its current docs for your Expo SDK version before installing.

**Android**
- Runs as a **foreground service** with a media notification ("Krios · Room name · Now playing"). Android 14+ requires the foreground service type `mediaPlayback` in the manifest. Request the notification permission **in context**, when the user first enables room audio, not at launch.
- **Audio focus** is handled through the library's focus events:
  - **Permanent loss** (another music or video app starts): stop playback, show a "Room audio paused by another app. [Resume]" banner in the room. **Do not auto-resume**, so Krios never fights the user's other app.
  - **Transient loss** (call, notification, voice assistant): pause, then resume when focus returns.
  - **Duck** (short notification sounds): lower volume briefly.

**iOS**
- Enable the audio background mode (`UIBackgroundModes: audio`). Lock-screen controls come from the library.

**Entering and leaving rooms**
- Entering a room with audio starts it, **if the user's "Auto-play room audio" setting is on [DEFAULT: on]** and the room's audio is not turned off for that user.
- Leaving the room screen or the app does **not** stop it.
- **One room audio session at a time [DEFAULT]:** entering another room that has audio replaces the current one. If the new room has no audio, the current one keeps playing. Confirm in §11.

**Lock-screen / notification controls:** play/pause only for listeners. Controllers also get next/previous (the server still validates).

---

## B7. Cache and data usage

- Tracks are **downloaded fully** before they take part in the sync schedule. Do not play half-buffered tracks in a synced room.
- When a track is added to the queue, phones **prefetch the current and the next track**.
- **[DEFAULT]** Download room audio on **Wi-Fi only**. On mobile data, show "Download this track (3.1 MB)?" Data saver mode follows the same rule.
- Store room audio in its own cache folder, counted under **"Room audio"** in Manage storage (the category already exists in the data plan as Soundtracks). Respect the cache limit and evict least recently played, except the currently playing room's tracks.
- Delete a room's cached audio when the user leaves the room or when the room ends.
- Size reference: 128 kbps ≈ 1 MB per minute, so a 3-minute track ≈ 3 MB.
- Count audio bytes in the Network usage counters (category "Room audio").

---

## B8. Uploading audio (the part that needs care)

### Flow
1. Uploader (with `can_upload_audio`) picks a file with the document picker (audio types).
2. App validates type, source size, duration, and room track count **before** uploading.
3. **Trim step:** the uploader chooses the start and end of the segment to use, up to the length cap. (WhatsApp's Status music works the same way: users pick a short clip, and clip lengths are capped at 15 s for photos and 60 s for videos. Room audio is for ambience, so the cap here is much longer.)
4. Rights confirmation (checkbox, required): "I own this audio or have the right to share it with this room."
5. Ask the Express API for a **signed Cloudinary upload** (membership + permission + limits checked server-side).
6. Upload directly to Cloudinary as audio (stored as a video-type resource), path `krios/room-audio/{roomId}/{trackId}`, authenticated delivery.
7. Convert to a small delivery format (~128 kbps AAC/MP3). **Verify in Cloudinary's docs that bitrate control is available for audio on your plan.** If it is not, run a one-time conversion job with `ffmpeg` on Railway and store the converted file instead.
8. Insert the track row (title, duration, size, uploader), append to queue if the uploader is a controller or admin, broadcast `audio:track_added`.

### Limits **[DEFAULT, confirm in §11]**

| Limit | Value |
|---|---|
| Accepted source formats | mp3, m4a/aac, wav, ogg |
| Max source file size | 30 MB |
| Max length per track (after trim) | 10 minutes |
| Max tracks per room (free) | 5 |
| Max total room audio storage | 50 MB |
| Uploads per user per day | 10 |

Premium rooms can get higher track and storage limits if you want a paid perk. Decide later.

### Copyright and moderation (important)
Krios hosts whatever people upload, so this is a real responsibility. I am not a lawyer, so check what your target countries and the app stores require. The minimum controls:

1. **Rights confirmation** at upload (above), recorded with a timestamp.
2. **Report track** button on every track. Report goes to room admins and to a Krios review queue.
3. **Takedown email** published in the app and the privacy policy, and a process for acting on it quickly (remove the track and notify the uploader).
4. **Repeat-offender rule:** after repeated valid reports, remove the user's upload permission, then escalate to account action. Write this policy down.
5. **Room-end deletion** (A6) so infringing files never sit around.
6. Audio is **private to the room**, never in a public listing.
7. Later, if volume grows: audio fingerprinting services can flag known copyrighted recordings automatically (paid).

### Krios Library (so most rooms never need to upload)
- A curated library of **licensed, royalty-free, or original** tracks (Focus, Lofi, Ambient, Nature, Energy), hosted the same way, selectable by admins and controllers with no upload.
- Store a license record per library track: source, license type, whether attribution is required. Show attribution in the track info when required.
- Make sure the license allows **commercial use inside a mobile app and streaming/caching to users**. Many "free" libraries restrict this.

---

## B9. Data model (Postgres)

```sql
create table room_audio_tracks (
  id uuid primary key default gen_random_uuid(),
  room_id uuid,                       -- null for Krios Library tracks
  uploaded_by uuid,
  source text not null check (source in ('upload','library')),
  title text not null,
  artist text,
  cloud_public_id text not null,
  duration_ms int not null,
  bytes int not null,
  rights_confirmed_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz default now()
);

create table room_audio_state (
  room_id uuid primary key,
  version int not null default 0,
  queue jsonb not null default '[]',      -- [{trackId, durationMs}]
  loop text not null default 'queue',
  is_playing boolean not null default false,
  anchor_server_time_ms bigint,
  anchor_position_ms int,
  updated_by uuid,
  updated_at timestamptz default now()
);

alter table room_members
  add column can_control_audio boolean not null default false,
  add column can_upload_audio boolean not null default false;

create table user_room_audio_prefs (
  user_id uuid, room_id uuid,
  audio_enabled boolean not null default true,
  primary key (user_id, room_id)
);

create table library_tracks (
  id uuid primary key default gen_random_uuid(),
  title text, category text, cloud_public_id text, duration_ms int, bytes int,
  license_type text, license_source text, attribution_required boolean, attribution_text text
);

create table track_reports (
  id uuid primary key default gen_random_uuid(),
  track_id uuid, reported_by uuid, reason text, status text default 'open',
  created_at timestamptz default now()
);
```

---

## B10. Why not play songs from other music apps

Considered and dropped. Spotify, Apple Music and YouTube Music keep their audio protected and do not let other apps take or relay it. Spotify offers remote control of its own app, but the audio plays inside Spotify, every listener would need the app and an account, and exact multi-phone sync is not reliable. A **"room playlist link"** (admin pastes a Spotify or YouTube link, members tap "Open in Spotify") is an easy optional extra later: no sync, no hosting, no copyright exposure.

WhatsApp's Status music, for reference, uses Meta's licensed music library, the same one used on Instagram, with short clips and country-by-country availability. That works because Meta has licensing deals with the music industry, which Krios cannot replicate at this stage, so Krios uses its own library plus controlled uploads.

---

# PART C — PRIVACY COPY ADDITIONS

Add these to the Privacy and safety screen from the data management plan §10.3:

> **Rooms**
> Each room has a message retention rule set by its admins, from 1 to 5 days. Messages and files in the room are removed automatically when they expire. Admins can change the rule, and everyone in the room is told when it changes. Rooms last up to one month and can be renewed by an admin. When a room ends, its chats, files and audio are deleted. Your personal streaks, points and badges stay on your profile.

> **Room audio**
> Audio shared in a room is only available to people in that room and is deleted when the room ends. Uploaders confirm they have the right to share what they upload. You can report any track, and Krios removes tracks that infringe someone's rights.

---

# PART D — PATCH LIST FOR `krios-data-management-plan.md`

Apply these so both files agree:

- [ ] **§3 Data inventory:** add rows for room audio (Cloudinary + Postgres), room lifecycle data, retention-change log.
- [ ] **§4.1 Rooms retention:** change "5-day expiry" to "**per-room retention, 1–5 days, editable by admins, applies to new messages only**", with `expires_at = server_now + room.retention_days`. Add room lifetime (1 month, renewal, freeze) by linking to Part A of this file.
- [ ] **§4.3 Reinstall:** room messages return only within each room's retention window (up to 5 days), and rooms that have ended are gone.
- [ ] **§5 Storage and data screen:** make sure the "Soundtracks" category is labelled **Room audio** and add the Wi-Fi-only room audio download rule.
- [ ] **§6 Media pipeline:** note that audio uploads use the same signed upload path, with the audio limits from B8.
- [ ] **§7.2 Schema:** add `thread_task_id` to `messages`, and the room fields from A8.
- [ ] **§9 Jobs table:** add `room_reminder_sender`, `room_lifecycle_worker` (freeze, end, auto-rollover), `room_delete_worker`, and `room audio` cleanup.
- [ ] **§10.2 Room notice:** replace with the A9 copy (shows the room's actual retention and end date).
- [ ] **§12 Build order:** add Parts A and B phases below.
- [ ] **§13 Decisions:** decision 1 is answered (retention applies to all room messages, task threads are optional and follow it). Pinned-message exemption is still open (§11 here).

---

# PART E — BUILD ORDER

**Phase R1 — Room lifecycle foundation**
- [ ] Add room columns, retention-change log, reminder table, `thread_task_id`
- [ ] Server-side `expires_at` calculation from `retention_days`
- [ ] Retention edit (admin only, new messages only, rate limit) + system message + inbox notification
- [ ] Retention shown in header chip, Room info, join screen, thread header

**Phase R2 — Lifetime and renewal**
- [ ] `ends_at`, statuses (active / frozen / ended), freeze behavior (read-only)
- [ ] Reminder schedule generator and sender (all members, local time, dedupe)
- [ ] "Remind admin" button
- [ ] Renew action + system message + reminder regeneration
- [ ] Room deletion job (after freeze) including Cloudinary cleanup
- [ ] "What happens when this room ends" explainer

**Phase R3 — Premium auto-rollover**
- [ ] Server-verified premium entitlement check
- [ ] Auto-rollover setting + lifecycle worker step + early warning at 3 days
- [ ] Lapse handling and owner-leaves handling

**Phase R4 — Task threads add-on**
- [ ] Optional per-task thread toggle (off by default), follows room retention

**Phase A1 — Audio core**
- [ ] Tables, permissions columns, RLS and server checks
- [ ] `RoomAudioState` + socket events + version handling
- [ ] Clock offset sync + position computation + drift handling
- [ ] Test with two real phones on different networks

**Phase A2 — Playback**
- [ ] `react-native-track-player` setup, foreground service, iOS background mode
- [ ] Audio focus handling (permanent, transient, duck) + resume banner
- [ ] Room audio on/off switch in Room info + "Auto-play room audio" setting
- [ ] Single active room audio session

**Phase A3 — Cache and offline**
- [ ] Full download before sync, prefetch current and next, Wi-Fi-only rule
- [ ] Offline playback from last state + "Offline, will sync" label
- [ ] Resync on reconnect / foreground
- [ ] Manage storage category + cache eviction

**Phase A4 — Upload and library**
- [ ] Upload flow with trim, validation, rights confirmation, signed upload, conversion
- [ ] Limits and per-room storage cap
- [ ] Report track, review queue, takedown process, repeat-offender rule
- [ ] Krios Library with license records

**Phase A5 — Polish and privacy**
- [ ] Privacy copy (Part C), room notices (A9)
- [ ] Update the data management plan (Part D)

---

# PART F — DECISIONS TO LOCK

1. **Renewal window:** last 3 days (recommended) or last day only? Freeze period 48 hours OK?
2. **What survives a room ending:** confirm personal streaks, points and badges stay on the profile.
3. **Pinned messages:** exempt from room expiry, or expire like everything else?
4. **Audio lifetime:** room audio lives as long as the room (recommended), or follows the 1–5 day message rule?
5. **Free room audio limits:** 5 tracks, 50 MB, 10 uploads a day OK? Any premium perk for more?
6. **Upload permission default:** admins only, with uploader permission granted manually (recommended)?
7. **Multiple rooms:** entering a second room with audio replaces the first (recommended), or ask the user each time?
8. **Auto-renew payer:** only the room owner's Premium counts (recommended), or any admin's?
9. **Retention change push:** push only when shortened (recommended), always, or never?
10. **Copyright process:** who reviews reports, which email is the takedown contact, and what is the repeat-offender policy?
11. **Library sourcing:** license a commercial library, buy tracks, or create originals?
