const express = require('express');
const router = express.Router();
const passport = require('passport');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { prisma } = require('../config/database');
const { protect } = require('../middleware/auth');
const {
  validate,
  registerSchema,
  loginSchema,
  updateProfileSchema,
  verifyEmailSchema,
  resendVerificationSchema,
} = require('../middleware/validation');
const { sendTokenResponse, verifyRefreshToken, generateToken, generateRefreshToken } = require('../utils/jwt');
const {
  generateVerificationCode,
  hashVerificationCode,
  verifyCodeHash,
  CODE_TTL_MS,
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_MS,
} = require('../utils/emailVerification');
const emailService = require('../services/emailService');
const {
  clientMeta,
  createSession,
  revokeSession,
  findActiveConflict,
  revokeOtherSessions,
} = require('../services/sessionService');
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

const verificationRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many verification attempts. Please try again later.' },
});

const authUserSelect = {
  id: true,
  email: true,
  password: true,
  emailVerified: true,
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
    emailVerified: user.emailVerified ?? true,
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

    const code = generateVerificationCode();
    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerificationCodeHash: hashVerificationCode(code),
        emailVerificationExpiresAt: new Date(Date.now() + CODE_TTL_MS),
        emailVerificationSentAt: new Date(),
        emailVerificationAttempts: 0,
      },
    });
    const emailResult = await emailService.sendVerificationCode({
      to: user.email,
      username: user.username,
      code,
    });

    logger.info('New user registered (verification pending)');
    return res.status(201).json({
      success: true,
      requiresVerification: true,
      email: user.email,
      emailSent: emailResult.sent,
      message: 'Check your email for a 6-digit verification code.',
    });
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

    if (!user.emailVerified) {
      return res.status(403).json({
        success: false,
        code: 'EMAIL_NOT_VERIFIED',
        email: user.email,
        message: 'Verify your email to continue.',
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

    const { deviceId, deviceName, platform, force } = req.body;
    const normalizedDeviceId = deviceId ? String(deviceId).trim() : '';
    const meta = clientMeta(req);

    const conflict = await findActiveConflict(user.id, normalizedDeviceId);
    if (conflict && !force) {
      return res.status(409).json({
        success: false,
        code: 'SESSION_CONFLICT',
        message: 'This account is already signed in on another device.',
        session: {
          deviceName: conflict.deviceName,
          platform: conflict.platform,
          lastSeenAt: conflict.lastSeenAt,
        },
      });
    }

    if (conflict && force) {
      await revokeOtherSessions(user.id);
      const io = req.app.get('io');
      io?.to(`user:${user.id}`).emit('session:revoked', {
        reason: 'signed_in_elsewhere',
        exceptDeviceId: normalizedDeviceId,
      });
    }

    // A fresh login on the same device replaces its previous session.
    await prisma.session.updateMany({
      where: {
        userId: user.id,
        deviceId: normalizedDeviceId || 'unknown-device',
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });

    const session = await createSession({
      userId: user.id,
      deviceId: normalizedDeviceId,
      deviceName,
      platform,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    await updateUserLocation(req, user.id, prisma);
    logger.info('User logged in');
    sendTokenResponse(user, 200, res, session.id);
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/verify-email
// @desc    Verify a new account with the 6-digit code emailed at registration
// @access  Public
router.post('/verify-email', verificationRateLimit, validate(verifyEmailSchema), async (req, res, next) => {
  try {
    const { email, code, deviceId, deviceName, platform } = req.body;
    const normalizedEmail = email.trim().toLowerCase();

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        ...authUserSelect,
        emailVerificationCodeHash: true,
        emailVerificationExpiresAt: true,
        emailVerificationAttempts: true,
      },
    });

    if (!user) {
      return res.status(400).json({ success: false, code: 'INVALID_CODE', message: 'That code is not valid.' });
    }

    if (user.emailVerified) {
      return res.json({ success: true, alreadyVerified: true, message: 'This email is already verified. You can sign in.' });
    }

    if (!user.emailVerificationCodeHash || !user.emailVerificationExpiresAt || user.emailVerificationExpiresAt < new Date()) {
      return res.status(400).json({ success: false, code: 'CODE_EXPIRED', message: 'That code expired. Request a new one.' });
    }

    if ((user.emailVerificationAttempts || 0) >= MAX_ATTEMPTS) {
      return res.status(429).json({ success: false, code: 'TOO_MANY_ATTEMPTS', message: 'Too many incorrect codes. Request a new one.' });
    }

    if (!verifyCodeHash(code, user.emailVerificationCodeHash)) {
      await prisma.user.update({
        where: { id: user.id },
        data: { emailVerificationAttempts: { increment: 1 } },
      });
      return res.status(400).json({ success: false, code: 'INVALID_CODE', message: 'That code is not valid.' });
    }

    const verified = await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerificationCodeHash: null,
        emailVerificationExpiresAt: null,
        emailVerificationSentAt: null,
        emailVerificationAttempts: 0,
      },
    });

    const meta = clientMeta(req);
    const normalizedDeviceId = deviceId ? String(deviceId).trim() : '';
    await prisma.session.updateMany({
      where: {
        userId: user.id,
        deviceId: normalizedDeviceId || 'unknown-device',
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    const session = await createSession({
      userId: user.id,
      deviceId: normalizedDeviceId,
      deviceName,
      platform,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    logger.info('User email verified');
    return sendTokenResponse(verified, 200, res, session.id);
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/resend-verification
// @desc    Send a fresh verification code
// @access  Public
router.post('/resend-verification', verificationRateLimit, validate(resendVerificationSchema), async (req, res, next) => {
  try {
    const normalizedEmail = req.body.email.trim().toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        email: true,
        username: true,
        emailVerified: true,
        emailVerificationSentAt: true,
      },
    });

    if (user && !user.emailVerified) {
      if (user.emailVerificationSentAt && Date.now() - user.emailVerificationSentAt.getTime() < RESEND_COOLDOWN_MS) {
        return res.status(429).json({
          success: false,
          code: 'RESEND_COOLDOWN',
          retryAfter: Math.ceil((RESEND_COOLDOWN_MS - (Date.now() - user.emailVerificationSentAt.getTime())) / 1000),
          message: 'Please wait a minute before requesting another code.',
        });
      }

      const code = generateVerificationCode();
      await prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerificationCodeHash: hashVerificationCode(code),
          emailVerificationExpiresAt: new Date(Date.now() + CODE_TTL_MS),
          emailVerificationSentAt: new Date(),
          emailVerificationAttempts: 0,
        },
      });
      await emailService.sendVerificationCode({ to: user.email, username: user.username, code });
    }

    return res.json({
      success: true,
      message: 'If that email exists, a new code is on its way.',
    });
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
      // Google has already verified the address.
      await prisma.user.update({
        where: { id: req.user.id },
        data: { emailVerified: true },
      });

      const meta = clientMeta(req);
      const session = await createSession({
        userId: req.user.id,
        deviceId: 'google-oauth',
        deviceName: 'Google sign-in',
        platform: 'web',
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      await revokeOtherSessions(req.user.id, session.id);

      await updateUserLocation(req, req.user.id, prisma);
      sendTokenResponse(req.user, 200, res, session.id);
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

    const session = await prisma.session.findUnique({
      where: { id: typeof decoded.sid === 'string' ? decoded.sid : '__none__' },
      select: { id: true, userId: true, revokedAt: true, expiresAt: true },
    });
    if (!session || session.userId !== user.id || session.revokedAt || session.expiresAt < new Date()) {
      return res.status(401).json({
        success: false,
        message: 'Session ended. Please sign in again.',
        code: 'SESSION_REVOKED',
      });
    }

    const newToken = generateToken(user.id, session.id);
    // Rotate the refresh token on every use so a leaked token has a short life.
    const newRefreshToken = generateRefreshToken(user.id, user.tokenVersion ?? 0, session.id);
    await prisma.session.update({
      where: { id: session.id },
      data: { lastSeenAt: new Date() },
    }).catch(() => {});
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
router.post('/logout', protect, async (req, res, next) => {
  try {
    await revokeSession(req.sessionId, req.user.id);
    logger.info('User logged out');
    res.json({
      success: true,
      message: 'Logged out successfully'
    });
  } catch (error) {
    next(error);
  }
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
