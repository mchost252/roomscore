function replyKind(message) {
  if (['task', 'poll', 'focus', 'thanks', 'streak'].includes(message?.kind)) return message.kind;
  if (message?.mediaType === 'image') return 'image';
  if (message?.mediaType === 'audio') return 'voice';
  if (message?.mediaType === 'file' || message?.mediaType === 'video') return 'doc';
  if (message?.habitShare) return 'streak';
  return 'text';
}

function buildReplySnapshot(message, sender) {
  if (!message) return null;
  const kind = replyKind(message);
  const cardText = kind === 'task'
    ? `Task: ${message.payload?.title || 'Task'}`
    : kind === 'focus'
      ? 'Focus sprint'
      : kind === 'thanks'
        ? 'Thanks'
        : null;
  return {
    text: cardText || (typeof message.content === 'string' && message.content.trim()
      ? message.content.trim().slice(0, 70)
      : null),
    mediaType: message.mediaType || null,
    mediaName: message.mediaName || null,
    senderId: sender?.id || null,
    senderName: sender?.name || 'Member',
    kind,
    thumb: message.mediaType === 'image' ? message.mediaUrl || null : null,
  };
}

module.exports = { buildReplySnapshot, replyKind };
