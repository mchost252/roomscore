const webpush = require('web-push');
const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const NotificationService = require('./notificationService');
const { createNotificationImage } = require('./notificationImageService');

// Configure web-push with VAPID keys (only if they exist)
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
const webPushEnabled = !!(vapidPublicKey && vapidPrivateKey);

if (webPushEnabled) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@roomscore.com',
    vapidPublicKey,
    vapidPrivateKey
  );
  console.log('✅ Push notifications enabled');
} else {
  console.log('⚠️  Web push disabled (VAPID keys not configured); Expo native push remains available');
}

class PushNotificationService {
  static getNotificationType(payload) {
    const type = payload?.data?.notificationType || payload?.data?.type;
    return {
      new_task: 'room_task_created',
      task_completed: 'task_completed',
      new_message: 'direct_message',
      friend_request: 'friend_request',
      friend_accepted: 'friend_request_accepted',
      nudge: 'nudge_received',
      task_reminder: 'task_reminder',
    }[type] || type;
  }

  // Send push notification to a user
  static async sendToUser(userId, payload) {
    try {
      const notificationType = this.getNotificationType(payload);
      if (notificationType && !(await NotificationService.shouldDeliver(userId, notificationType, 'push'))) {
        return { success: false, reason: 'Blocked by notification preferences' };
      }
      const [user, devices] = await Promise.all([
        prisma.user.findUnique({
        where: { id: userId },
        select: { pushSubscription: true }
        }),
        prisma.pushDevice.findMany({
          where: { userId, enabled: true },
        }),
      ]);

      const legacy = user?.pushSubscription;
      const legacySubscription = typeof legacy === 'string' ? JSON.parse(legacy) : legacy;
      const subscriptions = devices.map(device => {
        const value = typeof device.subscription === 'string'
          ? JSON.parse(device.subscription)
          : device.subscription;
        if (webPushEnabled && value?.endpoint && value?.keys) {
          return { id: device.id, value };
        }
        if (
          (device.platform === 'android' || device.platform === 'ios') &&
          (device.token?.startsWith('ExponentPushToken[') || device.token?.startsWith('ExpoPushToken['))
        ) {
          return { id: device.id, value: { endpoint: device.token } };
        }
        return null;
      }).filter(Boolean);
      if (webPushEnabled && legacySubscription?.endpoint && legacySubscription?.keys &&
          !subscriptions.some(device => device.value.endpoint === legacySubscription.endpoint)) {
        subscriptions.push({ id: null, value: legacySubscription });
      }
      if (subscriptions.length === 0) {
        return { success: false, reason: 'No active subscription' };
      }

      const results = await Promise.all(subscriptions.map(async ({ id, value }) => {
        try {
          if (value.endpoint?.startsWith('ExponentPushToken[') || value.endpoint?.startsWith('ExpoPushToken[')) {
            // Expo uses a number for an app badge, while web push payloads use
            // `badge` as an image URL. Resolve the user's actual unread total
            // on the server so launchers that support badges stay in sync.
            const counts = await NotificationService.getUnreadSummary(userId);
            const image = payload.image;
            const expoPayload = Object.fromEntries(Object.entries({
              title: payload.title,
              body: payload.body,
              subtitle: payload.subtitle,
              data: payload.data,
              categoryId: payload.categoryId,
              ttl: payload.ttl,
              expiration: payload.expiration,
              mutableContent: payload.mutableContent,
              _contentAvailable: payload._contentAvailable,
            }).filter(([, value]) => value !== undefined));
            const type = this.getNotificationType(payload);
            const channelId = payload.channelId || (
              type === 'direct_message' || type === 'room_chat_message'
                ? 'krios-messages'
                : type === 'task_reminder' || type === 'streak_risk'
                  ? 'task-reminders'
                  : 'krios-activity'
            );
            const expoResponse = await fetch('https://exp.host/--/api/v2/push/send', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                to: value.endpoint,
                sound: 'default',
                priority: 'high',
                channelId,
                badge: Math.max(0, counts.total || 0),
                ...(image ? { richContent: { image } } : {}),
                ...expoPayload,
              }),
            });
            if (!expoResponse.ok) throw new Error(`Expo push returned ${expoResponse.status}`);
            const responseBody = await expoResponse.json();
            const ticket = Array.isArray(responseBody?.data) ? responseBody.data[0] : responseBody?.data;
            if (ticket?.status !== 'ok') {
              const providerCode = ticket?.details?.error;
              const error = new Error([
                ticket?.message || 'Expo rejected the push notification',
                providerCode ? `(${providerCode})` : null,
              ].filter(Boolean).join(' '));
              if (ticket?.details?.error === 'DeviceNotRegistered') {
                error.deviceNotRegistered = true;
              }
              throw error;
            }
            return true;
          }
          await webpush.sendNotification({
            endpoint: value.endpoint,
            keys: { p256dh: value.keys.p256dh, auth: value.keys.auth },
          }, JSON.stringify(payload));
          return true;
        } catch (error) {
          if ((error.deviceNotRegistered || error.statusCode === 404 || error.statusCode === 410) && id) {
            try {
              await prisma.pushDevice.delete({ where: { id } });
            } catch (cleanupError) {
              logger.warn('Failed to remove inactive push device');
            }
          }
          logger.warn(`Push delivery failed: ${error?.message || 'unknown error'}`);
          return false;
        }
      }));
      const delivered = results.filter(Boolean).length;
      logger.info(`Push notification accepted by ${delivered}/${results.length} devices`);
      return delivered > 0 ? { success: true } : { success: false, reason: 'Delivery failed' };
    } catch (error) {
      // If subscription is invalid, clear it
      if (error.statusCode === 410) {
        try {
          await prisma.user.update({ where: { id: userId }, data: { pushSubscription: null } });
        } catch (_) {}
      }
      logger.error('Error sending push notification');
      return { success: false, error: error.message };
    }
  }

  // Send push notification to multiple users
  static async sendToUsers(userIds, payload) {
    const results = [];
    
    for (const userId of userIds) {
      const result = await this.sendToUser(userId, payload);
      results.push({ userId, ...result });
    }

    return results;
  }

  // Notify new task created
  static async notifyNewTask(roomMembers, task, roomName, creatorUsername) {
    const payload = {
      title: `New Task in ${roomName}`,
      body: `${creatorUsername} created: ${task.title}`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: 'new-task',
      data: {
        type: 'room_task_created',
        roomId: task.roomId,
        roomName,
        taskId: task.id || task._id,
        taskTitle: task.title,
        url: `/rooms/${task.roomId}`
      }
    };

    return await this.sendToUsers(roomMembers, payload);
  }

  // Notify task completion
  static async notifyTaskCompletion(roomMembers, task, completedByUsername, roomName) {
    const payload = {
      title: `Task Completed in ${roomName}`,
      body: `${completedByUsername} completed: ${task.title}`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: 'task-completed',
      data: {
        type: 'task_completed',
        roomId: task.roomId,
        roomName,
        taskId: task.id || task._id,
        taskTitle: task.title,
        url: `/rooms/${task.roomId}`
      }
    };

    return await this.sendToUsers(roomMembers, payload);
  }

  // Notify new chat message
  static async notifyNewChat(roomMembers, senderUsername, messagePreview, roomName, roomId, messageId, senderId, mediaUrl, mediaType) {
    const payload = {
      title: `${senderUsername} in ${roomName}`,
      body: messagePreview,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `chat-${roomId}`,
      renotify: true,
      categoryId: 'message',
      image: mediaType === 'image' && /^https?:\/\//i.test(mediaUrl || '') ? mediaUrl : undefined,
      data: {
        type: 'room_chat_message',
        roomId,
        roomName,
        messageId,
        senderId,
        mediaType,
        url: `/rooms/${roomId}`
      }
    };

    return await this.sendToUsers(roomMembers, payload);
  }

  // Notify member joined room
  static async notifyMemberJoined(roomMembers, joinedUsername, roomName, roomId) {
    const payload = {
      title: `New Member in ${roomName}`,
      body: `${joinedUsername} joined the room`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: 'member-joined',
      data: {
        type: 'room_joined',
        roomId: roomId,
        url: `/rooms/${roomId}`
      }
    };

    return await this.sendToUsers(roomMembers, payload);
  }

  // Notify member left room
  static async notifyMemberLeft(roomMembers, leftUsername, roomName, roomId) {
    const payload = {
      title: `Member Left ${roomName}`,
      body: `${leftUsername} left the room`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: 'member-left',
      data: {
        type: 'room_left',
        roomId: roomId,
        url: `/rooms/${roomId}`
      }
    };

    return await this.sendToUsers(roomMembers, payload);
  }

  static async notifyMemberRemoved(recipientId, actorUsername, roomName, roomId, actorId) {
    return this.sendToUser(recipientId, {
      title: `Removed from ${roomName}`,
      body: `${actorUsername} removed you from the room.`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `room-member-removed-${roomId}`,
      data: {
        type: 'room_member_removed',
        roomId,
        roomName,
        senderId: actorId,
        url: '/rooms',
      },
    });
  }

  // Notify room deleted/disbanded
  static async notifyRoomDisbanded(roomMembers, roomName, roomId) {
    const payload = {
      title: `Room Disbanded`,
      body: `${roomName} has been disbanded by the owner`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: 'room-disbanded',
      data: {
        type: 'room_disbanded',
        roomId,
        roomName,
        url: '/rooms'
      }
    };

    return await this.sendToUsers(roomMembers, payload);
  }

  static async notifyTaskAssignment(recipientId, assignerUsername, taskTitle, roomName, roomId, taskId) {
    return this.sendToUser(recipientId, {
      title: `Task assigned in ${roomName}`,
      body: `${assignerUsername} assigned you: ${taskTitle}`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `task-assigned-${taskId}`,
      data: {
        type: 'room_task_assigned',
        roomId,
        roomName,
        taskId,
        taskTitle,
        url: `/rooms/${roomId}/tasks/${taskId}`,
      },
    });
  }

  static async notifyRoomThread(recipientIds, senderUsername, taskTitle, roomName, roomId, taskId, nodeId, isProof, senderId) {
    return this.sendToUsers(recipientIds, {
      title: isProof ? `Proof submitted in ${roomName}` : `${senderUsername} in ${taskTitle}`,
      body: isProof ? 'A new proof is ready for review.' : 'Open the task thread to reply.',
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `thread-${taskId}`,
      data: {
        type: isProof ? 'task_proof_submitted' : 'room_thread_message',
        roomId,
        roomName,
        taskId,
        taskTitle,
        nodeId,
        senderId,
        url: `/rooms/${roomId}/tasks/${taskId}`,
      },
    });
  }

  static async notifyReaction(recipientId, actorUsername, emoji, context) {
    const isRoom = Boolean(context.roomId);
    return this.sendToUser(recipientId, {
      title: `${actorUsername} reacted ${emoji}`,
      body: isRoom ? 'Reacted to your room message.' : 'Reacted to your message.',
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `reaction-${context.messageId}`,
      data: {
        type: 'reaction_received',
        roomId: context.roomId,
        friendId: context.friendId,
        messageId: context.messageId,
        senderId: context.actorId,
        senderUsername: actorUsername,
        emoji,
        url: isRoom ? `/rooms/${context.roomId}` : `/messages/${context.friendId}`,
      },
    });
  }

  static async notifyAchievement(recipientId, trophy) {
    return this.sendToUser(recipientId, {
      title: `Trophy unlocked: ${trophy.title || trophy.name || 'Achievement'}`,
      body: trophy.description || 'A new achievement is now yours.',
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `trophy-${trophy.id}`,
      data: {
        type: 'achievement_unlocked',
        trophyId: trophy.id,
        category: trophy.category,
        rarity: trophy.rarity,
        url: '/trophies',
      },
    });
  }

  static async createRichImage(data) {
    try {
      return await createNotificationImage(data);
    } catch (error) {
      logger.warn(`Rich notification image failed: ${error?.message || 'unknown error'}`);
      return undefined;
    }
  }

  static async notifyStreakMilestone(recipientId, username, streak) {
    const image = await this.createRichImage({
      type: 'milestone',
      name: username,
      streak,
    });
    return this.sendToUser(recipientId, {
      title: `${streak} days, still shining`,
      body: 'Your consistency just lit another constellation.',
      tag: `streak-milestone-${streak}`,
      image,
      data: {
        type: 'streak_milestone',
        streak,
        url: '/tasks',
      },
    });
  }

  static async notifyStreakRisk(recipientId, username, streak, hoursLeft = 3) {
    const image = await this.createRichImage({
      type: 'streak-risk',
      name: username,
      streak,
    });
    return this.sendToUser(recipientId, {
      title: 'The stars are about to go dark',
      body: `${hoursLeft} hours left. One task keeps your ${streak}-day streak alive.`,
      tag: `streak-risk-${recipientId}`,
      image,
      data: {
        type: 'streak_risk',
        streak,
        url: '/tasks',
      },
    });
  }

  static async notifyWeeklyRecap(recipientId, username, completed, total, weekKey) {
    const image = await this.createRichImage({
      type: 'recap',
      name: username,
      completed,
      total,
    });
    return this.sendToUser(recipientId, {
      title: 'Your week, mapped in the stars',
      body: `${completed} of ${total} planned tasks complete.`,
      tag: `weekly-recap-${weekKey}`,
      image,
      data: {
        type: 'weekly_recap',
        completed,
        total,
        weekKey,
        url: '/activity',
      },
    });
  }

  // Notify new direct message
  static async notifyDirectMessage(recipientId, senderUsername, messagePreview, senderId, messageId, mediaUrl, mediaType) {
    const payload = {
      title: `Message from ${senderUsername}`,
      body: messagePreview.length > 100 ? messagePreview.substring(0, 100) + '...' : messagePreview,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `dm-${senderId}`,
      renotify: true,
      categoryId: 'message',
      image: mediaType === 'image' && /^https?:\/\//i.test(mediaUrl || '') ? mediaUrl : undefined,
      data: {
        type: 'direct_message',
        notificationType: 'new_message',
        senderId,
        friendId: senderId,
        conversationId: senderId,
        chat_id: senderId,
        messageId,
        mediaType,
        url: senderId ? `/messages/${senderId}` : '/messages'
      }
    };

    return await this.sendToUser(recipientId, payload);
  }

  // Notify friend request received
  static async notifyFriendRequest(recipientId, senderUsername, senderId, requestId) {
    const payload = {
      title: 'New Friend Request',
      body: `${senderUsername} sent you a friend request`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: 'friend-request',
      categoryId: 'friend_request',
      data: {
        type: 'friend_request',
        friendId: senderId,
        senderId,
        requestId,
        url: '/friends'
      }
    };

    return await this.sendToUser(recipientId, payload);
  }

  // Notify friend request accepted
  static async notifyFriendAccepted(requesterId, accepterUsername, accepterId) {
    const payload = {
      title: 'Friend Request Accepted',
      body: `${accepterUsername} accepted your friend request`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: 'friend-accepted',
      data: {
        type: 'friend_request_accepted',
        friendId: accepterId,
        senderId: accepterId,
        url: '/friends'
      }
    };

    return await this.sendToUser(requesterId, payload);
  }

  // Notify task reminder
  static async notifyTaskReminder(userId, taskTitle, roomName, roomId) {
    const payload = {
      title: `Task Reminder`,
      body: `Don't forget to complete "${taskTitle}" in ${roomName}`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `task-reminder-${roomId}`,
      data: {
        type: 'task_reminder',
        roomId: roomId,
        url: `/rooms/${roomId}`
      }
    };

    return await this.sendToUser(userId, payload);
  }

  // Notify nudge to room members
  static async notifyNudge(recipientIds, senderUsername, roomName, roomId) {
    const payload = {
      title: `🔔 Nudge from ${roomName}`,
      body: `${senderUsername} reminded the room: Your orbit is waiting – don't forget today's tasks!`,
      icon: '/icon-192x192.png',
      badge: '/badge-72x72.png',
      tag: `nudge-${roomId}`,
      data: {
        type: 'nudge_received',
        roomId: roomId,
        url: `/rooms/${roomId}`
      }
    };

    return await this.sendToUsers(recipientIds, payload);
  }
}

module.exports = PushNotificationService;
