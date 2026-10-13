import React, { useEffect } from 'react';
import api from '../services/api';
import messageService from '../services/messageService';
import {
  configurePendingMedia,
  flushPendingMedia,
  resumePendingMediaForConversation,
  startPendingMediaWatch,
} from '../services/pendingMediaQueue';
import syncEngine from '../services/syncEngine';
import {
  uploadImage as uploadImageToCloudinary,
  uploadDocument as uploadDocumentToCloudinary,
} from '../services/cloudinaryService';

/**
 * Wires the offline attachment queue to the real upload + send services.
 *
 * Mounted once at the root so a queued attachment can finish sending even after
 * the user has navigated away from the chat it belonged to.
 */
export default function PendingMediaBridge() {
  useEffect(() => {
    configurePendingMedia({
      upload: (fileUri, folder, mediaType, mediaName) =>
        mediaType === 'image'
          ? uploadImageToCloudinary(fileUri, folder)
          : uploadDocumentToCloudinary(fileUri, folder, mediaName),

      send: async (entry, mediaUrl) => {
        const attachment = {
          mediaUrl,
          mediaType: entry.mediaType,
          mediaName: entry.mediaName,
          mediaSize: entry.mediaSize,
        };

        if (entry.kind === 'dm') {
          await messageService.sendMessage(
            entry.conversationId,
            entry.caption,
            '',            // friendUsername: unknown after a restart
            null,
            entry.replyToId ? { id: entry.replyToId, text: '' } : undefined,
            attachment,
          );
          return;
        }

        await api.post(`/rooms/${entry.conversationId}/chat`, {
          message: entry.caption,
          ...(entry.replyToId ? { replyToId: entry.replyToId } : {}),
          mediaUrl,
          mediaType: entry.mediaType,
          ...(entry.mediaName ? { mediaName: entry.mediaName } : {}),
          ...(typeof entry.mediaSize === 'number' ? { mediaSize: entry.mediaSize } : {}),
        });
      },
    });

    startPendingMediaWatch();
    // The api layer owns its own reconnect detection; this covers the case where
    // the app is already online when the queue was written.
    void flushPendingMedia();
    const unsubscribeRoomLock = syncEngine.on(
      'room:chatLockChanged',
      (event: { roomId?: string; locked?: boolean }) => {
        if (event?.roomId && event.locked === false) {
          void resumePendingMediaForConversation(event.roomId);
        }
      },
    );
    return unsubscribeRoomLock;
  }, []);

  return null;
}
