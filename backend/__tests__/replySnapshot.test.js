const { buildReplySnapshot, replyKind } = require('../utils/replySnapshot');

describe('reply snapshots', () => {
  test('keeps a bounded text snapshot and sender identity', () => {
    const snapshot = buildReplySnapshot({ content: 'x'.repeat(90) }, { id: 'user-1', name: 'Emma' });

    expect(snapshot).toEqual(expect.objectContaining({
      senderId: 'user-1',
      senderName: 'Emma',
      kind: 'text',
    }));
    expect(snapshot.text).toHaveLength(70);
  });

  test('stores an image thumbnail even when the body is empty', () => {
    const snapshot = buildReplySnapshot({
      content: '',
      mediaType: 'image',
      mediaUrl: 'https://cdn.example.com/photo.jpg',
      mediaName: 'photo.jpg',
    }, { id: 'user-2', name: 'Ari' });

    expect(snapshot).toEqual(expect.objectContaining({
      text: null,
      kind: 'image',
      thumb: 'https://cdn.example.com/photo.jpg',
    }));
  });

  test('normalizes voice and document kinds', () => {
    expect(replyKind({ mediaType: 'audio' })).toBe('voice');
    expect(replyKind({ mediaType: 'file' })).toBe('doc');
  });

  test('uses a meaningful card snippet', () => {
    expect(buildReplySnapshot({
      content: '',
      kind: 'task',
      payload: { title: 'Edit the reel' },
    }, { id: 'user-1', name: 'Emma' }).text).toBe('Task: Edit the reel');
  });
});
