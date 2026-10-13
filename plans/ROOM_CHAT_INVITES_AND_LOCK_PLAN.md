# Room Chat Invites and Posting Controls

## Status

Planned. The room-chat header and attachment-sharing interaction are being handled separately. No room-membership or message-posting policy has been changed yet.

## Goals

- Let eligible room members invite people who are already their Krios friends.
- Let the owner decide whether inviting is restricted to the owner/admins or open to all active members.
- Let the owner or an admin temporarily restrict room-chat posting without removing members or hiding conversation history.
- Make invitation and posting-policy changes visible, realtime, and enforced by the backend as well as the mobile UI.

## Decisions

- New rooms default to **Owner and admins can invite**. Only the owner can change this policy; admins can invite only while the selected policy allows them.
- Invitations are requests, not silent membership additions. The recipient must accept, and existing active/pending membership, room capacity, room status, and friendship are checked server-side.
- A room chat lock means **members cannot post; the owner and admins can still post**. Existing messages remain readable.
- Only the owner or an admin can enable or disable the chat lock. While locked, regular members see a persistent, Krios-styled notice in place of the composer; authorized admins retain the composer and see the lock state.
- Every policy transition creates a room system message and updates active clients. Notifications respect each recipient's room notification preferences.

## Implementation plan

1. **Data and authorization**
   - Add room settings for invite policy and chat-lock state, with safe defaults for existing rooms.
   - Add an owner-only invite-policy update endpoint and an owner/admin chat-lock endpoint.
   - Enforce invite eligibility, friendship, active membership, capacity, and duplicate/pending invite checks in the backend.
   - Enforce the posting lock in the room-message endpoint; UI hiding alone is not authorization.

2. **Friend invitation flow**
   - Add an “Add friends” entry point in room info and the room menu for eligible users.
   - Show only the inviter's accepted friends, with existing members/invitations disabled and clearly labeled.
   - Send an invitation notification and show pending/accepted/declined feedback; update room membership only after acceptance.
   - Provide the owner a room-info setting to choose between owner/admin invites and all-active-member invites.

3. **Room chat lock flow**
   - Add an owner/admin room-info control to lock or unlock member posting, with a confirmation before locking.
   - Persist and broadcast the lock state; insert a system event identifying who changed it.
   - Replace the regular member's composer with an accessible notice explaining that only admins can post while chat is locked.
   - Keep an explicit server error path for stale/offline clients attempting to send during a lock, then refresh the lock state.

4. **Verification**
   - Test owner, admin, and regular-member authorization for both settings.
   - Test friend-only invitations, duplicate/pending invitations, capacity limits, and acceptance/decline.
   - Test lock state propagation across clients, locked sends via stale clients, admin posting while locked, and unlock recovery.
   - Verify system messages/notifications are not duplicated and respect mute/preferences.

## Acceptance criteria

- A non-friend cannot be invited through the friend-invite flow, and a user cannot be added without accepting.
- A regular member cannot change invite policy or lock state, even by calling the API directly.
- Disallowed room members cannot post while chat is locked, including from an offline queue that syncs after the lock.
- All active clients promptly show the same lock state and system event; only regular members lose the composer.
- Existing room memberships and unlocked rooms continue to work with the default settings.
