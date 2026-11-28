const express = require('express');
const rateLimit = require('express-rate-limit');
const { prisma } = require('../config/database');
const { protect } = require('../middleware/auth');

const router = express.Router();
const RESERVED_USERNAMES = new Set([
  'admin', 'krios', 'krios_ai', 'support', 'help', 'moderator', 'official',
]);
const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

const createUsernameCandidates = rawName => {
  const normalizedName = String(rawName || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  const base = (normalizedName || 'krios_user').slice(0, 20);
  const compact = base.replace(/_/g, '');
  const candidates = new Set();
  const add = value => {
    const candidate = value.slice(0, 20).replace(/^_+|_+$/g, '');
    if (USERNAME_PATTERN.test(candidate) && !RESERVED_USERNAMES.has(candidate)) {
      candidates.add(candidate);
    }
  };

  add(base);
  add(compact);
  add(`${base}_krios`);
  for (let suffix = 1; suffix <= 40; suffix += 1) {
    const ending = `_${String(suffix).padStart(2, '0')}`;
    add(`${base.slice(0, 20 - ending.length)}${ending}`);
  }
  return [...candidates];
};

const searchRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: req => req.user.id,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many searches. Please try again later.' },
});

router.get('/username-suggestions', async (req, res, next) => {
  try {
    const rawName = typeof req.query.name === 'string' ? req.query.name.slice(0, 80) : '';
    const candidates = createUsernameCandidates(rawName);
    const existing = await prisma.user.findMany({
      where: { username: { in: candidates } },
      select: { username: true },
    });
    const taken = new Set(existing.map(user => user.username));
    const suggestions = candidates.filter(candidate => !taken.has(candidate)).slice(0, 4);
    return res.json({ success: true, suggestions });
  } catch (error) {
    return next(error);
  }
});

router.get('/username-availability', async (req, res, next) => {
  try {
    const username = typeof req.query.username === 'string'
      ? req.query.username.trim().toLowerCase()
      : '';
    const valid = USERNAME_PATTERN.test(username) && !RESERVED_USERNAMES.has(username);
    if (!valid) {
      return res.json({ success: true, username, available: false, valid: false });
    }

    const existing = await prisma.user.findUnique({
      where: { username },
      select: { id: true },
    });
    return res.json({
      success: true,
      username,
      available: !existing,
      valid: true,
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/username-exists', async (req, res, next) => {
  try {
    const username = typeof req.query.username === 'string'
      ? req.query.username.trim().toLowerCase()
      : '';
    if (!USERNAME_PATTERN.test(username)) {
      return res.json({ success: true, username, exists: false, valid: false });
    }
    const user = await prisma.user.findUnique({
      where: { username },
      select: { id: true },
    });
    return res.json({ success: true, username, exists: Boolean(user), valid: true });
  } catch (error) {
    return next(error);
  }
});

router.get('/search', protect, searchRateLimit, async (req, res, next) => {
  try {
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (rawQuery.length < 3) {
      return res.json({
        success: true,
        hint: 'Type at least 3 characters',
        users: [],
      });
    }

    const exactUsername = rawQuery.startsWith('@');
    const query = (exactUsername ? rawQuery.slice(1) : rawQuery).toLowerCase();
    if (query.length < 3) {
      return res.json({ success: true, hint: 'Type at least 3 characters', users: [] });
    }

    const blocks = await prisma.userBlock.findMany({
      where: {
        OR: [
          { blockerId: req.user.id },
          { blockedId: req.user.id },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    const excludedIds = new Set([req.user.id]);
    for (const block of blocks) {
      excludedIds.add(block.blockerId === req.user.id ? block.blockedId : block.blockerId);
    }

    let users;
    if (exactUsername) {
      const user = await prisma.user.findUnique({
        where: { username: query },
        select: { id: true, username: true, displayName: true },
      });
      users = user && !excludedIds.has(user.id) ? [user] : [];
    } else {
      const [usernameMatches, displayNameMatches] = await Promise.all([
        prisma.user.findMany({
          where: { username: { startsWith: query } },
          select: { id: true, username: true, displayName: true },
          take: 10,
        }),
        prisma.user.findMany({
          where: { displayNameNormalized: { startsWith: query } },
          select: { id: true, username: true, displayName: true },
          take: 10,
        }),
      ]);
      const seen = new Set();
      users = [...usernameMatches, ...displayNameMatches].filter(user => {
        if (excludedIds.has(user.id) || seen.has(user.id)) return false;
        seen.add(user.id);
        return true;
      }).slice(0, 10);
    }

    const relationships = users.length
      ? await prisma.friend.findMany({
        where: {
          OR: [
            { fromUserId: req.user.id, toUserId: { in: users.map(user => user.id) } },
            { toUserId: req.user.id, fromUserId: { in: users.map(user => user.id) } },
          ],
        },
        select: {
          id: true,
          fromUserId: true,
          toUserId: true,
          status: true,
          ignoredUntil: true,
        },
      })
      : [];

    return res.json({
      success: true,
      users: users.map(user => {
        const relationship = relationships.find(item =>
          item.fromUserId === user.id || item.toUserId === user.id,
        );
        let requestStatus = 'none';
        if (relationship?.status === 'accepted') {
          requestStatus = 'accepted';
        } else if (relationship?.status === 'pending') {
          requestStatus = relationship.fromUserId === req.user.id ? 'pending_sent' : 'pending_received';
        } else if (
          relationship?.status === 'ignored' &&
          relationship.ignoredUntil &&
          relationship.ignoredUntil > new Date()
        ) {
          requestStatus = relationship.fromUserId === req.user.id ? 'pending_sent' : 'none';
        }

        return {
          id: user.id,
          _id: user.id,
          username: user.username,
          displayName: user.displayName || user.username,
          requestStatus,
          requestId: relationship?.id || null,
        };
      }),
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
