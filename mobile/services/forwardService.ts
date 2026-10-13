/**
 * forwardService — sends one message to several destinations.
 *
 * The picker (ForwardSheet) collects targets and knows nothing about sockets,
 * optimistic rows or retries. All of that lives here, so the three chat screens
 * can each add a "Forward" row without duplicating any sending logic.
 *
 * The server resolves the source message and copies its body, media and label,
 * so only an id crosses the wire. It decides `forwarded` itself: forwarding your
 * own message leaves the flag false, so no label is shown.
 */
import { RoomService } from './roomService';
import messageService from './messageService';
import { LocalDirectMessage } from './sqliteService';

/** WhatsApp caps a single forward at five chats. */
export const MAX_FORWARD_TARGETS = 5;

export type ForwardTarget =
  | { kind: 'room'; id: string; name: string }
  | {
      kind: 'dm';
      id: string;
      username: string;
      avatar: string | null;
    };

export interface ForwardResult {
  target: ForwardTarget;
  ok: boolean;
  error?: string;
}

/**
 * Forwards `sourceId` to each target. Targets are sent sequentially rather than
 * in parallel: each write is an independent HTTP call, and a burst of five would
 * queue behind a slow mobile connection for no gain.
 *
 * Every target is attempted even if an earlier one fails, so one bad room cannot
 * silently swallow the rest of the user's selection.
 */
export async function forwardToTargets(
  forwardId: string,
  targets: ForwardTarget[],
): Promise<ForwardResult[]> {
  const selected = targets.slice(0, MAX_FORWARD_TARGETS);
  const results: ForwardResult[] = [];

  for (const target of selected) {
    try {
      if (target.kind === 'room') {
        await RoomService.sendRoomChat(target.id, '', undefined, undefined, forwardId);
      } else {
        await messageService.sendMessage(
          target.id,
          '',                // body comes from the source, server-side
          target.username,
          target.avatar,
          undefined,         // no reply
          undefined,         // no new attachment
          forwardId,
        );
      }
      results.push({ target, ok: true });
    } catch (err: any) {
      results.push({
        target,
        ok: false,
        error: err?.response?.data?.message || err?.message || 'Could not forward',
      });
    }
  }

  return results;
}

/** Short summary for the toast: "Forwarded to 3 chats" or "1 of 3 failed". */
export function summariseForward(results: ForwardResult[]): {
  message: string;
  failed: number;
} {
  const failed = results.filter(r => !r.ok).length;
  const sent = results.length - failed;

  if (results.length === 0) return { message: 'No chats selected', failed: 0 };
  if (failed === 0) {
    return {
      message: sent === 1 ? 'Forwarded' : `Forwarded to ${sent} chats`,
      failed,
    };
  }
  if (sent === 0) return { message: 'Forwarding failed', failed };
  return { message: `Forwarded to ${sent}, ${failed} failed`, failed };
}

/**
 * Forwarding is only possible once the server has a copy of the message, since the
 * source's body and media are resolved server-side.
 */
/**
 * Forwarding needs a real server id, because the server looks the source up to copy
 * its body and media. Optimistic rows have synthetic ids and would 404.
 *
 * The check is on `synced`/`status`, NOT on `local_id`: `local_id` is deliberately
 * retained on a row after it syncs, so testing it hid Forward on every DM. An
 * unsynced or failed message is the only genuinely unforwardable state.
 */
export function canForward(message: {
  id: string;
  local_id?: string | null;
  synced?: number | null;
  status?: string;
}): boolean {
  if (!message.id) return false;
  if (message.synced === 0) return false;
  if (message.status === 'sending' || message.status === 'failed') return false;
  // Defensive: a row still on its optimistic id has not been reconciled yet.
  return !message.id.startsWith('local');
}

/** Narrow helper so callers do not have to remember the DM return shape. */
export type ForwardedDirectMessage = LocalDirectMessage;