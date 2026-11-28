const express = require('express');
const router = express.Router();
const passport = require('passport');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { prisma } = require('../config/database');
const { protect } = require('../middleware/auth');
const { validate, registerSchema, loginSchema, updateProfileSchema } = require('../middleware/validation');
const { sendTokenResponse, verifyRefreshToken, generateToken, generateRefreshToken } = require('../utils/jwt');
const logger = require('../utils/logger');
const cloudinaryService = require('../services/cloudinaryService');
const { getStreakStatus } = require('../utils/streak');
const { updateUserLocation } = require('../services/locationService');
const { isEmailBlocked, hashEmail, blockedResponseBody } = require('../utils/deletedAccountEmail');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');

const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Math.max(1, Number.parseInt(process.env.AUTH_LOGIN_RATE_LIMIT_MAX, 10) || 10),
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts. Please try again later.' },
});

const registrationRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Math.max(1, Number.parseInt(process.env.AUTH_REGISTER_RATE_LIMIT_MAX, 10) || 5),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many registration attempts. Please try again later.' },
});

const authUserSelect = {
  id: true,
  email: true,
  password: true,
  username: true,
  displayName: true,
  avatar: true,
  bio: true,
  timezone: true,
  city: true,
  country: true,
  countryCode: true,
  onboardingCompleted: true,
  streak: true,
  longestStreak: true,
  lastStreakDate: true,
  totalTasksCompleted: true,
  xp: true,
  createdAt: true
};

// Helper to convert user to public profile.
// `streak` is the live value (a lapsed streak reads 0) and `checkedInToday` lets
// clients show the check-in state without doing their own timezone maths.
const toPublicProfile = (user) => {
  const { streak, checkedInToday } = getStreakStatus({
    streak: user.streak,
    timezone: user.timezone,
    lastStreakDate: user.lastStreakDate,
  });

  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName || user.username,
    username: user.username,
    avatar: user.avatar,
    coverImage: user.coverImage || null,
    bio: user.bio,
    timezone: user.timezone,
    city: user.city || null,
    country: user.country || null,
    countryCode: user.countryCode || null,
    onboardingCompleted: user.onboardingCompleted,
    streak,
    checkedInToday,
    longestStreak: user.longestStreak,
    totalTasksCompleted: user.totalTasksCompleted,
    xp: user.xp || 0,
    createdAt: user.createdAt
  };
};

// @route   POST /api/auth/register
// @desc    Register a new user
// @access  Public
router.post('/register', registrationRateLimit, validate(registerSchema), async (req, res, next) => {
  try {
    const { email, password, username, displayName, inviterUsername, timezone } = req.body;
    const normalizedEmail = email.trim().toLowerCase();

    // A deleted account keeps its email blocked: refuse to register it again.
    const emailBlocked = await isEmailBlocked(normalizedEmail);
    if (emailBlocked) {
      return res.status(403).json(blockedResponseBody());
    }

    // Check if user exists
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [
          { email: normalizedEmail },
          { username: username }
        ]
      }
    });

    if (existingUser) {
      const field = existingUser.email === normalizedEmail ? 'email' : 'username';
      return res.status(400).json({
        success: false,
        message: `User already exists with this ${field}`
      });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Create user with timezone from browser
    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        password: hashedPassword,
        username,
        displayName: displayName?.trim() || username,
        displayNameNormalized: (displayName?.trim() || username).toLowerCase(),
        timezone: timezone || 'UTC',
      }
    });

    if (inviterUsername && inviterUsername !== username) {
      const inviter = await prisma.user.findUnique({
        where: { username: inviterUsername },
        select: { id: true },
      });
      if (inviter) {
        await prisma.user.update({
          where: { id: user.id },
          data: { invitedById: inviter.id },
        });
        const friendRequest = await prisma.friend.create({
          data: {
            fromUserId: user.id,
            toUserId: inviter.id,
            source: 'invite',
            status: 'pending',
          },
        });

        const io = req.app.get('io');
        io?.to(`user:${inviter.id}`).emit('friend:request', {
          request: { ...friendRequest, _id: friendRequest.id },
          requester: { _id: user.id, username: user.username },
          message: null,
        });

        let inviterOnline = false;
        if (typeof io?.isUserOnline === 'function') {
          try {
            inviterOnline = io.isUserOnline(inviter.id);
          } catch (error) {
            logger.warn('Unable to verify inviter socket state; suppressing invite push');
            inviterOnline = true;
          }
        } else if (io?.in) {
          try {
            inviterOnline = (await io.in(`user:${inviter.id}`).fetchSockets()).length > 0;
          } catch (error) {
            logger.warn('Unable to verify inviter socket state; suppressing invite push');
            inviterOnline = true;
          }
        }

        if (!inviterOnline) {
          try {
            await NotificationService.createNotification({
              recipientId: inviter.id,
              type: 'friend_request',
              title: 'New Friend Request',
              message: `${user.username} sent you a friend request`,
              entityId: friendRequest.id,
              data: {
                requesterId: user.id,
                friendId: user.id,
                requestId: friendRequest.id,
              },
            });
          } catch (error) {
            logger.warn('Could not create invite friend-request notification');
          }
          PushNotificationService.notifyFriendRequest(
            inviter.id,
            user.username,
            user.id,
            friendRequest.id,
          ).catch(() => logger.error('Push notification failed for invite friend request'));
        }
      }
    }

     await updateUserLocation(req, user.id, prisma);
     logger.info('New user registered');
    sendTokenResponse(user, 201, res);
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/login
// @desc    Login user
// @access  Public
router.post('/login', loginRateLimit, validate(loginSchema), async (req, res, next) => {
  try {
    const { email, password, timezone } = req.body;
    const normalizedEmail = email.trim().toLowerCase();

    // A deleted account keeps its email blocked; fail closed before touching the password.
    const emailBlocked = await isEmailBlocked(normalizedEmail);
    if (emailBlocked) {
      return res.status(403).json(blockedResponseBody());
    }

    // Check for user
    let user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: authUserSelect
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials'
      });
    }

    // Check if password matches
    if (!user.password) {
      return res.status(401).json({
        success: false,
        message: 'Please use Google login for this account'
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials'
      });
    }

    // Update user's timezone on each login (in case they moved or use different device)
    if (timezone && timezone !== user.timezone) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: { timezone },
        select: authUserSelect
      });
      logger.info('User timezone updated');
    }

     await updateUserLocation(req, user.id, prisma);
     logger.info('User logged in');
    sendTokenResponse(user, 200, res);
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/auth/google
// @desc    Google OAuth login
// @access  Public
router.get('/google',
  passport.authenticate('google', { scope: ['profile', 'email'] })
);

// @route   GET /api/auth/google/callback
// @desc    Google OAuth callback
// @access  Public
router.get('/google/callback',
  passport.authenticate('google', { failureRedirect: '/login' }),
  async (req, res, next) => {
    try {
      await updateUserLocation(req, req.user.id, prisma);
      sendTokenResponse(req.user, 200, res);
    } catch (error) {
      next(error);
    }
  }
);

// @route   POST /api/auth/refresh
// @desc    Refresh access token
// @access  Public
router.post('/refresh', async (req, res, next) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      return res.status(401).json({
        success: false,
        message: 'Refresh token required'
      });
    }

    const decoded = verifyRefreshToken(refreshToken);
    if (!decoded) {
      return res.status(401).json({
        success: false,
        message: 'Invalid refresh token'
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.id }
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found or inactive'
      });
    }

    // Global revocation: bumping tokenVersion invalidates every refresh token
    // issued before the bump (password change, logout-all, account recovery).
    if ((decoded.ver ?? 0) !== (user.tokenVersion ?? 0)) {
      return res.status(401).json({
        success: false,
        message: 'Refresh token revoked'
      });
    }

    const newToken = generateToken(user.id);
    // Rotate the refresh token on every use so a leaked token has a short life.
    const newRefreshToken = generateRefreshToken(user.id, user.tokenVersion ?? 0);
    res.json({
      success: true,
      token: newToken,
      refreshToken: newRefreshToken
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/auth/profile
// @desc    Get current user profile
// @access  Private
router.get('/profile', protect, async (req, res, next) => {
  try {
    res.json({
      success: true,
      user: toPublicProfile(req.user)
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/auth/profile
// @desc    Update user profile
// @access  Private
router.put('/profile', protect, validate(updateProfileSchema), async (req, res, next) => {
  try {
    const { username, displayName, avatar, bio, timezone, onboardingCompleted, coverImage } = req.body;

    // 30-day username change limit (Plan 1 §4)
    if (username) {
      const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: { username: true, usernameChangedAt: true },
      });
      if (user && user.username !== username && /^[a-z0-9_]{3,20}$/.test(user.username)) {
        const changedAt = user.usernameChangedAt;
        if (changedAt) {
          const daysSinceChange = (Date.now() - changedAt.getTime()) / (1000 * 60 * 60 * 24);
          if (daysSinceChange < 30) {
            return res.status(400).json({
              success: false,
              message: `Username can only be changed once every 30 days. ${Math.ceil(30 - daysSinceChange)} day(s) remaining.`,
            });
          }
        }
      }
    }

    const updateData = {};
    if (username) {
      updateData.username = username;
      updateData.usernameChangedAt = new Date();
    }
    if (displayName !== undefined) {
      updateData.displayName = displayName;
      updateData.displayNameNormalized = displayName.toLowerCase();
    }
    if (bio !== undefined) updateData.bio = bio;
    if (timezone !== undefined) updateData.timezone = timezone;
    if (onboardingCompleted !== undefined) updateData.onboardingCompleted = onboardingCompleted;
    if (coverImage !== undefined) updateData.coverImage = coverImage;

    if (avatar !== undefined && avatar !== null) {
      const existingUser = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: { avatar: true },
      });

      if (existingUser?.avatar && existingUser.avatar.startsWith('https://res.cloudinary.com')) {
        const publicId = cloudinaryService.extractPublicId(existingUser.avatar);
        if (publicId) {
          cloudinaryService.deleteImage(publicId).catch(() =>
            logger.warn('Failed to delete old avatar from Cloudinary')
          );
        }
      }

      updateData.avatar = avatar;
    }

    const updatedUser = await prisma.user.update({
      where: { id: req.user.id },
      data: updateData,
    });

    logger.info('User profile updated');
    res.json({
      success: true,
      user: toPublicProfile(updatedUser),
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/logout
// @desc    Logout user
// @access  Private
router.post('/logout', protect, (req, res) => {
  logger.info('User logged out');
  res.json({
    success: true,
    message: 'Logged out successfully'
  });
});

// @route   DELETE /api/auth/account
// @desc    Permanently delete current user's account and related data
// @access  Private
router.delete('/account', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const { confirm, password } = req.body || {};

    // Destructive flow: the client asks with confirm: 'DELETE' and, for password
    // accounts, proves it with the current password. The server re-validates both.
    if (confirm !== 'DELETE') {
      return res.status(400).json({ success: false, message: 'Deletion requires confirmation.' });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, password: true },
    });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (user.password) {
      const passwordMatches = await bcrypt.compare(String(password || ''), user.password);
      if (!passwordMatches) {
        return res.status(400).json({ success: false, message: 'Incorrect password.' });
      }
    }

    // One transaction: block the email, then delete the user. Cascades handle related data.
    await prisma.$transaction(async (tx) => {
      await tx.deletedAccountEmail.create({
        data: { emailHash: hashEmail(user.email) },
      });
      await tx.user.delete({ where: { id: userId } });
    });

    logger.info('User account deleted');
    res.json({ success: true, message: 'Account deleted' });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/auth/avatar/:userId
// @desc    Get user's avatar by ID (lightweight endpoint for on-demand avatar loading)
// @access  Private
router.get('/avatar/:userId', protect, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.userId },
      select: { avatar: true }
    });
    
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.json({ success: true, avatar: user.avatar || null });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
