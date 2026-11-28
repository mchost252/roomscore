jest.mock('../config/database', () => ({
  prisma: {
    user: {
      findMany: jest.fn(),
    },
  },
}));

const { prisma } = require('../config/database');
const usersRouter = require('../routes/users');

function getSuggestionHandler() {
  const layer = usersRouter.stack.find(entry => entry.route?.path === '/username-suggestions');
  return layer.route.stack[0].handle;
}

function createResponse() {
  return {
    json: jest.fn(),
  };
}

describe('username suggestions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns only available, valid suggestions derived from the display name', async () => {
    prisma.user.findMany.mockResolvedValue([
      { username: 'jane_doe' },
      { username: 'jane_doe_01' },
    ]);
    const request = { query: { name: 'Jane Doe' } };
    const response = createResponse();
    const next = jest.fn();

    await getSuggestionHandler()(request, response, next);

    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: {
        username: {
          in: expect.arrayContaining(['jane_doe', 'janedoe', 'jane_doe_01']),
        },
      },
      select: { username: true },
    });
    const { suggestions } = response.json.mock.calls[0][0];
    expect(suggestions).toEqual(['janedoe', 'jane_doe_krios', 'jane_doe_02', 'jane_doe_03']);
    expect(suggestions.every(username => /^[a-z0-9_]{3,20}$/.test(username))).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });

  test('normalizes accented names and limits the number of suggestions', async () => {
    prisma.user.findMany.mockResolvedValue([]);
    const request = { query: { name: 'José Álvarez' } };
    const response = createResponse();

    await getSuggestionHandler()(request, response, jest.fn());

    const query = prisma.user.findMany.mock.calls[0][0];
    expect(query.where.username.in).toContain('jose_alvarez');
    expect(response.json.mock.calls[0][0].suggestions).toHaveLength(4);
  });

  test('forwards database failures to the error middleware', async () => {
    const error = new Error('database unavailable');
    prisma.user.findMany.mockRejectedValue(error);
    const next = jest.fn();

    await getSuggestionHandler()({ query: { name: 'Jane Doe' } }, createResponse(), next);

    expect(next).toHaveBeenCalledWith(error);
  });
});
