jest.mock('../config/database', () => ({
  prisma: {
    roomTask: {
      create: jest.fn(),
    },
  },
}));

const { prisma } = require('../config/database');
const internalRouter = require('../routes/internal');

function getRouteStack(path) {
  const layer = internalRouter.stack.find(entry => entry.route?.path === path);
  return layer.route.stack.map(entry => entry.handle);
}

function createResponse() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
}

describe('internal task deployment security', () => {
  const originalSecret = process.env.INTERNAL_SECRET;

  afterEach(() => {
    jest.clearAllMocks();
    if (originalSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = originalSecret;
  });

  test('fails closed when the internal secret is not configured', () => {
    delete process.env.INTERNAL_SECRET;
    const response = createResponse();
    const next = jest.fn();

    getRouteStack('/tasks/deploy')[0]({ headers: {} }, response, next);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects a missing or incorrect secret when configured', () => {
    process.env.INTERNAL_SECRET = 'configured-secret';
    const response = createResponse();
    const next = jest.fn();

    getRouteStack('/tasks/deploy')[0]({ headers: {} }, response, next);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('validates the deployment payload before writing', async () => {
    process.env.INTERNAL_SECRET = 'configured-secret';
    const route = getRouteStack('/tasks/deploy');
    const request = {
      headers: { 'x-internal-secret': 'configured-secret' },
      body: { roomId: 'room-1', userId: 'user-1', title: '' },
    };
    const response = createResponse();
    const next = jest.fn();

    route[0](request, response, () => route[1](request, response, next));
    await Promise.resolve();

    expect(response.status).toHaveBeenCalledWith(400);
    expect(prisma.roomTask.create).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});
