const jwt = require('jsonwebtoken');

// Generate JWT token
exports.generateToken = (userId, sessionId) => {
  const payload = { id: userId };
  if (sessionId) payload.sid = sessionId;
  return jwt.sign(
    payload,
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '1h' }
  );
};

// Generate refresh token
exports.generateRefreshToken = (userId, tokenVersion = 0, sessionId) => {
  const payload = { id: userId, ver: tokenVersion };
  if (sessionId) payload.sid = sessionId;
  return jwt.sign(
    payload,
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' }
  );
};

// Verify refresh token
exports.verifyRefreshToken = (token) => {
  try {
    return jwt.verify(token, process.env.JWT_REFRESH_SECRET);
  } catch (error) {
    return null;
  }
};

// Helper to convert user to public profile (for Prisma)
const toPublicProfile = (user) => ({
  id: user.id,
  email: user.email,
  emailVerified: user.emailVerified ?? true,
  username: user.username,
  avatar: user.avatar,
  coverImage: user.coverImage || null,
  bio: user.bio,
  timezone: user.timezone,
  onboardingCompleted: user.onboardingCompleted,
  streak: user.streak,
  longestStreak: user.longestStreak,
  totalTasksCompleted: user.totalTasksCompleted,
  xp: user.xp || 0,
  createdAt: user.createdAt
});

// Send token response
exports.sendTokenResponse = (user, statusCode, res, sessionId) => {
  const token = exports.generateToken(user.id, sessionId);
  const refreshToken = exports.generateRefreshToken(user.id, user.tokenVersion ?? 0, sessionId);

  res.status(statusCode).json({
    success: true,
    token,
    refreshToken,
    ...(sessionId ? { sessionId } : {}),
    user: toPublicProfile(user)
  });
};
