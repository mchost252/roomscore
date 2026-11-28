jest.mock('../services/cloudinaryService', () => ({
  uploadImage: jest.fn().mockResolvedValue('https://cdn.example.com/card.png'),
}));

const { uploadImage } = require('../services/cloudinaryService');
const {
  createNotificationImage,
  renderNotificationImage,
} = require('../services/notificationImageService');

jest.setTimeout(15000);

describe('notification image rendering', () => {
  beforeEach(() => jest.clearAllMocks());

  test.each([
    { type: 'streak-risk', name: 'Ari', streak: 12 },
    { type: 'milestone', name: 'Ari', streak: 30 },
    { type: 'recap', name: 'Ari', completed: 8, total: 10 },
  ])('renders $type as a PNG', async input => {
    const image = await renderNotificationImage(input);

    expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(image.length).toBeGreaterThan(10000);
  });

  test('uploads a deterministic PNG asset', async () => {
    await expect(createNotificationImage({
      type: 'milestone',
      name: 'Ari',
      streak: 30,
    })).resolves.toBe('https://cdn.example.com/card.png');

    expect(uploadImage).toHaveBeenCalledWith(
      expect.any(Buffer),
      'krios/notifications',
      expect.objectContaining({
        mimeType: 'image/png',
        overwrite: true,
        publicId: expect.stringMatching(/^milestone-[a-f0-9]{20}$/),
      }),
    );
  });

  test('rejects unsupported card types', async () => {
    await expect(renderNotificationImage({ type: 'unknown' }))
      .rejects.toThrow('Unsupported notification image type');
  });
});
