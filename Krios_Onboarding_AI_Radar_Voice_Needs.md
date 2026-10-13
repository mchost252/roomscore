# Krios — Onboarding, AI Context, Intentions, Radar, Notifications & Voice

**Document type:** Product + technical implementation requirements  
**Status:** Implementation blueprint  
**Version:** 1.0  
**Last updated:** 2026-10-09  
**Product name:** Krios  
**AI assistant name:** Krios AI (use the existing in-app name if the codebase already has one)

> **Purpose:** This document defines how Krios should onboard a user, learn their preferences without retaining chat transcripts, understand and act on tasks and long-lived intentions, deliver useful notifications, and accept speech as an alternative to typing. It is designed to guide product, UX, backend, database, AI, and mobile implementation end to end.

---

## 0. Read this before building

Krios should feel like a helpful system that remembers what matters—not a chatbot that stores every conversation, not a reminder app that nags, and not an autonomous agent that makes decisions without the user's knowledge.

The recommended product promise is:

**Krios helps you follow through on what matters, individually and together.**

The app should make that promise real through four connected capabilities:

1. **Personalisation:** learn just enough during onboarding to make the first session relevant.
2. **Structured context:** retain useful preferences, tasks, intentions, and explicit memories—not full chat transcripts.
3. **Radar:** use a reliable event-driven system to decide when an intention or task deserves attention.
4. **Low-friction input:** let users type or speak naturally, then turn what they said into a clear, reviewable next step.

### Non-negotiable implementation decisions

- **Do not persist ordinary AI chat transcripts in the application database.** Current-session turns may exist temporarily in memory for conversational continuity. Clearing the conversation must delete that temporary context.
- **Do persist domain data independently of chat:** confirmed tasks, intentions, reminder rules, user preferences, and explicitly saved notes must continue to work after chat is cleared.
- **Clearing chat must not silently delete confirmed tasks or intentions.** Those are separate records. The UI must explain that clearing a conversation does not delete saved items; deleting a task or intention is a separate action.
- **Do not fine-tune a model on users' private conversations for the MVP.** Start with a strong system prompt, structured outputs, tools, carefully selected context, test examples, and feedback-driven personalisation stored per user.
- **The model must not be the notification scheduler.** Deterministic backend rules decide whether a notification is eligible, when it can be sent, and which safety limits apply. AI may help rank eligible candidates or write natural wording from verified data.
- **Never assume that a statement is permission to create a reminder.** Resolve ambiguity and ask when necessary. A clear instruction such as “Remind me tomorrow at 5 PM to call Sam” can be executed after validating the date/time and the user's timezone.
- **Never auto-send a dictated message or save a voice recording without a clear user action.** Transcribed text must be reviewable before it is sent to Krios or used to create/update records.
- **No hidden, always-listening microphone.** Speech capture begins only after a deliberate tap/press and visible recording feedback.
- **No guilt, shame, threats, manipulative streaks, or repeated nagging.** A missed task is information for planning—not proof that the user failed.
- **Do not promise perfect transcription.** Provide editing, retry, and correction paths, and test with real target users, languages, accents, noise, and devices.

### Assumptions

This blueprint is provider- and database-agnostic. The existing Krios app appears to be a mobile application and may use React Native/Expo, so Expo-specific integration notes are included where useful. Reuse the project's current backend, authentication, database, task APIs, room APIs, and design system rather than introducing a parallel stack. If a feature already exists, adapt the existing implementation instead of duplicating it.

---

# 1. Product behaviour and concepts

## 1.1 Task vs intention vs memory vs chat

The AI must distinguish these concepts before it acts.

| Concept | Meaning | Example | Persist? |
|---|---|---|---|
| Chat turn | A message exchanged with Krios AI | “I had a long day.” | No durable transcript by default; temporary only while the current chat is active |
| Preference | How the user wants Krios to behave | “Use a casual tone and keep reminders gentle.” | Yes, as a compact structured setting |
| Memory/fact | Context the user explicitly asks Krios to retain or confirms as useful | “I usually study after work.” | Yes, only with an appropriate basis, scope, and retention rule |
| Intention | A longer-lived outcome or way of living the user wants to move toward | “I want to read more consistently.” | Yes, after the user confirms it as an intention |
| Task | A concrete action that can be done or completed | “Read chapter 2 tonight.” | Yes, after confirmation or a sufficiently clear instruction |
| Reminder rule | The user's permission and preference for surfacing a task/intention | “Remind me at 7 PM on weekdays.” | Yes |
| Saved note/voice note | Content intentionally saved outside a chat session | A note attached to a task | Yes only when the user taps Save or otherwise clearly requests it |
| Temporary inference | A hypothesis the AI uses to respond right now | “The user may be overwhelmed today.” | Do not store as a lasting fact without confirmation; expire quickly if held at all |

An intention does not have to become a task. Krios should help translate an intention into an action when useful, but should not force every aspiration into a rigid checklist.

### Examples the AI must handle correctly

- “I want to exercise more.” → likely an intention; ask whether to save it if intent is not clear.
- “Remind me to exercise tomorrow at 6.” → task/reminder with a clear time; create after validating time and timezone.
- “I should exercise, but I hate being nagged.” → do not automatically create a reminder; acknowledge and offer a choice.
- “I've been exercising every Monday and Wednesday.” → possible memory/pattern; don't silently rewrite the user's schedule. Ask whether they'd like Krios to use this as a routine.
- “Clear this chat.” → clear temporary conversation context only; do not delete tasks or intentions.
- “Forget that I wanted to exercise.” → mark the intention as abandoned/deleted according to the product's deletion policy and cancel its future reminders after confirmation if needed.

## 1.2 Product principles

1. **Useful before comprehensive:** collect and retain only what improves the next interaction.
2. **User-authored intent first:** Radar should surface what the user said matters, not constantly invent new goals.
3. **Permission before intervention:** creating a task, saving a memory, enabling repeated Radar, or preserving audio must follow a clear user action or an unambiguous instruction.
4. **Low friction, high clarity:** natural language and voice should make capture easier, but all durable actions remain understandable and reversible.
5. **Reliable rules, flexible language:** application code owns time, permissions, status, scheduling, and data integrity. AI owns interpretation and helpful wording within constrained boundaries.
6. **Personal but not creepy:** Krios may use relevant saved context, but should not imply surveillance or claim to know the user's state when it does not.
7. **Progress without guilt:** respond to missed plans by offering a smaller step, a reschedule, a pause, or a graceful dismissal.
8. **Privacy by minimisation:** no transcript archive, no silent recording, no provider keys in the app, and no raw private content in telemetry logs.

---

# 2. Onboarding: complete end-to-end flow

## 2.1 Onboarding goals

By the time the user enters the main app, Krios should know enough to:

- address them using their chosen name;
- use a preferred communication style;
- understand their broad reason for using Krios;
- know whether they welcome proactive support;
- optionally have one useful starting point (a task, intention, or collaboration need);
- explain what Krios will remember and how reminders work;
- show a first home state that reflects what they selected.

Onboarding is not intended to build a complete psychological profile or collect every goal. Users should complete the core flow in approximately 1–2 minutes, with options to skip nonessential steps and fill them in later.

## 2.2 Screen 1 — Welcome

**Headline:** “Make what matters happen.”

**Supporting text:** “Krios helps you keep track of what matters, follow through on your intentions, and make progress with others.”

**Primary action:** `Get started`  
**Secondary action:** `Skip personalisation` (or an equivalent quiet option)

Requirements:

- Use existing Krios visual identity: dark base, restrained purple and cyan, clear typography, no unnecessary feature carousel.
- Keep the Krios emblem present but do not let it dominate the content.
- Do not request notifications or microphone permissions on this screen.
- Make the skip option discoverable without making it look like the wrong choice.

## 2.3 Screen 2 — Basic identity

**Question:** “What should Krios call you?”

Fields:

- preferred name (pre-fill only if the app already has an account display name; never assume it is what the user wants to be called);
- optional assistant tone: `Casual`, `Calm`, `Direct`, `Encouraging`.

Default:

- If the user skips tone selection, use concise, warm, natural language.
- Do not infer personality, gender, age, or sensitive traits from a name.
- The room display name and the name Krios uses in private conversation should be separate fields.

## 2.4 Screen 3 — What brings you to Krios?

**Question:** “What would you like a little more help with?”

Allow multiple choices:

- `Personal growth` — build habits and work towards personal goals.
- `Getting things done` — organise tasks and responsibilities.
- `Working with others` — coordinate projects, rooms, and shared tasks.
- `Staying consistent` — stop losing track of things that matter.
- `A bit of everything` — explore Krios.

Requirements:

- Store selected categories as a compact preference array, not as chat history.
- Do not lock users into a category or hide the rest of the product.
- These selections influence first-run suggestions; they do not prove that the user has a particular problem.

## 2.5 Screen 4 — Preferred support

**Question:** “When life gets busy, how would you like Krios to help?”

Allow up to two selections:

- `Gently remind me about what matters.`
- `Help me figure out the next step.`
- `Help me organise my day.`
- `Check in on my progress.`
- `I'll ask when I need help.`

Persist as behavioural preferences:

- proactive support level;
- preferred tone;
- whether AI-led check-ins are welcome;
- whether reminders should be conservative by default.

Do not ask the user to set up a complex schedule here. Reminder cadence belongs in context after the user has created a task/intention and understands what will be sent.

## 2.6 Screen 5 — First useful thing

**Headline:** “What's one thing you'd like to make progress on?”

The input must support both typing and speech-to-text. Placeholder examples may rotate, such as:

- “I want to get more consistent with reading.”
- “I need help organising everything I have to do.”
- “I want to get my project with friends moving.”
- “I'm not sure yet; I'd like to explore.”

Actions:

- `Continue` after text/transcript is entered;
- microphone button for dictation;
- `I'll do this later`.

AI behaviour:

1. Classify the input as a likely intention, concrete task, collaboration need, request for advice, or ambiguous statement.
2. Return one brief acknowledgement.
3. Offer the smallest useful next step.
4. Ask for confirmation before creating an intention, task, reminder rule, or saved memory if the instruction is ambiguous.
5. Do not ask more than one clarifying question at a time.
6. Do not make onboarding depend on a successful AI call; provide retry and skip paths.

Example:

User: “I want to read more, but I keep forgetting.”

Krios: “We can make reading easier to return to. Would you like me to save this as an intention and offer gentle Radar reminders?”

If accepted, create the intention and a reminder preference. If declined, do not create Radar reminders. The user's ability to continue must not depend on accepting.

## 2.7 Screen 6 — Confirm the starting point

This may be a distinct screen or an inline summary if the current onboarding needs to stay shorter.

Show a human-readable summary, for example:

- “Call you: Nimch”
- “Support style: gentle reminders and small next steps”
- “Starting point: read more consistently”

Actions:

- `Looks good`;
- `Edit`;
- `Skip for now`.

If an intention/task was proposed, show what will be saved and what reminders will be enabled before the user confirms.

Do not show a generic “profile completed” screen with no practical value. End onboarding by preparing a useful main-app state.

## 2.8 First home-screen experience

The first home screen should reflect the user's selections without creating a separate app version for every persona.

Examples:

- Personal-growth user: show their confirmed intention and a calm invitation to choose a next step.
- Organisation-focused user: offer a quick way to add or organise immediate tasks.
- Collaboration-focused user: surface room creation/joining or the relevant existing room feature.
- User who skipped: provide a clean normal home screen, a short AI entry point, and no guilt-inducing empty-state message.

Do not populate the home screen with fake activity, fake tasks, or automatically generated goals. Empty state should be useful and honest.

## 2.9 Permissions timing

### Notifications

Ask only after the user has seen a specific proposed benefit—for example, after accepting Radar for an intention or setting a task reminder. Explain that notifications can be changed or disabled later. If permission is declined, keep in-app reminders/inbox and task visibility available.

### Microphone

Ask when the user first taps the microphone, not on the welcome screen. Explain that Krios uses the microphone only while they actively record or dictate. After permission denial, keep typing fully usable and provide a path to system settings if the user chooses.

### Contacts, calendar, and other permissions

Do not request these during MVP onboarding unless a concrete feature requires them and the user has chosen to use that feature.

## 2.10 Onboarding completion and edits

- Save completed onboarding fields progressively so an app close/crash does not erase all answers.
- Keep `onboarding_completed_at`, `onboarding_version`, and the user's ability to revisit preferences.
- Allow users to edit support style, reminder preferences, preferred name, and saved facts from settings.
- Never force users to repeat completed screens after an app update unless a new permission/feature genuinely requires it.

---

# 3. Data model: retain structured context, not chat transcripts

The application must distinguish **conversation content** from **useful application state**. The latter is what allows Krios to remain helpful after chat is cleared.

## 3.1 Recommended core entities

Adapt names to the existing schema. These are logical requirements, not instructions to create duplicate tables.

### `user_ai_preferences`

Recommended fields:

- `user_id` (primary/foreign key)
- `preferred_name` (nullable)
- `assistant_tone` (`casual | calm | direct | encouraging`)
- `help_topics` (array/enumeration)
- `support_preferences` (array/enumeration)
- `proactive_level` (`off | low | balanced | frequent`)
- `daily_check_in_enabled` (boolean)
- `timezone` (IANA timezone; update when device/user changes it)
- `quiet_hours_start`, `quiet_hours_end`
- `max_proactive_pushes_per_day` (configurable; see Radar policy)
- `preferred_input_language` (nullable)
- `voice_input_enabled` (boolean or permission state; do not confuse app preference with OS permission)
- `onboarding_completed_at`, `onboarding_version`
- `updated_at`

### `intentions`

Recommended fields:

- `id`, `user_id`
- `title` (short user-readable wording)
- `description` (optional, concise)
- `why_it_matters` (optional; only if the user shared it and chose to retain it)
- `status` (`active | paused | fulfilled | abandoned | archived`)
- `priority` (`low | normal | high`; user-controlled or cautiously inferred and confirmed)
- `created_from` (`onboarding | ai | manual | task_conversion`)
- `user_confirmed_at`
- `start_date`, optional `target_date`
- `support_mode` (`off | gentle | balanced | frequent`)
- `preferred_nudge_windows` (optional local-time windows)
- `last_nudged_at`, `next_eligible_nudge_at`
- `consecutive_dismissals`, `consecutive_ignored_nudges`
- `created_at`, `updated_at`, `archived_at`

Intentions are not tasks. They can remain active for months without a hard due date.

### `tasks`

Use the existing task model if it exists. Ensure it supports:

- `id`, `owner_id`, optional `room_id`, optional `assignee_id`;
- `title`, optional `description`;
- `status`;
- `due_at` with timezone-safe handling, or an explicit date/time representation;
- optional recurrence rule;
- notification/reminder settings;
- `source` (`manual | ai | voice | room | recurring`);
- `user_confirmed_at` where relevant;
- `completed_at`, `rescheduled_at`, and timestamps.

### `reminder_rules`

A reminder rule is distinct from a task's status and from a generic Radar intention policy.

Recommended fields:

- `id`, `user_id`;
- `subject_type` (`task | intention | daily_check_in | room_commitment`);
- `subject_id` (nullable for global check-in settings);
- `enabled`;
- `trigger_type` (`at_time | before_due | after_due | recurring_window | radar_window | weekly_review`);
- `schedule` / `offset_minutes`;
- `timezone` or a reference to the user's timezone;
- `quiet_hours_policy`;
- `last_sent_at`, `next_fire_at`;
- `snoozed_until`;
- `created_at`, `updated_at`.

### `notification_events`

This is a compact event log, not a chat log. Keep enough information to prevent duplicates and learn from user actions.

Recommended fields:

- `id`, `user_id`, `subject_type`, `subject_id`;
- `notification_kind`;
- `scheduled_for`, `sent_at`, `delivered_at` if available;
- `status` (`queued | sent | delivered | opened | acted | cancelled | failed`);
- `action_taken` (`done | snooze | later | not_today | dismiss | pause | open | none`);
- `content_template_id` or a non-sensitive reason code;
- `created_at`.

Do not store full notification prompts, transcripts, or sensitive message bodies in analytics by default.

### `user_memory_items` (optional, useful when explicit memory is required)

Persist only a few compact facts that have a real purpose.

Fields:

- `id`, `user_id`;
- `fact_type` (`preference | routine | ongoing_context | user_requested_memory`);
- `fact_value` (short, structured value where possible);
- `source` (`user_confirmed | onboarding | explicit_save`);
- `confirmed_at`;
- `expires_at` (nullable; prefer expiry for temporary context);
- `sensitivity` and visibility/deletion controls;
- `created_at`, `updated_at`.

Avoid a generic table filled with unconstrained AI guesses. Facts should be easy to list, explain, edit, and delete.

## 3.2 What is deliberately not stored

By default, do not store:

- complete AI chat threads or a long-term transcript archive;
- a permanent summary of every conversation;
- every model prompt and response;
- raw audio recordings after transcription finishes;
- speculative traits or inferred sensitive information;
- notification copy generated for a one-off event unless needed for a user-visible history feature;
- the user's entire personal life “just in case.”

If existing analytics/error reporting records request bodies, redact them. Logs should contain request IDs, timing, status codes, model/provider identifiers, token/audio duration estimates, and error codes—not message text, transcripts, or audio bytes.

## 3.3 What happens when a user clears chat?

The clear-chat flow should:

1. remove visible messages from the active UI;
2. destroy the in-memory conversational turns and any temporary session summary;
3. cancel pending requests for that ephemeral thread where possible;
4. clear temporary client caches associated with the conversation;
5. show a clear result: “Conversation cleared. Your saved tasks and intentions are unchanged.”

It must **not** delete tasks, intentions, notes, or reminder rules that the user confirmed separately. Provide separate delete/pause controls for those records.

If the user asks Krios to “forget” a specific saved fact or intention, resolve that request against structured records and delete/archive the matching item. If multiple items match, ask which one.

---

# 4. AI architecture: simple at first, expandable later

## 4.1 Recommended architecture

Keep a single provider behind a replaceable service interface at the beginning. Use different constrained operations on the same model rather than immediately paying for or coordinating several models.

```text
Mobile app
  ├─ Onboarding UI
  ├─ AI input (typed or dictated text)
  ├─ Task / intention / voice-note UI
  └─ Notification interaction handlers
          │
          ▼
Backend API (authenticated)
  ├─ ContextBuilder          -> fetches relevant structured state
  ├─ AIService               -> classify / respond / propose actions
  ├─ ActionValidator         -> validates and authorizes changes
  ├─ TaskService             -> existing task APIs
  ├─ IntentionService        -> intention CRUD and status
  ├─ RadarEngine             -> candidate notifications and caps
  ├─ NotificationDispatcher -> local/push delivery and retries
  ├─ SpeechService           -> audio upload/transcription adapter
  └─ PrivacyService          -> clear session, memory deletion, retention
          │
          ▼
Database / queue / provider APIs
  ├─ Structured profile, tasks, intentions, reminder rules
  ├─ Compact notification event log
  ├─ Ephemeral chat/session state (memory or TTL cache only)
  ├─ Temporary audio storage (short TTL; delete on completion)
  └─ Model / transcription providers
```

The model is not a daemon that thinks continuously. Krios gets its “system awareness” from durable application state, events, scheduled evaluation, and a strict decision loop. A model is called when the application has a meaningful reason to interpret something or formulate a response.

## 4.2 Required AI service interface

Implement a provider-neutral interface. Exact language can match the codebase.

```ts
interface AIService {
  classifyMessage(input: ClassifyInput): Promise<ClassifyResult>;
  respond(input: RespondInput): Promise<RespondResult>;
  proposeActions(input: ActionInput): Promise<ActionProposal[]>;
  writeNotification(input: NotificationCopyInput): Promise<NotificationCopy>;
  summariseStructuredContext(input: ContextInput): Promise<ContextSummary>;
}
```

The service should hide provider-specific request formats, retries, JSON schema handling, model names, and telemetry. Keep API keys on the backend, never in the mobile app.

### MVP model roles

Use the same capable model initially for:

1. **Intent classification:** short, constrained output; low creativity; JSON schema.
2. **Conversational response:** natural language using only relevant structured context.
3. **Action proposal:** return proposed task/intention/reminder changes in a strict schema.
4. **Notification wording:** generate a short option from verified facts, never choose the send time.

Later, after measurements show a real need, the classifier/notification wording can use a cheaper/faster model while a stronger model handles difficult conversations. Multi-model orchestration should be earned by latency, quality, or cost evidence—not added for complexity's sake.

## 4.3 “Training” Krios AI: what to do and what not to do

For the MVP, “training Krios” means designing its instructions and behaviour—not training a new foundation model on users' private lives.

Build these layers:

1. **System policy:** product purpose, tone, privacy rules, permission rules, and notification philosophy.
2. **Task-specific prompts:** separate instructions for classification, chat response, action proposals, and reminder copy.
3. **Structured tools:** create/update tasks, query intentions, set reminder rules, snooze, pause, delete, and inspect app state through validated APIs.
4. **Relevant context retrieval:** supply only the saved data required for the current request.
5. **Few-shot examples:** curated examples of ambiguous speech, task vs intention distinction, no-guilt notifications, correction handling, and consent boundaries.
6. **Feedback-driven user personalisation:** adapt that user's cadence/style using their preference settings and explicit reactions; do not train on their transcript.
7. **Evaluation suite:** test the same cases after every prompt/model/provider change.

Do **not** initially fine-tune on all onboarding answers or conversations. It increases complexity, complicates deletion/privacy expectations, and is unnecessary to establish consistent product behaviour. Do not silently aggregate private transcripts across users to train a shared model.

If fine-tuning is ever considered, it must be a separate, reviewed project using deliberately curated, consented, de-identified examples, with a clear retention/deletion policy and documented benefit over prompting/tooling.

## 4.4 Recommended high-level system instruction

Use this as a starting point, not as the only safeguard. Server-side validation remains mandatory.

```text
You are Krios AI, a concise, warm, practical assistant inside the Krios app.
Your purpose is to help users follow through on what matters, individually and together.

Use the user's preferred name and style only when relevant. Respect their autonomy.
Distinguish chat, a task, a long-lived intention, a saved memory, and a reminder rule.
Do not turn every statement into a task or intention. If the user's intent is ambiguous,
ask one clear question. Never create recurring reminders without an explicit request or confirmation.

Use only the supplied profile, confirmed tasks, intentions, preferences, and relevant app state.
Do not claim to remember a past chat if it was not supplied in the current request.
The app does not retain ordinary chat transcripts. Structured saved items may remain after
chat is cleared; explain this distinction accurately if relevant.

Be supportive, but do not shame, nag, exaggerate urgency, invent progress, or imply that
a missed action is a personal failure. Offer simple next steps, rescheduling, pausing, or
letting the user leave it for now.

Never decide notification permissions, operating-system permissions, or data retention.
Never claim an action succeeded until the backend confirms it. Propose structured actions;
the backend validates and executes them.
Keep answers concise unless the user asks for depth.
```

## 4.5 Intent classification output

Use strict structured JSON. Example schema (adapt to current validation library):

```ts
type UserIntentType =
  | "chat"
  | "question"
  | "task_create"
  | "task_update"
  | "task_complete"
  | "task_reschedule"
  | "intention_propose"
  | "intention_update"
  | "intention_pause"
  | "intention_fulfil"
  | "reminder_request"
  | "memory_save_request"
  | "memory_forget_request"
  | "voice_note_save"
  | "ambiguous";

interface ClassifyResult {
  intent: UserIntentType;
  entities: Record<string, unknown>;
  matched_record_ids: string[];
  confidence: number; // calibration is measured, not assumed to be perfectly meaningful
  requires_confirmation: boolean;
  clarification_question?: string;
}
```

Rules:

- A confidence score does not replace confirmation for destructive or recurring actions.
- If the user says “tomorrow,” resolve relative dates using the user's timezone and current local date on the server. If the exact time is missing, do not invent one.
- If multiple saved tasks/intentions fit “that,” ask which record the user means.
- If a message is just emotional sharing, respond supportively rather than forcing a productivity action.

## 4.6 Action proposal and execution

The model should propose actions; backend services should validate and execute them.

```ts
interface ActionProposal {
  action: "create_task" | "update_task" | "complete_task" | "reschedule_task"
        | "create_intention" | "update_intention" | "pause_intention"
        | "create_reminder_rule" | "update_preferences"
        | "save_memory" | "delete_memory" | "save_note";
  target_id?: string;
  fields: Record<string, unknown>;
  user_confirmation_required: boolean;
  explanation: string;
}
```

Backend validation must check:

- user owns the target record;
- required fields and allowed status transitions;
- date/time validity and timezone conversion;
- no duplicate task/reminder creation on retry;
- whether consent/confirmation is required;
- whether the feature is enabled and OS/backend notifications are available.

Use idempotency keys for action requests so network retry does not create duplicate tasks or reminders. Show a successful result only after the API confirms persistence.

---

# 5. Context without saving chat transcripts

## 5.1 The key design principle

Krios does not need an archive of what a user said to remain useful. It needs a reliable representation of what the user has chosen to keep and what is happening in the app now.

Before each AI request, build a **small context packet** from structured data. Never attach the user's entire database or all prior AI responses.

## 5.2 Context packet assembly

Recommended inputs, only when relevant:

1. Current user message/transcript.
2. Current-session recent turns (temporary only; e.g., last few turns held in memory or a short-TTL cache). Do not read from a permanent transcript table.
3. User AI preferences: name, tone, language, proactive level.
4. Relevant active intentions, limited to a small set.
5. Relevant tasks: due soon, overdue, recently changed, or matched to the user's request.
6. Reminder settings and recent notification reactions for the relevant task/intention.
7. Relevant room/project/task details if the request is about shared work.
8. Explicitly saved memory items that relate directly to the request and have not expired.
9. Current local date/time and timezone when interpreting relative times.

Do not include unrelated room messages, every completed task, every intention, or unrelated personal data.

Example internal packet:

```json
{
  "user": {
    "preferred_name": "Nimch",
    "tone": "casual",
    "timezone": "Africa/Lagos",
    "proactive_level": "balanced"
  },
  "active_intentions": [
    {"id": "int_82", "title": "Read more consistently", "status": "active", "support_mode": "gentle"}
  ],
  "relevant_tasks": [
    {"id": "task_21", "title": "Read chapter 2", "due_at": "...", "status": "open"}
  ],
  "recent_feedback": {
    "int_82": {"snoozed_recently": true, "consecutive_ignored": 0}
  },
  "current_time": "...",
  "conversation_turns": "temporary last few turns only"
}
```

## 5.3 Retrieval rules

- Use record IDs and ownership filters on the backend; never let the model choose a different user's record.
- Retrieve by intent: task questions get matching tasks; intention questions get matching intentions; room requests get room/task context.
- Rank exact text and status matches higher than weak semantic guesses.
- Limit context length, remove duplicated descriptions, and prefer compact fields.
- Expire old temporary facts. Do not treat an old inference as current truth.
- If context is missing, be honest: “I don't have that saved here—tell me again and I can help.” Do not fabricate memory.

## 5.4 How the assistant knows the user after a chat is cleared

Example:

1. On Monday the user says, “I want to read more.”
2. The user confirms “Save this as an intention.” Krios stores a structured intention.
3. Krios stores the user's chosen Radar policy, if they opt in.
4. The user clears the chat. Its messages disappear.
5. On Thursday the user opens Krios. The context builder retrieves the active intention and reminder preference, not Monday's transcript.
6. Krios can say, “Your reading intention is still active. Want to choose a small step for today?”

Krios should not say “I remember our conversation from Monday” unless it actually has a user-visible and consented saved note representing that conversation. It can say the intention is active because that structured record remains.

## 5.5 Temporary session continuity

During the current AI session, the assistant still needs short context to understand pronouns and follow-ups such as “make that later.”

Implementation choices:

- simplest: maintain turns in the mobile UI state and send only the necessary recent turns per request; or
- use an ephemeral server/cache session with a short TTL, never a permanent database table.

When the user clears chat, deletes the temporary session state and client cache. Make TTL and behaviour explicit. Do not rely on hidden provider-side conversational state unless its lifecycle and deletion behaviour are understood and documented.

## 5.6 Provider data handling

Even if Krios does not store transcripts in its own database, messages/audio may be sent to an external model/transcription provider for processing. Do not market this as “nothing leaves your device.”

- Select providers and account settings with appropriate retention/data-use terms.
- Review provider retention and training settings before launch; terms can vary by plan and endpoint.
- Keep provider keys server-side.
- Use TLS in transit and access controls on temporary files.
- Delete temporary uploaded audio promptly after transcription and processing.
- Never put raw transcript/audio in crash reports or general analytics.
- Add a clear privacy explanation to voice input: whether processing is on-device or sent to a service.

---

# 6. Radar: proactive awareness without a nagging loop

## 6.1 What Radar is

Radar is not an infinite AI conversation and not a loop that asks a model every few minutes what to notify the user about.

Radar is a **deterministic reminder and relevance engine** that monitors real application events and user-approved schedules, identifies eligible opportunities to surface a task or intention, and uses AI only where it adds value.

Radar must be able to answer:

- What record is this about?
- Why is it eligible now?
- Did the user opt in?
- Is this within the user's selected active hours?
- Has this already been sent or recently dismissed?
- Is there a higher-priority notification already queued?
- What action can the user take directly from the notification?

## 6.2 Radar architecture

```text
Events and schedules
  ├─ task created/updated/completed/rescheduled
  ├─ intention created/paused/fulfilled
  ├─ reminder time reached
  ├─ user snoozes/dismisses/marks "not today"
  ├─ room task assigned/changed
  ├─ local day/week review window
  └─ timezone / quiet-hours change
          │
          ▼
Radar candidate engine (deterministic)
  ├─ checks permission + user opt-in
  ├─ checks status and due date
  ├─ checks quiet hours and time zone
  ├─ deduplicates candidate
  ├─ applies cooldown and daily cap
  ├─ prioritises and merges overlapping candidates
  └─ produces eligible candidate with reason code
          │
          ▼
Optional AI wording / relevance rank
  ├─ must only use verified record fields
  ├─ cannot bypass rules or caps
  └─ has a safe template fallback
          │
          ▼
Notification dispatcher
  ├─ local / push / in-app inbox
  ├─ retry and invalid-token handling
  ├─ event logging without message archive
  └─ actions: Done, Later, Not today, Open, Pause
```

## 6.3 Notification priority levels

1. **Critical product events:** security/account alerts or a user-requested high-stakes deadline. These use their own product policy, not generative Radar.
2. **Explicit task reminders:** the user asked for a specific time. Respect it unless quiet hours or platform delivery constraints require a shift; explain the behaviour in settings.
3. **Time-sensitive collaboration:** assigned task changes or room activity the user has elected to be notified about.
4. **Intention Radar:** opt-in nudges designed to make an intention salient.
5. **Reflective check-ins:** daily/weekly summaries or invitations to review progress.

When candidates compete, send the most useful one and merge others into an in-app summary where possible. Never send multiple separate notifications about nearly identical context in a short period.

## 6.4 Global safety limits and cadence

Cadence must be configurable. These are **starting defaults to test**, not immutable truths:

- Global proactive Radar pushes: target 1–2 per day by default; hard cap 3 per day unless the user explicitly selects a more frequent mode.
- Minimum separation between proactive Radar push notifications: 4 hours by default.
- If a user deliberately chooses “frequent” support, allow eligible opportunities roughly every 3–4 hours within their selected active window, but still apply a configurable global cap and quiet hours.
- Explicit task reminders the user scheduled should be counted separately from generic Radar nudges, but the dispatcher should still avoid clutter and offer digesting/merging when they coincide.
- Start with no more than one generic nudge per intention in a day unless the user explicitly schedules more.
- After two or more consecutive ignored/dismissed nudges for the same intention, reduce the cadence or pause that intention's Radar and ask the user what would help—do not intensify reminders.
- Any `pause`, `stop reminding me`, or equivalent command takes effect immediately.

Do not notify every 3–4 hours by default merely because an intention exists. Frequency must be tied to user choice, relevance, and responses.

## 6.5 Quiet hours, timezone, and delivery

- Store the user's IANA timezone (for example, `Africa/Lagos`), not just a fixed UTC offset.
- Support user-defined quiet hours and preferred active windows.
- Recalculate future schedules after timezone change, daylight-saving changes, task rescheduling, or quiet-hour edits.
- Do not send ordinary Radar nudges during quiet hours. Queue them for the next eligible window or drop them if the opportunity becomes stale.
- Avoid waking a user for a non-urgent intention nudge.
- If permission is denied or token invalid, keep reminders visible in-app; do not silently tell the user a push was delivered.
- A notification tap must deep-link to the relevant task, intention, or room when the record still exists; otherwise open a safe fallback screen.

## 6.6 Notification actions

Where supported by the platform, give relevant actions directly from the notification:

- **Done** — complete the linked task or record an intention check-in; update only the relevant record.
- **Later** — snooze to a sensible default or offer options.
- **Not today** — suppress this opportunity without marking the intention abandoned.
- **Open** — open the matching item.
- **Pause Radar** — turn off nudges for that intention or enter Radar settings.

For a task, “Done” can complete the task. For an intention, “Done” must not mean permanently fulfilled unless the user explicitly chooses that state; use wording such as “I made progress” or “Check in” if the intention is long-lived.

Log the action as a structured event so the cadence can adapt. The action should update the database first; then the UI confirms it.

---

# 7. Notification behaviour for every common task and intention scenario

The following matrix defines expected behaviour. It should be implemented mainly in code, not delegated to the language model.

## 7.1 Tasks

| Scenario | Required behaviour | Example wording / action |
|---|---|---|
| User creates a task with explicit date and time | Create reminder only if user asked for it or accepted the reminder prompt. Validate timezone. | “Call Sam at 5:00 PM.” Actions: Open, Snooze. |
| User creates a task without a due date | Do not invent a due date or start repeated reminders. Optionally ask once whether they want a reminder. | “Would you like a reminder for this, or should it just stay on your list?” |
| User asks “remind me tomorrow” but no time | Ask a concise follow-up or use a clearly disclosed default chosen in settings; do not silently pick an arbitrary exact hour. | “What time tomorrow works best?” |
| Task reminder time arrives | Send one notification if enabled and not quiet hours. Use a stable event/idempotency key to prevent duplicates. | “Time to call Sam.” |
| Task due soon with a separate advance alert configured | Send the configured lead-time reminder; do not add a second AI-generated one. | “Your task is coming up in 30 minutes.” |
| Task becomes overdue | At most one considerate follow-up according to policy; then offer reschedule/keep/pause options instead of repeated alerts. | “This is still open. Move it to another time?” |
| Task overdue and user ignores nudge | Do not ping repeatedly. Follow existing schedule, wait for the next allowed opportunity, or surface in-app. | No extra push. |
| User snoozes task notification | Reschedule that reminder only. Enforce a reasonable snooze policy and avoid a rapid loop. | “Moved to 7:00 PM.” |
| User selects “not today” | Clear today's opportunity; leave the task open. Do not automatically push it to tomorrow unless that behaviour is explicit. | “Okay. It's still on your list.” |
| User completes task before reminder | Cancel pending reminders promptly. | No notification. |
| User reschedules or changes due date | Recompute reminders; cancel old scheduled events; deduplicate with idempotency key. | New due time only. |
| Recurring task | Use the explicit recurrence rule and selected time window. If missed, don't declare a permanent failure; apply the configured catch-up policy. | “Your planned reading session is coming up.” |
| Task assigned to user in a room | Use collaboration notification policy; don't also send a duplicate generic Radar message for the same assignment. | “A task was assigned to you in [Room].” |
| Task updated by a teammate | Notify only if the user has enabled that class of room/task event and the change is relevant. Batch noisy updates. | “A task you follow was updated.” |
| Task deleted | Cancel all pending reminders. | No notification unless user needs to know about a teammate's action. |
| App offline / push unavailable | Persist the schedule on the backend and retry dispatch when appropriate; do not create repeated copies. Use local notification fallback only if architecture permits reliable sync. | Show pending reminder in-app. |
| User has notifications disabled | Do not repeatedly ask for OS permission. Keep tasks visible and expose notification settings. | In-app status explains pushes are off. |

## 7.2 Intentions and Radar

| Scenario | Required behaviour | Example wording / action |
|---|---|---|
| User expresses an aspiration ambiguously | Ask if they'd like to save it as an intention. Do not activate Radar yet. | “Would you like Krios to keep this as an ongoing intention?” |
| User confirms an intention | Persist a structured intention and ask/confirm whether Radar support is wanted. | “Saved. Would gentle reminders help, or would you rather keep it quiet?” |
| User confirms intention but declines reminders | Keep the intention accessible in the app; no push notifications. | It can appear on Home without push. |
| User opts into gentle Radar | Use selected windows and low frequency. Prefer relevant moments and in-app surfacing before adding push volume. | “You said reading matters to you. Is a few pages realistic today?” |
| User explicitly chooses frequent Radar | Space nudges to the chosen cadence, usually about 3–4 hours minimum apart, within active hours and daily caps. | Short, varied wording without guilt. |
| User already acted on intention today | Suppress redundant nudges or convert to a light reflection if enabled. | “Nice—you made time for it today.” Only say this if an action/check-in confirms it. |
| User completes a small action | Record the check-in only if the user confirms it. Do not claim an entire long-term intention is complete. | “Want to mark that as progress?” if unclear. |
| User misses an opportunity | Do not label it failure. Offer a smaller step, rescheduling, or no action. | “Today got busy. Want to try a smaller step, or leave it for now?” |
| User ignores an intention nudge | Increase cooldown/reduce frequency after repeat ignores. Do not send “Are you ignoring me?” or escalate tone. | No immediate follow-up. |
| User says “stop reminding me about this” | Immediately disable that intention's Radar, cancel queued events, and confirm. Keep the intention unless they asked to delete it. | “Done—I'll stop sending Radar reminders for this intention.” |
| User pauses an intention | Set status to paused, cancel reminders, keep the record available. | “Paused. You can pick it up later.” |
| User changes priority or goal | Update the structured record after confirmation where needed; recompute cadence. | “Got it. I'll treat this as a lower priority for now.” |
| Intention becomes fulfilled | Ask for confirmation before changing to fulfilled if inferred indirectly; cancel all reminders after confirmation. | “Would you like to mark this intention as fulfilled?” |
| Intention no longer matters | Offer archive/abandon/delete options without pressure. | “Do you want to pause it, archive it, or remove it?” |
| Multiple active intentions compete | Select one best candidate based on user-defined priority, stale/eligible state, and recent sends. Merge in a digest when appropriate. | One message, not a barrage of all intentions. |
| No activity for several days | Do not assume failure. If weekly review is enabled, offer a neutral check-in at the chosen time. | “Would a quick reset help, or would you prefer to leave things as they are?” |
| New intention resembles an existing one | Suggest linking/updating the existing intention; do not create duplicates automatically. | “This sounds similar to your reading intention. Update that one or make a new one?” |
| User clears chat | Keep confirmed intention and reminder settings; clear temporary turns only. | Krios can still retrieve the intention as structured context. |
| User deletes an intention | Confirm if deletion is destructive; cancel its scheduled reminders and remove or anonymise dependent data according to policy. | No future nudges for the deleted intention. |

## 7.3 Daily and weekly check-ins

- Daily check-ins are optional and off unless selected in onboarding or settings.
- A daily check-in should be a concise summary or a question, not a forced productivity review.
- Weekly review should offer a choice: review progress, adjust intentions, or skip.
- Avoid fabricated metrics. Use only recorded completed tasks, confirmed intention check-ins, and explicit data.
- Do not interpret no recorded activity as proof that the user did nothing; activity might have occurred outside the app.
- Give users a one-tap `Skip`, `Not now`, or `Pause check-ins` action.

## 7.4 Room and collaboration notifications

Keep team notifications distinct from personal Radar. In settings, allow control over assignment changes, mentions/replies, due dates, and noisy room activity.

- A newly assigned task can notify immediately if enabled.
- A task message/reply should follow mention/follow settings and batching rules.
- If a teammate's update creates a task reminder already scheduled for the same moment, merge where possible.
- Never send a personal intention nudge as though it were a room notification.
- Do not expose private intention information in a room, or a sensitive task title on a lock screen unless the user permits preview text.

## 7.5 Notification wording rules

AI may generate wording only after a candidate is eligible. Supply verified facts (title, due time, user's chosen tone, prior action). Never supply unrelated chat logs.

Wording must:

- be short and specific;
- accurately state why the notification exists;
- avoid shame, sarcasm, emotional dependency, or fake urgency;
- never claim a task was completed unless the backend says it was;
- avoid “I noticed you ignored me” or similar surveillance-like language;
- offer one clear action;
- fall back to a deterministic template if AI fails or times out.

Good:
- “You planned to read today. Want to make room for a few pages?”
- “Your task is due at 5 PM. Open it or snooze?”
- “This intention is paused. Resume it whenever you're ready.”

Bad:
- “You're failing again.”
- “I watched you avoid your goal all day.”
- “You MUST do this now.”
- “Great job!” when no progress event was recorded.

---

# 8. Speech-to-text and voice-note system

## 8.1 Product goal

Typing can be effortful, especially when the user has a lot to explain. Krios should let the user speak naturally to the assistant or capture a voice note, while keeping the experience reviewable, reliable, private, and easy to cancel.

Use two distinct modes, with a consistent recording component:

1. **Dictation to AI:** speech becomes editable text in the AI input box. The user reviews it and presses Send. This is the closest interaction pattern to Claude mobile dictation.
2. **Voice-note capture:** the user records a thought, task explanation, or note. Krios transcribes it and lets the user choose where it goes (private note, task, intention, or a message where supported). Keep the original audio only if the user deliberately chooses to save the audio; transcript-only should be the default.

Do not launch a full, always-open spoken AI conversation in the first release. Dictation and voice-note capture solve the main friction with lower latency, cost, complexity, and interruption risk.

## 8.2 Dictation UX

Microphone button states:

- `Idle`: microphone icon in the input bar.
- `Permission needed`: short explanation and permission action.
- `Recording`: visible waveform/level indicator, duration, and `Cancel` / `Done` controls.
- `Transcribing`: progress indicator; allow cancel where safe.
- `Transcript ready`: transcript appears in the normal input box, editable; buttons `Send`, `Retry`, and `Discard`.
- `Failed`: short reason, retry, and typing remains available.

Required behaviour:

- Never auto-send transcript after stopping recording.
- Preserve punctuation and paragraphing where possible, without changing meaning.
- Keep the transcript editable before sending.
- If the audio is empty or too short, show a friendly error rather than submitting blank content.
- If recognition is uncertain about a date, time, amount, proper name, or task title, make it easy to correct before any action occurs.
- A transcription correction must be used as the user's intended text; do not keep applying the old erroneous transcript.
- Handle microphone interruption, phone call, app backgrounding, permission denial, network loss, and app termination gracefully.

## 8.3 Voice-note UX

The recording component should support:

- tap-to-start / tap-to-stop or a familiar hold-to-record interaction; choose one primary behaviour and do not mix patterns inconsistently;
- waveform/level feedback and elapsed time;
- cancel/discard;
- pause/resume where platform recording support is reliable;
- playback before saving;
- transcript preview and manual correction;
- choose destination: `Save as note`, `Create task`, `Save as intention`, or `Use with Krios AI`;
- choose `Keep audio` only if a persistent audio attachment is a supported product feature; otherwise retain transcript only.

Do not automatically turn a voice note into a task or intention merely because it contains a verb. Show a proposed interpretation and ask for confirmation where intent is unclear.

If the voice note is intended to be used for a task or intention, persist that record independently of the AI chat. The transcript can be saved as the user's note/description only after they choose Save. Clearing chat should not delete a separately saved note.

## 8.4 Audio pipeline

Recommended default for MVP:

```text
User taps mic
   ↓
Request microphone permission if needed
   ↓
Record on device to temporary/cache storage
   ↓
User stops recording
   ↓
Validate duration, file format, and size
   ↓
Upload securely to authenticated backend
   ↓
SpeechService transcribes with selected provider
   ↓
Return transcript + available language/confidence/segments metadata
   ↓
Show editable transcript to user
   ↓
User confirms Send or chooses a save destination
   ↓
Pass confirmed text to normal Krios AI/action pipeline
   ↓
Delete temporary audio and provider upload reference promptly
```

For voice notes, if the user explicitly chooses to keep the audio, copy it into approved persistent attachment storage with access control. Otherwise delete the temporary recording once transcription has succeeded and the user has had a reasonable opportunity to review it. On discard, delete it immediately.

Do not store audio as base64 in the database. Use short-lived object storage or the provider upload mechanism under a strict TTL, with cleanup on success, failure, and abandoned uploads.

## 8.5 Transcription provider strategy

Use an adapter so Krios can benchmark and switch providers without changing the UI.

```ts
interface SpeechToTextProvider {
  transcribe(input: {
    audio: FileOrStream;
    languageHint?: string;
    vocabularyHints?: string[];
    mode: "verbatim" | "cleaned";
  }): Promise<{
    transcript: string;
    detectedLanguage?: string;
    segments?: Array<{ startMs: number; endMs: number; text: string }>;
    confidence?: number;
    providerRequestId?: string;
  }>;
}
```

Start with one provider and a small benchmark. Do not run two transcription models on every recording by default. Consider:

- a high-accuracy hosted transcription API for first release;
- automatic language detection where appropriate;
- a language hint when the user has chosen a known language;
- a small custom vocabulary list for product-specific names/terms if the provider supports it;
- a verbatim mode for commands/meaning-sensitive text and a cleaned-up mode only when the user expects formatting assistance.

OpenAI's current documentation recommends `gpt-transcribe` for recorded speech and `gpt-live-transcribe` for true live microphone streams; Google documents `gemini-3.5-transcribe` with language identification, code-switching support, custom vocabulary, and smart/verbatim modes. Treat those as candidate providers, not a permanent choice: test actual Krios utterances, latency, privacy terms, language coverage, and cost before committing. Claude's mobile dictation is a useful **UX reference**, not a guarantee that Krios should use Anthropic for transcription.

If privacy/offline support becomes a differentiator, evaluate on-device speech recognition separately. WhatsApp says its voice-message transcripts are generated on device; matching that privacy model requires a suitable on-device implementation and must not be claimed for a cloud-transcription pipeline.

## 8.6 “Claude-like accuracy” acceptance approach

Don't judge accuracy using one sample or a provider's marketing claim. Build a consented test set of short, medium, and long utterances recorded on real phones.

Include:

- quiet room and typical background noise;
- different speaking speeds and microphone distances;
- common user accents and code-switching patterns relevant to the intended audience;
- proper names, Krios feature names, dates, times, numbers, currency, and task titles;
- sentences with corrections (“Make that 6 PM—no, 6:30”);
- long natural explanations like a user would dictate to the assistant;
- short noisy voice notes;
- supported languages and realistic unsupported-language behaviour.

Measure:

- word error rate or another consistent transcription quality measure;
- critical entity accuracy for dates/times/names/numbers;
- edit distance between transcript and user-corrected version;
- successful task/intention extraction after transcript correction;
- latency and failure rate;
- user correction rate and abandonment rate.

Test at least two candidate providers on the same samples before choosing a production provider. Do not present a confidence number to users unless it is calibrated and useful. Even a fluent transcript can contain a critical wrong date, so the action-confirmation layer remains mandatory.

## 8.7 Audio retention and privacy

- The user must know whether audio is processed on device or sent to a service.
- The default is transient audio processing, not permanent audio history.
- Delete temporary audio after transcription and any required action parsing completes; retain an operational cleanup path for abandoned requests.
- Do not reuse audio/transcripts to train a model without separate, explicit consent and a clear policy.
- Do not store the raw transcript in analytics, crash logs, or server request logs.
- If an explicitly saved note/task contains the transcript, it is persistent user content and must be deletable through the normal data controls.
- Implement upload size/duration limits, authenticated access, signed URLs with short expiry, rate limits, and file-type validation.
- Do not allow the model to execute risky actions solely from uncertain audio. Ask for confirmation when transcription ambiguity changes the meaning.

## 8.8 MVP vs later voice features

**MVP:** dictation-to-text, editable transcript, record/cancel/retry, voice-note transcript capture, choose save destination, temporary audio deletion, language preference, and provider adapter.

**Later:** live partial transcription, speaker diarisation for multi-speaker clips, on-device/offline transcription, optional persistent audio playback, voice activity detection, streaming spoken replies, and a full voice conversation mode. Do not make these prerequisites for shipping core dictation.

---

# 9. Making Krios feel system-aware without building an uncontrolled agent

Krios should be proactive because its application state and event system are reliable—not because a language model is continuously making speculative decisions.

## 9.1 Event sources

Create typed domain events, using the existing event/queue approach where possible:

- `task.created`
- `task.updated`
- `task.completed`
- `task.rescheduled`
- `task.deleted`
- `intention.created`
- `intention.updated`
- `intention.paused`
- `intention.fulfilled`
- `intention.archived`
- `reminder.rule.updated`
- `notification.opened`
- `notification.snoozed`
- `notification.dismissed`
- `notification.not_today`
- `user.timezone_changed`
- `user.quiet_hours_changed`
- `room.task_assigned` (if supported by current collaboration features)

Every event must be idempotent or handled with an idempotency key. Do not make event delivery exactly-once a hidden assumption.

## 9.2 What the system does when an event arrives

1. Update the authoritative domain record.
2. Recompute/cancel affected scheduled jobs.
3. Create or invalidate Radar candidates.
4. Apply eligibility and cooldown rules.
5. If content variation is useful, call AI with only the candidate's relevant data.
6. Validate generated copy and fall back to a fixed template on error.
7. Dispatch once, record the result, and update the next eligible time.
8. When the user acts, update the record and recalculate future behaviour.

A daily/weekly batch can evaluate eligible intentions and build a compact digest, but do not run a model call for every intention every few minutes. Use deterministic queries to identify candidates first, then call AI only where needed.

## 9.3 Feedback adaptation

Use explicit, interpretable signals:

- `Done` / progress confirmed;
- `Snooze` and chosen snooze delay;
- `Not today`;
- `Dismiss`;
- `Pause Radar`;
- repeated quick dismissals;
- explicit preference/cadence changes.

Do not infer too much from whether the user opened a push. OS notification delivery/read signals are imperfect. Opening a notification is not proof that the underlying task was done.

Adapt one user's behaviour using small rules. Example: two consecutive ignores lowers the next eligible cadence; three explicit “too many reminders” reactions prompts a preference check. Store these as compact notification feedback events, not as a transcript.

---

# 10. Technical implementation details

## 10.1 Scheduling and dispatch

Use a backend scheduler/queue as the source of truth for durable reminders. Device local notifications are useful for near-term scheduled reminders and foreground behaviour, but they cannot be the only durable source when schedules change across devices or server-side events matter.

If Krios uses React Native/Expo, evaluate the current `expo-notifications` API for local scheduling, push tokens, foreground handling, and notification actions. Remote push requires correct native credentials and a development/release build; do not assume Expo Go is sufficient for testing remote push on all platforms. See official Expo documentation in the References section.

Recommended dispatcher rules:

- store the schedule server-side;
- give every notification candidate a stable deduplication key;
- cancel or invalidate scheduled jobs when the task/intention changes;
- validate that the source record is still active immediately before send;
- track send failure and invalid push token handling;
- use per-platform notification categories/channels where appropriate;
- include only a safe deep-link record ID in the payload, not private context or full transcript;
- default lock-screen content to privacy-safe copy when configured by the user;
- handle taps idempotently so repeated taps do not complete/reschedule a task twice.

## 10.2 Reliability and error handling

All external calls need:

- timeouts;
- bounded retries for transient failures;
- backoff;
- request IDs;
- idempotency for writes;
- safe fallback content for AI-generated notifications;
- clear user-visible retry states for transcription;
- no silent success after a failed database write.

If AI is unavailable:

- scheduled reminders still work;
- existing tasks and intentions remain accessible;
- deterministic reminder templates are used;
- typed input works;
- the user can retry transcription or continue typing;
- the app does not invent a memory or claim the AI performed an action.

## 10.3 Security requirements

- All AI and transcription API keys belong on the server.
- All tool calls must be scoped to the authenticated user and validated by backend services.
- Use access-controlled temporary audio storage and short-lived signed upload/download URLs where appropriate.
- Verify MIME type, actual file content, size, duration, and rate limits.
- Encrypt data in transit and use platform/database encryption at rest where supported.
- Redact transcripts and private titles from logs and observability tools.
- Enforce deletion semantics for user data, including associated voice files and scheduled jobs.
- Separate personal intention data from room-visible data; never leak an intention into a room due to a broad context query.
- Define and test how account deletion removes structured memory, audio, reminders, and push tokens.

## 10.4 Suggested API boundaries

Use existing endpoints if present; otherwise implement equivalent functionality.

```text
POST   /ai/message
POST   /ai/classify
POST   /ai/actions/execute
POST   /ai/session/clear
GET    /ai/preferences
PATCH  /ai/preferences
POST   /ai/onboarding/complete

GET    /intentions
POST   /intentions
PATCH  /intentions/:id
POST   /intentions/:id/pause
POST   /intentions/:id/fulfil
DELETE /intentions/:id

POST   /reminder-rules
PATCH  /reminder-rules/:id
DELETE /reminder-rules/:id
POST   /notifications/:id/action
GET    /notifications/preferences
PATCH  /notifications/preferences

POST   /speech/transcriptions
POST   /voice-notes/transcribe
POST   /voice-notes/save
DELETE /voice-notes/:id
```

Avoid endpoint sprawl if the codebase already has clear task, intention, and AI routes. The purpose is to keep responsibilities and permission checks explicit.

---

# 11. Example end-to-end behaviour

## 11.1 Onboarding: intention via speech

1. User taps the onboarding microphone and says: “I want to start reading more, but I always forget when work gets busy.”
2. Krios records audio visibly and stops only when the user stops/taps Done.
3. Speech service transcribes it; Krios shows the editable text.
4. User confirms Send.
5. AI classifies it as a possible long-lived intention, not an immediate task.
6. Krios asks: “Would you like me to save this as an intention and offer gentle Radar reminders?”
7. User accepts intention and reminders.
8. Backend creates the structured intention and reminder policy, schedules eligible Radar windows, and returns success.
9. Temporary audio is deleted. No chat transcript is persisted.
10. User clears chat later. The intention and reminder policy remain; future context is assembled from those records.

## 11.2 Explicit task request

User: “Remind me to submit the application tomorrow at 4 PM.”

1. AI classification detects `task_create` or `reminder_request`.
2. Backend calculates tomorrow's date in the user's timezone.
3. If there is an application task already matching, ask whether to update it; do not duplicate automatically.
4. If there is no ambiguity, create the task and explicit reminder rule.
5. Backend schedules the reminder with an idempotency key.
6. Krios confirms the actual time/date it stored.
7. When the reminder fires, the dispatcher validates the task remains open and sends once.

## 11.3 User has a bad day

User: “I didn't do anything I planned today.”

1. AI responds empathetically without claiming to know every activity the user did outside Krios.
2. It does not automatically reset streaks, create tasks, or send an extra notification.
3. It may offer: “Would you like to choose one small next step, reschedule something, or leave today as it is?”
4. Only the user's choice changes records.

## 11.4 User clears chat but needs context later

1. The active chat is cleared and ephemeral turns are removed.
2. The backend still has the user's confirmed tasks, active intentions, and reminder rules.
3. When the user asks “What's still on my mind?”, the context builder retrieves those structured records.
4. Krios summarises only those saved records and clarifies that it cannot retrieve the cleared conversation itself.

---

# 12. Acceptance criteria

## 12.1 Onboarding

- [ ] User can finish the core onboarding in roughly 1–2 minutes under normal conditions.
- [ ] User can skip nonessential questions and use the app.
- [ ] Preferred name is distinct from room display name.
- [ ] Onboarding selections are saved as structured fields, not a transcript.
- [ ] User can dictate the first input, review/edit it, and choose whether to send it.
- [ ] Ambiguous aspirations are not silently converted into intentions or tasks.
- [ ] The first home screen reflects the user's selections without generating fake tasks/activity.
- [ ] Notification and microphone permissions are requested contextually, not on the welcome screen.

## 12.2 AI and context

- [ ] Ordinary chat transcripts are not persisted in the application database.
- [ ] Recent turns can be used temporarily within a live session and are removed when chat is cleared.
- [ ] Clearing chat does not remove confirmed tasks, intentions, saved notes, or reminder policies.
- [ ] AI context is constructed from relevant structured records only.
- [ ] AI never claims to remember unavailable content.
- [ ] AI output is validated before performing a data change.
- [ ] Recurring or destructive actions require the appropriate confirmation.
- [ ] AI provider failure leaves task/notification logic working.
- [ ] No model call is required merely to deliver a scheduled reminder.

## 12.3 Notifications

- [ ] Explicit due-time reminders arrive at the configured local time subject to OS delivery constraints.
- [ ] Completed/deleted/rescheduled records have their stale reminders cancelled or invalidated.
- [ ] Radar respects opt-in, quiet hours, cooldown, daily caps, and snooze/dismiss actions.
- [ ] Repeated ignored intention nudges reduce cadence rather than increase it.
- [ ] `Stop reminding me` immediately disables the relevant Radar rule and cancels queued candidates.
- [ ] Task and intention “Done” semantics differ appropriately.
- [ ] No duplicate notifications occur after retries or repeated events.
- [ ] Notifications have a template fallback when AI fails.
- [ ] Push-disabled users can still see relevant reminders in-app.
- [ ] Private intentions are never disclosed through room notifications.

## 12.4 Speech and voice notes

- [ ] Mic permission is requested on first use with a clear explanation.
- [ ] Recording has visible state and working cancel/stop controls.
- [ ] Transcript is editable and never auto-sent.
- [ ] Dates, times, numbers, names, and task titles are easy to correct.
- [ ] Network/transcription errors allow retry or normal typing.
- [ ] Temporary audio is deleted after processing or discard, with cleanup for abandoned uploads.
- [ ] Audio is saved persistently only if the feature supports it and the user explicitly chooses to keep it.
- [ ] Voice-derived task/intention changes follow the same validation/confirmation rules as typed input.
- [ ] Audio/transcripts do not appear in analytics/crash logs.

## 12.5 Privacy and user control

- [ ] User can inspect, edit, and delete saved intentions/preferences/memories.
- [ ] Account deletion removes associated structured records, reminders, push tokens, and retained voice files according to policy.
- [ ] Privacy copy accurately explains external transcription/model processing.
- [ ] No unconsented cross-user training is performed with private content.

---

# 13. Test plan

## 13.1 AI interpretation tests

Create a fixed regression set with expected labels/actions for statements such as:

- “I want to get fit.”
- “Remind me to call my mum tomorrow at 6.”
- “I should probably read more.”
- “I don't want reminders.”
- “Move it to Friday.” (when two possible tasks exist)
- “I'm too tired today.”
- “Remember that I study after work.”
- “Forget my reading intention.”
- “Clear this chat.”
- “Make that a little later.”
- “Create a task for the room project and assign it to me.”
- “I did a little reading today.”

For each sample, test:

- classification correctness;
- required confirmation;
- no unintended record creation;
- correct matching to an existing record;
- tool permission/ownership;
- concise response;
- correct timezone handling;
- correct state after retry.

## 13.2 Notification simulation tests

Use a controllable clock and simulated events. Test:

- quiet-hour boundaries;
- timezone changes and daylight-saving shifts;
- duplicate queue delivery;
- task completion just before send;
- task reschedule just before send;
- repeated dismissal;
- notification permission removed;
- invalid push token;
- conflicting tasks and Radar candidates;
- weekly check-in disabled;
- app reinstall/device token change;
- user clears chat while a reminder is queued.

## 13.3 Voice tests

Run provider comparisons on the same consented recordings. Include short commands, long natural prompts, corrections, names, times, numbers, accents, noisy conditions, and supported language/code-switching scenarios. Store only de-identified test artifacts under a defined retention policy. Do not use production users' private audio as a test set without explicit consent.

## 13.4 Product usability tests

Observe real users doing these tasks without coaching:

- finish onboarding;
- speak their first input;
- correct a transcript;
- create an intention;
- understand what will be saved;
- choose reminder behaviour;
- snooze/stop a reminder;
- clear chat and explain what remains saved.

If users cannot explain the difference between a cleared conversation and a saved intention, improve copy before shipping.

---

# 14. Suggested rollout plan

## Phase 1 — Foundation

- Audit existing AI chat, task, intention, notification, and profile implementations.
- Confirm the current backend/provider/database and reuse existing services.
- Add/verify user AI preferences and explicit intention status fields.
- Implement temporary current-session context and clear-chat deletion semantics.
- Make task/intent action APIs idempotent and validated.
- Add server-side notification event logging and deduplication.

**Exit condition:** chat clearing works correctly and structured records remain independent of it.

## Phase 2 — Onboarding and structured AI actions

- Implement the guided onboarding screens and skip/resume behaviour.
- Add model classification/action schemas and backend validation.
- Handle intention-vs-task ambiguity and explicit confirmation.
- Personalise the first home state from verified onboarding data.
- Add a basic inspection/editing UI for user preferences and intentions.

**Exit condition:** onboarding can create at most the user-confirmed initial record; no automatic unapproved goals/reminders are created.

## Phase 3 — Radar MVP

- Implement event-based candidate generation and one-off task reminders.
- Add intention Radar opt-in, quiet hours, timezone, daily cap, and cooldowns.
- Add Done/Later/Not today/Pause actions and cancellation on state changes.
- Add template copy fallback and a push/in-app delivery path.
- Add a settings screen to control frequency and pause Radar.

**Exit condition:** reminder delivery is deterministic, deduplicated, user-controlled, and tested with a simulated clock.

## Phase 4 — Speech-to-text and voice notes

- Add microphone permission flow and recording UI.
- Implement temporary secure upload and provider adapter.
- Add editable transcript, retry/discard, and language preference.
- Route confirmed transcript to the same AI/action pipeline used for typing.
- Add transcript-to-note/task/intention destination confirmation.
- Add retention cleanup and privacy copy.
- Benchmark at least two transcription candidates before final provider choice when feasible.

**Exit condition:** the app can receive spoken input reliably without auto-sending, leaking transcript data into logs, or retaining audio unexpectedly.

## Phase 5 — Learn from feedback and refine

- Tune cadence based on explicit feedback and outcomes.
- Add optional weekly review and merged Radar digest.
- Improve language/accent handling from consented benchmark data.
- Add on-device transcription evaluation if privacy/offline support justifies it.
- Separate model roles only if production measurements show a useful improvement.

**Exit condition:** improvements are backed by measured activation, completion, correction, opt-out, latency, and retention results—not assumptions.

---

# 15. Product metrics to monitor

Track aggregate behaviour without storing private transcript contents.

**Onboarding**
- completion rate by step;
- skip rate by question;
- time to first useful action;
- percentage of new users who save a task or intention;
- permission acceptance after contextual explanation.

**AI usefulness**
- proposed actions accepted, edited, or rejected;
- clarification rate;
- action failure and duplicate-write rate;
- rate of corrections to mistaken task/intention classification;
- percentage of user requests resolved without a long back-and-forth.

**Radar**
- notification delivery/open/action rates, where available;
- Done, Snooze, Not today, Pause, and dismiss distributions;
- repeated ignore rate;
- opt-out rate;
- duplicate-send rate;
- task reschedule/completion after reminders;
- intention check-ins, pauses, and fulfilled/archived states.

**Speech**
- transcription latency and failure rate;
- user correction rate;
- discard/re-record rate;
- key entity correction rate (dates, numbers, names);
- percentage of dictated inputs that result in a useful next step;
- cost per successfully processed minute.

Avoid interpreting a high notification-open rate as proof of value. Success means users get useful outcomes with acceptable interruption—not merely that the app captures attention.

---

# 16. Open decisions to settle during implementation

These are deliberate decision points; do not block the architecture on premature assumptions.

1. **Current persistence stack:** reuse the existing database and queue. Confirm whether an ephemeral cache already exists before adding one.
2. **Speech provider:** choose only after benchmarking actual Krios recordings, target languages, privacy terms, cost, and latency.
3. **Audio retention:** default to transcript-only; persistent audio attachments must be a visible user choice if supported.
4. **Default Radar cap:** begin conservatively (1–2 proactive pushes/day, hard cap 3, 4-hour spacing) and make it configurable after usability testing.
5. **Notification transport:** use backend push for durable cross-device schedules and local scheduling where it offers a reliable platform-specific benefit.
6. **Existing task/room features:** integrate with the current implementation rather than creating parallel models.
7. **User memory interface:** start with explicit, compact facts and editable preferences. Do not build a giant “AI memory” system before evidence shows it is needed.

---

# 17. Official technical references

The following sources inform the provider/platform options. Verify current versions, retention terms, pricing, supported languages, and platform behaviour before implementation because these can change.

- OpenAI — Speech-to-text workflows and recommended model selection: https://developers.openai.com/api/docs/guides/transcription
- OpenAI — File transcription, formats, and recorded-audio workflow: https://developers.openai.com/api/docs/guides/speech-to-text
- OpenAI — `gpt-transcribe` model details: https://developers.openai.com/api/docs/models/gpt-transcribe
- Google AI for Developers — Gemini transcription, language identification, vocabulary hints, smart/verbatim modes, and transcription configuration: https://ai.google.dev/gemini-api/docs/transcribe
- Anthropic Claude Help — mobile dictation UX (speech becomes editable text before sending; distinct from voice mode): https://support.claude.com/en/articles/10065434-use-dictation-on-claude-mobile
- WhatsApp / Meta — voice message transcription is generated on-device according to WhatsApp's product description: https://blog.whatsapp.com/introducing-voice-message-transcripts
- Expo — `expo-audio` recording/playback APIs and microphone permissions: https://docs.expo.dev/versions/latest/sdk/audio/
- Expo — `expo-notifications` local scheduling, push token, notification handling, and actions: https://docs.expo.dev/versions/latest/sdk/notifications/
- Expo — push notification concepts and platform considerations: https://docs.expo.dev/push-notifications/what-you-need-to-know/

---

# Final implementation principle

Krios should not try to “think” all the time. It should maintain accurate structured state, listen when the user chooses to speak, act on confirmed intent, and surface the right thing at the right moment through a trustworthy notification system.

**The AI provides understanding and language. Structured records provide memory. Backend rules provide reliability. Radar provides timing. The user remains in control.**
