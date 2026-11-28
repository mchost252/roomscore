const { sendDirectMessageSchema, sendMessageSchema } = require('../middleware/validation');
const { parseJsonField, serializeJsonField } = require('../utils/jsonField');

describe('chat card validation', () => {
  test.each([
    ['task', { title: 'Edit the reel' }],
    ['focus', { minutes: 25, title: 'Focus sprint' }],
    ['thanks', { message: 'For keeping me on track' }],
  ])('accepts a %s card without text', (kind, payload) => {
    const { error, value } = sendMessageSchema.validate({ message: '', kind, payload });
    expect(error).toBeUndefined();
    expect(value.kind).toBe(kind);
  });

  test('rejects unsupported poll/streak cards in the beta scope', () => {
    expect(sendMessageSchema.validate({ message: '', kind: 'poll', payload: {} }).error).toBeDefined();
    expect(sendMessageSchema.validate({ message: '', kind: 'streak', payload: {} }).error).toBeDefined();
  });

  test('preserves direct reply and scheduling fields while validating the body', () => {
    const scheduledFor = new Date(Date.now() + 60_000).toISOString();
    const { error, value } = sendDirectMessageSchema.validate({
      message: 'Later',
      replyTo: 'message-1',
      scheduledFor,
    }, { stripUnknown: true });

    expect(error).toBeUndefined();
    expect(value.replyTo).toBe('message-1');
    expect(value.scheduledFor).toEqual(expect.any(Date));
  });

  test('rejects oversized direct text and non-Cloudinary attachment URLs', () => {
    expect(sendDirectMessageSchema.validate({ message: 'x'.repeat(2001) }).error).toBeDefined();
    expect(sendDirectMessageSchema.validate({
      message: '',
      mediaUrl: 'https://example.com/file.jpg',
      mediaType: 'image',
    }).error).toBeDefined();
  });

  test('round-trips structured chat fields through SQLite text columns', () => {
    const payload = { title: 'Ship beta', nested: { done: false } };
    const cell = serializeJsonField(payload, true);

    expect(cell).toBe(JSON.stringify(payload));
    expect(serializeJsonField(cell, true)).toBe(cell);
    expect(parseJsonField(cell)).toEqual(payload);
    expect(serializeJsonField(payload, false)).toEqual(payload);
  });
});
