const express = require('express');
const router = express.Router();
const passport = require('passport');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { prisma } = require('../config/database');
const { protect } = require('../middleware/auth');
const { validate, registerSchema, loginSchema, updateProfileSchema } = require('../middleware/validation');
const { sendTokenResponse, verifyRefreshToken, generateToken } = require('../utils/jwt');
const logger = require('../utils/logger');
const cloudinaryService = require('../services/cloudinaryService');
const { recordDailyActivity } = require('../utils/streak');
const { updateUserLocation } = require('../services/locationService');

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
  avatar: true,
  bio: true,
  timezone: true,
  city: true,
  country: true,
  countryCode: true,
  onboardingCompleted: true,
  streak: true,
  longestStreak: true,
  totalTasksCompleted: true,
  xp: true,
  createdAt: true
};

// Helper to convert user to public profile
const toPublicProfile = (user) => ({
  id: user.id,
  email: user.email,
  username: user.username,
  avatar: user.avatar,
  coverImage: user.coverImage || null,
  bio: user.bio,
  timezone: user.timezone,
  city: user.city || null,
  country: user.country || null,
  countryCode: user.countryCode || null,
  onboardingCompleted: user.onboardingCompleted,
  streak: user.streak,
  longestStreak: user.longestStreak,
  totalTasksCompleted: user.totalTasksCompleted,
  xp: user.xp || 0,
  createdAt: user.createdAt
});

function emitStreakUpdate(req, result, activityType) {
  if (!result?.changed) return;
  req.app.get('io')?.to(`user:${req.user.id}`).emit('streak:updated', {
    userId: req.user.id,
    streak: result.streak,
    longestStreak: result.longestStreak,
    streakChanged: true,
    activityDate: result.activityDate,
    activityType,
  });
}

// @route   POST /api/auth/register
// @desc    Register a new user
// @access  Public
router.post('/register', registrationRateLimit, validate(registerSchema), async (req, res, next) => {
  try {
    const { email, password, username, timezone } = req.body;
    const normalizedEmail = email.trim().toLowerCase();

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
        timezone: timezone || 'UTC'
      }
    });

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

    const streakResult = await recordDailyActivity({
      userId: user.id,
      timezone: timezone || user.timezone || 'UTC',
    });
    if (streakResult) {
      user = {
        ...user,
        streak: streakResult.streak,
        longestStreak: streakResult.longestStreak,
      };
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
      const streakResult = await recordDailyActivity({
        userId: req.user.id,
        timezone: req.user.timezone || 'UTC',
      });
      if (streakResult) {
        req.user = {
          ...req.user,
          streak: streakResult.streak,
          longestStreak: streakResult.longestStreak,
        };
        if (streakResult.changed) {
          req.app.get('io')?.to(`user:${req.user.id}`).emit('streak:updated', {
            userId: req.user.id,
            streak: streakResult.streak,
            longestStreak: streakResult.longestStreak,
            streakChanged: true,
            activityDate: streakResult.activityDate,
            activityType: 'login',
          });
        }
      }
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

    const newToken = generateToken(user.id);
    res.json({
      success: true,
      token: newToken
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
    const streakResult = await recordDailyActivity({
      userId: req.user.id,
      timezone: req.user.timezone || 'UTC',
    });
    emitStreakUpdate(req, streakResult, 'app_open');
    res.json({
      success: true,
      user: toPublicProfile({
        ...req.user,
        streak: streakResult?.streak ?? req.user.streak,
        longestStreak: streakResult?.longestStreak ?? req.user.longestStreak,
      })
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
    const { username, avatar, bio, timezone, onboardingCompleted, coverImage } = req.body;

    const updateData = {};
    if (username) updateData.username = username;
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

    // Delete user (cascades will handle related data due to onDelete: Cascade in schema)
    await prisma.user.delete({
      where: { id: userId }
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
