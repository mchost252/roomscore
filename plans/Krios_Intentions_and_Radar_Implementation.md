# Krios --- Intentions & Radar

## Personal AI UX / Product Implementation Specification

> **Purpose:** Define exactly what Intentions and Radar are, how they
> differ from Tasks, how Krios AI should manage them, how reminders
> should work, and what should be built now versus later.

------------------------------------------------------------------------

## 1. Product Idea

Krios should not only help users manage tasks.

It should help users stay connected to the things they genuinely care
about --- especially the things they think about, postpone, forget, or
struggle to turn into consistent action.

Two systems are introduced:

1.  **Intentions** --- the bigger things the user wants to become,
    build, maintain, or do over time.
2.  **Radar** --- the things currently occupying the user's mental space
    that Krios should keep alive and bring back at the right moments.

The existing **Task** system remains the execution layer.

### The relationship

``` text
INTENTION
What I genuinely want in my life
        ↓
RADAR
What needs to stay in my awareness right now
        ↓
TASK
A concrete action I can complete
```

These layers are connected, but they are not interchangeable.

------------------------------------------------------------------------

# 2. Intentions

## What an Intention is

An Intention represents something the user genuinely wants to pursue
over a longer period.

It can be:

-   a lifestyle change
-   a personal goal
-   a skill
-   a relationship priority
-   a creative ambition
-   a health/fitness direction
-   a professional direction
-   a habit the user wants to develop
-   a way they want to live

Examples:

-   Exercise more
-   Learn After Effects
-   Read consistently
-   Build my portfolio
-   Spend more time with family
-   Become better at communicating
-   Save more money
-   Keep my room organized
-   Make more time for creativity

An Intention does **not** need:

-   a deadline
-   a due date
-   a task list
-   a completion percentage
-   a daily schedule

An Intention can exist for weeks, months, or years.

## Core principle

> **Intentions describe direction, not deadlines.**

The user should never feel like they have "failed" because an Intention
was not completed today.

------------------------------------------------------------------------

# 3. Radar

## What Radar is

Radar is Krios' short-to-medium-term awareness layer.

It captures things the user currently has in their head and helps
prevent them from disappearing into the rest of the day.

Examples:

-   Finish that banner
-   Call John
-   Sort those files
-   Start portfolio
-   Look into that idea
-   Buy the materials
-   Reply to that message
-   Research the course
-   Go for a walk

Radar items are more immediate than Intentions.

They may eventually:

-   become Tasks
-   be attached to an Intention
-   disappear because they are no longer relevant
-   be snoozed
-   be completed
-   be converted into a recurring/lifestyle pattern

## Core principle

> **Radar is not another task list. It is an awareness system.**

The important difference is that Radar exists because people forget
things, not because every thought needs to become a task.

------------------------------------------------------------------------

# 4. Tasks

Tasks remain the execution layer.

A Task should represent something concrete enough to act on.

Examples:

-   Walk for 20 minutes
-   Send the invoice
-   Finish page 3 of the proposal
-   Study After Effects for 30 minutes
-   Call John at 6 PM

Tasks can have:

-   due dates
-   reminders
-   status
-   priority
-   completion
-   room/project association
-   progress
-   discussions

Do not replace the existing Task system with Intentions or Radar.

Instead:

``` text
Intention → Radar → Task
```

is an optional progression.

A user can enter at any layer.

------------------------------------------------------------------------

# 5. Why Krios Needs Both

A normal task app assumes:

> "If it matters, make a task."

That is not always true.

A person may know:

> "I really need to exercise more."

That does not necessarily mean they want:

> "Exercise --- due today at 6:00 PM."

The second version can create unnecessary pressure.

Instead:

``` text
Intention:
Exercise more

Radar:
Get some movement in today

Task:
20-minute walk
```

Krios can help the user move from vague awareness to concrete action
only when appropriate.

------------------------------------------------------------------------

# 6. AI's Role

The AI is the most important part of this system.

The user should not have to understand the architecture.

They should simply talk naturally.

Examples:

> "I feel like I'm not exercising enough."

AI should understand that this may be an **Intention**, not immediately
create a Task.

Possible response:

> "Sounds like exercise is something you want to make more consistent.
> Want me to keep that as an intention and help you stay connected to
> it?"

If the user says:

> "I need to remember to take a walk today."

That is more likely a **Radar** item.

If the user says:

> "Remind me to walk at 6."

That is clearly a **Task/reminder**.

------------------------------------------------------------------------

# 7. AI Classification Logic

The AI should classify user statements using context.

### Intentions

Look for:

-   "I want to..."
-   "I need to become..."
-   "I should start..."
-   "I want to get better at..."
-   "I wish I was more..."
-   "I want to make this part of my life..."
-   recurring lifestyle concerns
-   long-term ambitions

### Radar

Look for:

-   "I need to remember..."
-   "I keep forgetting..."
-   "I should probably..."
-   "I need to get around to..."
-   "I have this thing on my mind..."
-   temporary unresolved thoughts
-   things that need attention soon but do not yet deserve a formal task

### Tasks

Look for:

-   clear action
-   concrete outcome
-   deadline/time
-   explicit request to schedule/remind
-   something that can clearly be marked complete

------------------------------------------------------------------------

# 8. Never Force a Classification

The AI should be allowed to ask one short clarification question when
confidence is low.

Example:

> "Do you want me to keep this as something you're working toward, or
> remind you about it today?"

Options:

-   **Keep as intention**
-   **Put on Radar**
-   **Make it a task**

Avoid long questionnaires.

The UX should feel conversational.

------------------------------------------------------------------------

# 9. Intention Data Model

Suggested structure:

``` ts
type Intention = {
  id: string
  userId: string

  title: string
  description?: string

  category?: string

  status:
    | "active"
    | "paused"
    | "archived"

  createdAt: string
  updatedAt: string

  lastReviewedAt?: string

  source:
    | "user"
    | "ai"

  confidence?: number

  linkedRadarIds?: string[]
  linkedTaskIds?: string[]
}
```

Do not make the data model unnecessarily complicated initially.

The most important fields are:

-   title
-   status
-   createdAt
-   updatedAt
-   userId

Everything else can evolve.

------------------------------------------------------------------------

# 10. Radar Data Model

Suggested structure:

``` ts
type RadarItem = {
  id: string
  userId: string

  title: string
  note?: string

  status:
    | "active"
    | "snoozed"
    | "completed"
    | "dismissed"

  createdAt: string
  updatedAt: string

  remindAfter?: string
  lastSurfacedAt?: string

  source:
    | "user"
    | "ai"

  intentionId?: string
  taskId?: string

  importance?: "low" | "normal" | "high"
}
```

Again, start small.

Radar should not become another giant database of task metadata.

------------------------------------------------------------------------

# 11. Reminder Philosophy

This is one of the most important parts.

Krios should **not** simply send:

> "Reminder: Exercise."

every few hours.

That becomes notification spam.

Instead, Krios should maintain awareness without becoming annoying.

### The system should consider:

-   when the user created the Radar item
-   how long it has been since it was surfaced
-   whether the user has already interacted with it
-   time of day
-   current activity/context where available
-   whether the user has dismissed/snoozed it
-   whether similar reminders were recently shown
-   whether the item is still relevant
-   whether it has become a Task

------------------------------------------------------------------------

# 12. Reminder Rhythm

The user's original problem is that a six-hour gap can be too long.

Therefore Radar should use a **soft awareness rhythm**, not a fixed
"every X hours" notification schedule.

Example:

``` text
10:00
User adds:
"I should exercise more."

Krios:
Creates/updates Intention.

11:30
Soft Radar surface:
"Movement is still on your radar."

13:30
No notification if user is clearly busy.

15:30
Possible gentle nudge:
"Still want to get some movement in today?"

17:30
If appropriate:
"There's still time for a small win."

20:00
If nothing happened:
No guilt.
Do not say "You failed."
```

The exact timing should be adaptive.

The product principle matters more than a fixed interval:

> **Stay present without becoming pressure.**

------------------------------------------------------------------------

# 13. Notification Language

Notifications should sound like Krios helping the user remember what
**they already said they wanted**.

Good:

> "You said you wanted to get some movement in today."

> "Still thinking about that portfolio?"

> "That After Effects intention is still on your Radar."

> "You wanted to make time for this today."

Avoid:

> "You haven't completed your task."

> "You're falling behind."

> "You failed to complete this."

> "You are 0% productive."

Krios should not create guilt as a motivation system.

------------------------------------------------------------------------

# 14. Radar Surfacing

Radar should appear in multiple places, but subtly.

Possible surfaces:

### AI conversation

Example:

> **Still on your Radar**
>
> Exercise more\
> Finish the banner\
> Call John

### Home

A small section:

**On your Radar**

-   Finish banner
-   Go for a walk
-   Review portfolio

### Notification

Only when appropriate.

### Intention detail

Show related Radar items.

Do not turn every surface into a giant dashboard.

------------------------------------------------------------------------

# 15. Intention Detail Screen

Suggested structure:

``` text
← Intention

Exercise more

Make movement a normal part
of my week.

ACTIVE

────────────

Recently

• Walked 20 min
• Gym session
• Took a short evening walk

────────────

On your Radar

Get some movement in today

────────────

Krios AI

"You're becoming more consistent
with this."
```

The screen should feel reflective rather than like a project-management
board.

------------------------------------------------------------------------

# 16. Radar Detail

Radar should be extremely lightweight.

Example:

``` text
Finish portfolio

On your Radar

Added today

[Make it a Task]
[Snooze]
[Done]
```

If linked to an Intention:

``` text
Related intention
Build my portfolio
```

No unnecessary metadata.

------------------------------------------------------------------------

# 17. Converting Radar → Task

The user should be able to say:

> "Okay, make that a task."

Then Krios creates a normal Task.

Example:

``` text
Radar
"Research After Effects courses"

        ↓

Task
"Research After Effects courses"
Today
```

AI can suggest a reasonable time, but should not silently invent
important deadlines.

------------------------------------------------------------------------

# 18. Converting Radar → Intention

Sometimes a Radar item reveals something bigger.

Example:

User repeatedly says:

-   "I need to exercise."
-   "I forgot to exercise."
-   "I should start walking."
-   "I really want to get healthier."

AI may eventually notice a pattern and ask:

> "You've mentioned wanting to move more several times. Do you want to
> turn that into an Intention?"

This should be a suggestion, not an automatic conversion.

------------------------------------------------------------------------

# 19. Intention → Radar

Intentions can generate Radar prompts.

Example:

``` text
Intention:
Learn After Effects

        ↓

Radar:
Spend 20 minutes learning today
```

But the AI should not generate a Radar item every day automatically.

It should consider:

-   recent activity
-   user's behavior
-   previous responses
-   whether the user is already overloaded
-   whether the intention needs attention

------------------------------------------------------------------------

# 20. AI Memory

Krios AI should remember:

-   active Intentions
-   active Radar items
-   completed related Tasks
-   user reactions to reminders
-   snoozed items
-   dismissed items
-   recent progress

This allows the AI to speak with continuity.

Instead of:

> "What are you working on?"

it can say:

> "You were working on your portfolio yesterday. Want to pick that back
> up?"

------------------------------------------------------------------------

# 21. AI Should Recognize Progress Without Requiring Completion

This is critical.

Someone may have an Intention for months.

Progress can be:

-   one session
-   one small action
-   a conversation
-   research
-   a completed Task
-   returning after a break

The AI should recognize meaningful movement.

Example:

> "You didn't finish the portfolio today, but you spent 25 minutes
> working on it. That's progress."

Do not create fake numerical progress unless there is a real basis for
calculating it.

------------------------------------------------------------------------

# 22. Avoid XP-Driven Behavior

Intentions and Radar should not depend on XP.

Do not introduce:

``` text
+12 XP
+20 XP
Level up
```

unless Krios later develops a clearly defined progression/ranking
system.

The purpose here is **self-direction**, not gamification.

Achievements/Trophies can remain a separate system.

------------------------------------------------------------------------

# 23. Home Screen Integration

Do not redesign the entire Home screen immediately.

Initially introduce a small section:

``` text
On your Radar

Finish the banner
Get some movement in
Review portfolio
```

and optionally:

``` text
Your Intentions

Exercise more
Learn After Effects
Build my portfolio
```

Keep this lightweight.

Later, Krios AI can become responsible for dynamically deciding which
information deserves space on Home.

------------------------------------------------------------------------

# 24. AI Conversation Entry Points

Users should be able to naturally say things such as:

### Intention

> "I want to get better at design."

AI:

> "Let's keep that as an intention."

### Radar

> "I keep forgetting to send that file."

AI:

> "I'll keep it on your Radar."

### Task

> "Remind me to send it at 5."

AI:

> "Done. I'll remind you at 5."

### Mixed

> "I want to exercise more, but I keep forgetting to do it."

AI:

> "Let's keep exercise as an intention. I'll also put a small movement
> reminder on your Radar for today."

------------------------------------------------------------------------

# 25. User Control

The user must always be able to:

-   remove an Intention
-   pause an Intention
-   archive an Intention
-   dismiss Radar
-   snooze Radar
-   convert Radar to Task
-   connect Radar to an Intention
-   disconnect a Radar item
-   tell AI to stop reminding them

Important command:

> "Stop reminding me about this."

The AI must respect it.

------------------------------------------------------------------------

# 26. Anti-Pressure Rules

Krios should never make the user feel monitored.

Avoid:

-   streak pressure
-   guilt language
-   excessive notifications
-   "you should have..."
-   "you failed..."
-   fake productivity scores
-   forced daily check-ins
-   mandatory task conversion

The product should communicate:

> "You told me this matters to you. I'm helping you remember."

Not:

> "You haven't done what you're supposed to do."

------------------------------------------------------------------------

# 27. Notification Safety Valve

Implement notification controls from the beginning.

Possible settings:

``` text
Radar reminders

○ Gentle
○ Balanced
○ Minimal
○ Off
```

And:

``` text
Quiet hours
[ 10:00 PM — 7:00 AM ]
```

The system should also have an internal cooldown to prevent repeated
notifications for the same item.

------------------------------------------------------------------------

# 28. AI Decision Pipeline

When the user sends a message, conceptually process it like this:

``` text
USER MESSAGE
     ↓
Understand intent
     ↓
Is this:
 ┌───────────────┐
 │ Intention     │
 │ Radar         │
 │ Task          │
 │ Conversation  │
 └───────────────┘
     ↓
Check existing records
     ↓
Does something similar already exist?
     ↓
Update instead of duplicate
     ↓
Decide whether user confirmation is needed
     ↓
Save
     ↓
Schedule/surface if appropriate
```

------------------------------------------------------------------------

# 29. Duplicate Prevention

This is important.

If the user says:

> "I really want to exercise more."

then later:

> "I need to start exercising."

Krios should not create two Intentions.

The AI should recognize that both probably refer to:

**Exercise more**

Similarly, Radar should avoid duplicate entries like:

-   "Finish banner"
-   "Finish the banner"
-   "Complete banner"

------------------------------------------------------------------------

# 30. Confidence-Based AI Behavior

Use confidence internally.

### High confidence

Act directly.

Example:

> "Put 'call John' on my Radar."

→ Create Radar.

### Medium confidence

Ask a short question.

> "Should I keep this as an intention or put it on your Radar?"

### Low confidence

Do not create anything.

Continue the conversation normally.

------------------------------------------------------------------------

# 31. Backend Architecture

Suggested services:

``` text
AI Service
   │
   ├── Intention classifier
   ├── Radar classifier
   ├── Task classifier
   ├── Duplicate detector
   └── Context/memory layer
          │
          ↓
Personal Context Service
          │
     ┌────┼────┐
     ↓    ↓    ↓
Intentions Radar Tasks
     │    │    │
     └────┼────┘
          ↓
Reminder Engine
          ↓
Notifications
```

Keep these systems modular.

Do not bury all logic inside the AI prompt.

------------------------------------------------------------------------

# 32. Server-Side Truth

The server/database should remain the source of truth.

The AI should not be the database.

AI can:

-   interpret
-   classify
-   suggest
-   summarize
-   personalize

The backend should:

-   store
-   update
-   schedule
-   enforce state
-   prevent duplicates
-   record history

------------------------------------------------------------------------

# 33. Event Examples

Useful events:

``` text
INTENTION_CREATED
INTENTION_UPDATED
INTENTION_PAUSED
INTENTION_ARCHIVED

RADAR_CREATED
RADAR_SURFACED
RADAR_SNOOZED
RADAR_COMPLETED
RADAR_DISMISSED
RADAR_CONVERTED_TO_TASK

TASK_CREATED
TASK_COMPLETED
```

These events will later help analytics and AI context.

------------------------------------------------------------------------

# 34. MVP

Build only this first:

## Intentions

-   Create through AI
-   View active intentions
-   Edit
-   Pause
-   Archive
-   Link Radar/Tasks

## Radar

-   Create through AI
-   View active items
-   Snooze
-   Dismiss
-   Complete
-   Convert to Task
-   Link to Intention

## AI

-   Classify messages
-   Detect duplicates
-   Ask clarification when necessary
-   Surface relevant context
-   Suggest conversions

## Notifications

-   Basic reminder scheduling
-   Cooldown
-   Quiet hours
-   User control

That is enough for V1.

------------------------------------------------------------------------

# 35. Do NOT Build Yet

Avoid overbuilding:

-   complex life scoring
-   AI personality systems
-   mood tracking
-   huge analytics dashboards
-   complicated habit engines
-   automatic life plans
-   aggressive daily coaching
-   XP attached to every action
-   dozens of notification types
-   complicated dependency graphs
-   automatic long-term goal decomposition

These can come later if real usage proves they are needed.

------------------------------------------------------------------------

# 36. Example Full User Journey

### Step 1

User tells Krios:

> "I feel like I'm not exercising enough."

AI identifies a possible long-term concern.

Krios:

> "Sounds like exercise is something you want to make more consistent.
> Want me to keep that as an intention?"

User:

> "Yeah."

### Step 2

Later:

> "I should probably walk today."

AI:

> "I'll keep that on your Radar."

### Step 3

A few hours later, at an appropriate moment:

> "You wanted to get some movement in today."

User:

> "Yeah, I'll walk now."

### Step 4

User completes a 20-minute walk.

Krios records the activity.

### Step 5

Later:

> "You've started making some movement around that intention."

No fake score. No guilt. No pressure.

Just continuity.

------------------------------------------------------------------------

# 37. The Product Philosophy

The entire feature should be built around this idea:

> **Krios remembers what you care about, not just what you have to do.**

Tasks answer:

> **"What do I need to do?"**

Radar answers:

> **"What shouldn't disappear from my mind?"**

Intentions answer:

> **"What am I trying to make part of my life?"**

And Krios AI connects them.

``` text
             INTENTIONS
          What matters long-term
                  ↓
                RADAR
       What needs your awareness
                  ↓
                TASKS
        What you can act on now
                  ↓
               ACTION
                  ↓
              PROGRESS
                  ↓
          INTENTION CONTINUES
```

The goal is not to make Krios another productivity app that gives users
more things to manage.

The goal is to make Krios a **quiet personal companion that helps users
stay connected to what they already know matters to them.**
