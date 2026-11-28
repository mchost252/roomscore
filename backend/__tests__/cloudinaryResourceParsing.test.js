process.env.CLOUDINARY_CLOUD_NAME = 'demo';
process.env.CLOUDINARY_API_KEY = 'demo-key';
process.env.CLOUDINARY_API_SECRET = 'demo-secret';

const https = require('https');
const cloudinaryService = require('../services/cloudinaryService');

describe('cloudinary resource handling', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  test('extracts public IDs from image, raw, and video Cloudinary URLs', () => {
    expect(
      cloudinaryService.extractPublicId(
        'https://res.cloudinary.com/demo/image/upload/v1710000000/profile/avatar.png',
      ),
    ).toBe('profile/avatar');

    expect(
      cloudinaryService.extractPublicId(
        'https://res.cloudinary.com/demo/raw/upload/v1710000000/room/files/report.pdf',
      ),
    ).toBe('room/files/report.pdf');

    expect(
      cloudinaryService.extractPublicId(
        'https://res.cloudinary.com/demo/video/upload/v1710000000/room/clip.mp4',
      ),
    ).toBe('room/clip');
  });

  test('uses the correct Cloudinary destroy endpoint for raw assets', async () => {
    const requestSpy = jest.spyOn(https, 'request').mockImplementation((options, callback) => {
      const res = {
        statusCode: 200,
        on: jest.fn((event, handler) => {
          if (event === 'data') {
            handler(Buffer.from(JSON.stringify({ result: 'ok' })));
          }
          if (event === 'end') {
            handler();
          }
        }),
      };

      callback(res);

      return {
        on: jest.fn(),
        write: jest.fn(),
        end: jest.fn(),
      };
    });

    await cloudinaryService.deleteImage('room/files/report.pdf', 'raw');

    expect(requestSpy).toHaveBeenCalled();
    const requestOptions = requestSpy.mock.calls[0][0];
    expect(requestOptions.path).toContain('/v1_1/demo/raw/destroy');
    expect(requestOptions.headers['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(requestSpy.mock.results[0].value.write).toHaveBeenCalledWith(
      expect.stringContaining('public_id=room%2Ffiles%2Freport.pdf'),
    );
  });
});
