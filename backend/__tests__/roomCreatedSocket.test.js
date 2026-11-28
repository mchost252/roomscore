const mockPrisma = {
  room: { create: jest.fn(), update: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
  roomMember: { findMany: jest.fn(), create: jest.fn() },
  roomRetentionChange: { count: jest.fn().mockResolvedValue(0), create: jest.fn().mockResolvedValue({}) },
  chatMessage: { create: jest.fn().mockResolvedValue({}) },
  $transaction: jest.fn(callback => callback(mockPrisma)),
};

jest.mock('../config/database', () => ({
  prisma: mockPrisma,
}));

jest.mock('../middleware/auth', () => {
  const pass = (req, res, next) => next();
  const roomAdmin = (req, res, next) => {
    req.room = { id: 'room-1', chatRetentionDays: 3, chatLocked: false };
    next();
  };
  return {
    protect: (req, res, next) => {
      req.user = { id: 'owner-1', username: 'owner', email: 'owner@example.test' };
      next();
    },
    isRoomOwner: pass,
    isRoomAdmin: roomAdmin,
    isRoomMember: pass,
    getActiveRoomMemberIds: jest.fn(),
  };
});

jest.mock('../middleware/validation', () => ({
  validate: () => (req, res, next) => next(),
  createRoomSchema: {},
  updateRoomSchema: {},
  updateRoomDpSchema: {},
  updateMemberRoleSchema: {},
  joinRoomSchema: {},
  sendMessageSchema: {},
}));

jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const roomsRouter = require('../routes/rooms');

function createRoom(isPrivate) {
  return {
    id: 'room-1',
    name: 'Test room',
    description: null,
    ownerId: 'owner-1',
    joinCode: 'SECRET42',
    isPrivate,
    requireApproval: false,
    maxMembers: 50,
    chatRetentionDays: 3,
    isPremium: false,
    premiumActivatedAt: null,
    showJoinCode: false,
    coverImage: null,
    roomDp: null,
    owner: { id: 'owner-1', username: 'owner' },
    members: [{ id: 'membership-1', userId: 'owner-1', status: 'active' }],
    tasks: [],
  };
}

async function postRoom(isPublic, io) {
  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/api/rooms', roomsRouter);
  return request(app)
    .post('/api/rooms')
    .send({ name: 'Test room', isPublic });
}

async function updateRoomSettings(showJoinCode, io) {
  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/api/rooms', roomsRouter);
  return request(app)
    .put('/api/rooms/room-1/settings')
    .send({ showJoinCode });
}

async function getPublicRooms() {
  const app = express();
  app.set('io', { emit: jest.fn(), to: jest.fn(() => ({ emit: jest.fn() })) });
  app.use('/api/rooms', roomsRouter);
  return request(app).get('/api/rooms?type=public');
}

async function postJoin(payload) {
  const app = express();
  app.use(express.json());
  app.use('/api/rooms', roomsRouter);
  return request(app).post('/api/rooms/join').send(payload);
}

describe('room creation socket privacy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.roomMember.findMany.mockResolvedValue([]);
    prisma.room.findMany.mockResolvedValue([]);
  });

  test('sends private-room refresh signals only to the owner', async () => {
    prisma.room.create.mockResolvedValue(createRoom(true));
    const io = {
      emit: jest.fn(),
      to: jest.fn(() => ({ emit: jest.fn() })),
    };

    const response = await postRoom(false, io);

    expect(response.status).toBe(201);
    expect(io.emit).not.toHaveBeenCalled();
    expect(io.to).toHaveBeenCalledWith('user:owner-1');
    expect(io.to.mock.results[0].value.emit).toHaveBeenCalledWith(
      'room:created',
      { roomId: 'room-1' },
    );
  });

  test('broadcasts only a public-room refresh signal without room contents', async () => {
    prisma.room.create.mockResolvedValue(createRoom(false));
    const io = {
      emit: jest.fn(),
      to: jest.fn(() => ({ emit: jest.fn() })),
    };

    const response = await postRoom(true, io);

    expect(response.status).toBe(201);
    expect(io.emit).toHaveBeenCalledWith('room:created', { roomId: 'room-1' });
    expect(io.to).not.toHaveBeenCalled();
  });

  test('does not leak a hidden join code in room update events', async () => {
    prisma.room.update.mockResolvedValue(createRoom(false));
    const roomChannel = { emit: jest.fn() };
    const io = { to: jest.fn(() => roomChannel) };

    const response = await updateRoomSettings(false, io);

    expect(response.status).toBe(200);
    const updateEvent = roomChannel.emit.mock.calls.find(([event]) => event === 'room:updated');
    expect(updateEvent[1].room).not.toHaveProperty('joinCode');
    expect(response.body.room.joinCode).toBe('SECRET42');
  });

  test('includes a join code in room update events only when the owner enabled sharing', async () => {
    prisma.room.update.mockResolvedValue({ ...createRoom(false), showJoinCode: true });
    const roomChannel = { emit: jest.fn() };
    const io = { to: jest.fn(() => roomChannel) };

    const response = await updateRoomSettings(true, io);

    expect(response.status).toBe(200);
    const updateEvent = roomChannel.emit.mock.calls.find(([event]) => event === 'room:updated');
    expect(updateEvent[1].room.joinCode).toBe('SECRET42');
  });

  test('does not expose join codes in public room discovery results', async () => {
    prisma.room.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([createRoom(false)]);

    const response = await getPublicRooms();

    expect(response.status).toBe(200);
    expect(response.body.rooms).toHaveLength(1);
    expect(response.body.rooms[0]).not.toHaveProperty('joinCode');
    const publicRoomQuery = prisma.room.findMany.mock.calls[1][0];
    expect(publicRoomQuery.select).not.toHaveProperty('joinCode');
  });

  test('rejects joining a private room by room ID without its join code', async () => {
    prisma.room.findFirst.mockResolvedValue({
      ...createRoom(true),
      members: [],
    });

    const response = await postJoin({ roomId: 'room-1' });

    expect(response.status).toBe(404);
    expect(prisma.roomMember.create).not.toHaveBeenCalled();
  });

  test('requires the matching join code when a private room ID is supplied', async () => {
    prisma.room.findFirst.mockResolvedValue({
      ...createRoom(true),
      members: [],
    });

    const response = await postJoin({ roomId: 'room-1', joinCode: 'WRONGCODE' });

    expect(response.status).toBe(404);
    expect(prisma.roomMember.create).not.toHaveBeenCalled();
  });

  test('accepts the private room code and proceeds to the existing membership check', async () => {
    prisma.room.findFirst.mockResolvedValue({
      ...createRoom(true),
      members: [{ id: 'membership-1', userId: 'owner-1', status: 'active' }],
    });

    const response = await postJoin({ roomId: 'room-1', joinCode: 'SECRET42' });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('You are already a member of this room');
    expect(prisma.roomMember.create).not.toHaveBeenCalled();
  });
});
