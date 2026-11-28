const Joi = require('joi');

// Images stored by the API must be hosted by Cloudinary.  In particular, do
// not allow data URIs, which can make database rows and socket payloads huge.
const cloudinaryUrl = Joi.string().custom((value, helpers) => {
  if (/^https:\/\/res\.cloudinary\.com\/[^/]+\/.+/i.test(value)) return value;
  return helpers.error('string.cloudinaryUrl');
}).messages({
  'string.cloudinaryUrl': '{{#label}} must be a secure Cloudinary URL'
});

// Reserved usernames that cannot be taken (Plan 1 §4)
const RESERVED_USERNAMES = new Set([
  'admin', 'krios', 'krios_ai', 'support', 'help', 'moderator', 'official',
]);

// Username format: 3-20 chars, lowercase letters, numbers, underscores only
const USERNAME_REGEX = /^[a-z0-9_]{3,20}$/;

const validateUsername = (username) => {
  if (!USERNAME_REGEX.test(username)) {
    throw new Error('Username must be 3-20 characters, lowercase letters, numbers, and underscores only');
  }
  if (RESERVED_USERNAMES.has(username)) {
    throw new Error('This username is reserved');
  }
  return username;
};

// Validate request body against schema
const validate = (schema) => {
  return (req, res, next) => {
    // stripUnknown removes properties not defined in the schema (like 'id' sent by the frontend)
    // Coerced values (like '10' -> 10) are returned in the 'value' object.
    const { error, value } = schema.validate(req.body, { abortEarly: false, stripUnknown: true });
    
    if (error) {
      const errors = error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message
      }));
      
      return res.status(400).json({
        success: false,
        message: 'Validation error',
        errors
      });
    }
    
    // Crucial: overwrite req.body with the sanitized and type-cast values
    req.body = value;
    next();
  };
};

// Auth schemas
exports.registerSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().min(6).max(72).required(),
  displayName: Joi.string().trim().min(2).max(50).allow(''),
  username: Joi.string().required().custom((value, helpers) => {
    value = value.toLowerCase().trim();
    validateUsername(value);
    return value;
  }),
  inviterUsername: Joi.string().trim().lowercase().allow('', null),
  timezone: Joi.string().allow('', null) // Auto-detected from browser
});

exports.loginSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().required(),
  timezone: Joi.string().allow('', null), // Auto-detected from browser
  deviceId: Joi.string().trim().max(200).allow('', null),
  deviceName: Joi.string().trim().max(120).allow('', null),
  platform: Joi.string().trim().max(40).allow('', null),
  force: Joi.boolean().default(false),
});

exports.verifyEmailSchema = Joi.object({
  email: Joi.string().email().required(),
  code: Joi.string().pattern(/^\d{6}$/).required(),
  deviceId: Joi.string().trim().max(200).allow('', null),
  deviceName: Joi.string().trim().max(120).allow('', null),
  platform: Joi.string().trim().max(40).allow('', null),
});

exports.resendVerificationSchema = Joi.object({
  email: Joi.string().email().required(),
});

exports.updateProfileSchema = Joi.object({
  displayName: Joi.string().trim().min(2).max(50).allow(''),
  username: Joi.string().custom((value, helpers) => {
    if (!value || value.trim() === '') return value; // Allow skipping username update
    value = value.toLowerCase().trim();
    validateUsername(value);
    return value;
  }).optional(),
  avatar: cloudinaryUrl.allow(null, ''),
  coverImage: cloudinaryUrl.allow(null, ''),
  bio: Joi.string().max(500).allow(''),
  notificationSettings: Joi.object({
    taskReminders: Joi.boolean(),
    roomActivity: Joi.boolean(),
    achievements: Joi.boolean()
  })
});

// Room schemas
exports.createRoomSchema = Joi.object({
  name: Joi.string().min(3).max(50).required(),
  description: Joi.string().max(500).allow(''),
  isPublic: Joi.boolean(),
  maxMembers: Joi.number().min(2).max(100),
  duration: Joi.string().valid('1_week', '2_weeks', '1_month'),
  requireApproval: Joi.boolean(),
  chatRetentionDays: Joi.number().min(1).max(5), // How long to keep chat messages
  coverImage: cloudinaryUrl.allow(null, ''),
  roomDp: cloudinaryUrl.allow(null, ''),
  tasks: Joi.array().items(Joi.object({
    title: Joi.string().min(1).max(100).required(),
    description: Joi.string().max(500).allow('', null),
    points: Joi.number().min(1).max(10), // Points limited to 1-10
    taskType: Joi.string().valid('daily', 'custom', 'one-time', 'weekly'),
    frequency: Joi.string().valid('daily', 'custom', 'one-time', 'weekly'),
    daysOfWeek: Joi.array().items(Joi.number().min(0).max(6)), // For custom frequency
    dueDate: Joi.date().iso().allow('', null),
    hasThread: Joi.boolean() // Owner opt-in: social thread enabled
  })),
  settings: Joi.object({
    timezone: Joi.string(),
    allowMemberTaskCreation: Joi.boolean(),
    messageRetentionDays: Joi.number().min(1).max(365),
    requireApproval: Joi.boolean()
  })
});

exports.updateRoomSchema = Joi.object({
  name: Joi.string().min(3).max(50),
  description: Joi.string().max(500).allow(''),
  isPublic: Joi.boolean(),
  maxMembers: Joi.number().min(2).max(100),
  coverImage: cloudinaryUrl.allow(null, ''),
  roomDp: cloudinaryUrl.allow(null, ''),
  settings: Joi.object({
    timezone: Joi.string(),
    allowMemberTaskCreation: Joi.boolean(),
    messageRetentionDays: Joi.number().min(1).max(365),
    requireApproval: Joi.boolean()
  })
});

exports.updateRoomDpSchema = Joi.object({
  roomDp: cloudinaryUrl.allow(null, '').required()
});

exports.updateMemberRoleSchema = Joi.object({
  role: Joi.string().valid('admin', 'member').required()
});

exports.joinRoomSchema = Joi.object({
  joinCode: Joi.string(),
  roomId: Joi.string(),
  inviteLink: Joi.string()
}).or('joinCode', 'roomId', 'inviteLink');

// Task schemas
exports.createTaskSchema = Joi.object({
  title: Joi.string().min(3).max(100).required(),
  description: Joi.string().max(500).allow('', null),
  points: Joi.number().min(1).max(10).required(), // Points limited to 1-10
  category: Joi.string().valid('health', 'productivity', 'learning', 'social', 'finance', 'other').allow('', null),
  frequency: Joi.string().valid('daily', 'custom', 'one-time', 'weekly').allow('', null),
  taskType: Joi.string().valid('daily', 'custom', 'one-time', 'weekly').allow('', null),
  daysOfWeek: Joi.array().items(Joi.number().min(0).max(6)).allow(null), // For custom frequency
  dueDate: Joi.date().iso().allow('', null),
  deadline: Joi.date().iso().allow('', null),
  hasThread: Joi.boolean(), // Owner opt-in: social thread enabled
  groupReminderTime: Joi.string().pattern(/^([01]\\d|2[0-3]):[0-5]\\d$/).allow('', null),
  groupReminderTimezone: Joi.string().max(100).allow('', null)
}).or('frequency', 'taskType'); // At least one of frequency or taskType must be present

exports.updateTaskSchema = Joi.object({
  title: Joi.string().min(3).max(100),
  description: Joi.string().max(500).allow('', null),
  points: Joi.number().min(1).max(10), // Points limited to 1-10
  category: Joi.string().valid('health', 'productivity', 'learning', 'social', 'finance', 'other').allow('', null),
  frequency: Joi.string().valid('daily', 'custom', 'one-time', 'weekly').allow('', null),
  taskType: Joi.string().valid('daily', 'custom', 'one-time', 'weekly').allow('', null),
  daysOfWeek: Joi.array().items(Joi.number().min(0).max(6)).allow(null), // For custom frequency
  dueDate: Joi.date().iso().allow('', null),
  deadline: Joi.date().iso().allow('', null),
  isActive: Joi.boolean(),
  hasThread: Joi.boolean(), // Owner opt-in: social thread enabled
  groupReminderTime: Joi.string().pattern(/^([01]\\d|2[0-3]):[0-5]\\d$/).allow('', null),
  groupReminderTimezone: Joi.string().max(100).allow('', null)
});

// Chat schema
// `message` may be empty when the message carries a photo or document instead,
// so text and media are each validated but only one of them is required.
const messageBody = {
  message: Joi.string().max(2000).allow(''),
  kind: Joi.string().valid('text', 'task', 'focus', 'thanks').default('text'),
  payload: Joi.object().unknown(true).allow(null),
  clientMessageId: Joi.string().trim().min(1).max(100),
  replyToId: Joi.string().allow(null, ''),
  replyToText: Joi.string().max(200).allow(null, ''),
  mediaUrl: cloudinaryUrl.allow(null, ''),
  mediaType: Joi.string().valid('image', 'video', 'file', 'audio'),
  mediaName: Joi.string().max(255).allow(null, ''),
  mediaSize: Joi.number().integer().min(0),
  // Forwarding: the server copies the source body and media, so the client sends
  // only the source id. The forwarded flag itself is never client-supplied.
  forwardId: Joi.string().allow(null, ''),
  // Habit share: streak card payload; `message` stays empty (demo sends '').
  habitShare: Joi.object({
    n: Joi.string().min(1).max(100).required(),
    s: Joi.number().integer().min(0).max(100000),
    days: Joi.array().items(Joi.number().integer().min(0).max(1)).length(7)
  }).allow(null),
  // Link preview: Open Graph card scraped on the client. Without this key the
  // stripUnknown pass silently dropped it, so room link previews never saved.
  linkPreview: Joi.object({
    url: Joi.string().uri({ scheme: ['http', 'https'] }).max(2048).required(),
    title: Joi.string().max(300).allow('', null),
    description: Joi.string().max(1000).allow('', null),
    image: Joi.string().max(2048).allow('', null)
  }).allow(null)
};

const requireTextOrMedia = (value, helpers) => {
  const hasText = typeof value.message === 'string' && value.message.trim().length > 0;
  const hasMedia = typeof value.mediaUrl === 'string' && value.mediaUrl.length > 0;
  const isForward = typeof value.forwardId === 'string' && value.forwardId.length > 0;
  const isHabit = !!value.habitShare && typeof value.habitShare === 'object';
  const isCard = value.kind && value.kind !== 'text' && value.payload && typeof value.payload === 'object';
  if (!hasText && !hasMedia && !isForward && !isHabit && !isCard) return helpers.error('any.required');
  // The renderer branches on mediaType, so media can never arrive without it.
  if (hasMedia && !hasText && !value.mediaType) return helpers.error('any.invalid');
  return value;
};

exports.sendMessageSchema = Joi.object(messageBody)
  .custom(requireTextOrMedia)
  .messages({
    'any.required': 'A message or an attachment is required',
    'any.invalid': 'mediaType is required when sending an attachment without text'
  });

exports.sendDirectMessageSchema = Joi.object({
  ...messageBody,
  replyTo: Joi.string().allow(null, ''),
  scheduledFor: Joi.date().iso().allow(null, ''),
})
  .custom(requireTextOrMedia)
  .messages({
    'any.required': 'A message or an attachment is required',
    'any.invalid': 'mediaType is required when sending an attachment without text'
  });

module.exports.validate = validate;
