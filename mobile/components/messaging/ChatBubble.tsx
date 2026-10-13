import React, { memo, useCallback } from 'react';
import { Text, StyleSheet, TouchableOpacity, View, Pressable, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import { useBubbleStore } from '../../src/store/useBubbleStore';
import { LocalDirectMessage } from '../../services/sqliteService';
import MinimalBubble from './MinimalBubble';
import {
  GlassBubble,
  NeonBubble,
  GradientBubble,
  OutlineBubble,
  ShadowBubble,
  PixelBubble,
  CosmicBubble,
} from './BubbleStyles';
import MessageRow, { Reaction } from './MessageRow';
import ReactionPicker from './ReactionPicker';
import MessageAttachment, { attachmentLabel } from './MessageAttachment';
import ReplyJump from './ReplyJump';
import messageService from '../../services/messageService';

interface ChatBubbleProps {
  message: LocalDirectMessage;
  isMine: boolean;
  showTimestamp?: boolean;
  onRetry?: (msg: LocalDirectMessage) => void;
  onReply?: (msg: LocalDirectMessage) => void;
  onLongPress?: (msg: LocalDirectMessage) => void;
  onAttachmentLongPress?: (msg: LocalDirectMessage) => void;
  /**
   * Scrolls to a quoted message and flashes it. Only the reply strip calls
   * this â€” tapping the message body must do nothing.
   */
  onJumpToReply?: (replyToId: string) => void;
  /** Highlights this message while it is the jump target. */
  highlighted?: boolean;
  reactions?: Reaction[];
  onReaction?: (emoji: string) => void;
  senderName?: string;
  senderAvatar?: string | null;
}

const ACCENT_COLOR = '#6366f1';

function BubbleContent({
  message,
  isMine,
  isDark,
  onMediaLongPress,
  onJumpToReply,
}: {
  message: LocalDirectMessage;
  isMine: boolean;
  isDark: boolean;
  onMediaLongPress?: () => void;
  onJumpToReply?: (replyToId: string) => void;
}) {
  // A reply to a photo or document has no text, so fall back to a label â€”
  // otherwise the quoted preview rendered as an empty bubble.
  const replyPreviewText = message.reply_to_text?.trim()
    || attachmentLabel({
      media_type: (message as any).reply_to_media_type ?? null,
      media_name: (message as any).reply_to_media_name ?? null,
    });
  const hasReply = !!replyPreviewText;
  const isFailed = message.status === 'failed';
  const hasCaption = !!message.content?.trim();
  const hasMedia = !!message.media_url;

  // SQLite stores the flag as an integer, while the room path uses a boolean, so
  // both shapes are accepted. Only incoming messages can be labelled: the server
  // leaves `forwarded` false when you forward your own message.
  const showForwarded = !isMine && (
    message.forwarded === 1 || (message as any).forwarded === true
  );
  const rawCount = (message as any).forwardCount ?? (message as any).forward_count ?? 0;
  const forwardCount = typeof rawCount === 'number' ? rawCount : 0;

  const textColor = isMine ? '#ffffff' : isDark ? '#f1f5f9' : '#1e293b';
  const replyTextColor = isMine
    ? 'rgba(255,255,255,0.7)'
    : isDark
    ? 'rgba(255,255,255,0.5)'
    : 'rgba(0,0,0,0.45)';
  // Muted on purpose: the label is context, not content, so it must never compete
  // with the message text for attention.
  const forwardedColor = isMine
    ? 'rgba(255,255,255,0.6)'
    : isDark
    ? 'rgba(255,255,255,0.45)'
    : 'rgba(0,0,0,0.4)';

  return (
    <>
      {/* Reply strip. Tapping it jumps to the quoted message; the bubble
          itself stays inert, matching WhatsApp. */}
      {hasReply && (
        <View
          style={[
            styles.replyPreview,
            {
              backgroundColor: isMine
                ? 'rgba(255,255,255,0.12)'
                : isDark
                ? 'rgba(99,102,241,0.1)'
                : 'rgba(99,102,241,0.06)',
              borderLeftColor: isMine ? 'rgba(255,255,255,0.3)' : ACCENT_COLOR,
            },
          ]}
        >
          {onJumpToReply ? (
            <ReplyJump
              replyToId={message.reply_to_id}
              replyToText={message.reply_to_text}
              replyToMediaType={message.reply_to_media_type}
              replyToMediaName={message.reply_to_media_name}
              onJump={onJumpToReply}
            />
          ) : (
            <Text
              style={[styles.replyText, { color: replyTextColor }]}
              numberOfLines={1}
            >
              {replyPreviewText}
            </Text>
          )}
        </View>
      )}

      {/* "Forwarded" sits above the content, the way WhatsApp marks a message
          someone else wrote. The server leaves `forwarded` false when you forward
          your own message, so your own forwards stay unlabelled. */}
      {showForwarded && (
        <View style={styles.forwardedRow}>
          <Ionicons
            name="arrow-redo-outline"
            size={11}
            color={forwardedColor}
          />
          <Text style={[styles.forwardedText, { color: forwardedColor }]}>
            {forwardCount > 4 ? 'Forwarded many times' : 'Forwarded'}
          </Text>
        </View>
      )}

      {/* Attachment renders above the text so a caption sits under the media. */}
      <MessageAttachment
        mediaUrl={message.media_url}
        mediaType={message.media_type}
        mediaName={message.media_name}
        mediaSize={message.media_size}
        isMine={isMine}
        hasCaption={hasCaption}
        onLongPress={onMediaLongPress}
        blurHash={(message as any).blur_hash ?? (message as any).blurHash ?? null}
      />

      {/* Media bubbles have no side padding, so a caption carries its own inset
          and stays aligned with the text bubbles above it. Guarded on hasMedia:
          rendering this unconditionally printed every message's text twice. */}
      {hasMedia && hasCaption && (
        <View style={[styles.captionUnderMedia, styles.captionInset]}>
          <Text style={[styles.content, { color: textColor }]}>
            {message.content}
          </Text>
        </View>
      )}

      {/* Text-only message: the bubble already provides the inset. */}
      {!hasMedia && !!message.content && (
        <Text style={[styles.content, { color: textColor }]}>
          {message.content}
        </Text>
      )}

      {/* Failed retry hint */}
      {isFailed && isMine && (
        <View style={styles.failedRow}>
          <Text style={styles.failedText}>Tap to retry</Text>
        </View>
      )}
    </>
  );
}

function ChatBubble({
  message,
  isMine,
  showTimestamp = true,
  onRetry,
  onReply,
  onLongPress,
  onAttachmentLongPress,
  onJumpToReply,
  highlighted = false,
  reactions,
  onReaction,
  senderName,
  senderAvatar,
}: ChatBubbleProps) {
  const { isDark } = useTheme();
  const selectedStyle = useBubbleStore((s) => s.selectedStyle);
  // Media bubbles hug the attachment, so the bubble drops its side padding.
  const hasMedia = !!message.media_url;
  const [pickerVisible, setPickerVisible] = React.useState(false);

  // Listen for global picker close events (e.g., scroll in chat)
  React.useEffect(() => {
    const unsub = messageService.on('picker:close_all', () => setPickerVisible(false));
    return () => unsub();
  }, []);

  const handleLongPress = useCallback(() => {
    messageService.emit('picker:close_all');
    if (onLongPress) {
      onLongPress(message);
      return;
    }
    setPickerVisible(true);
  }, [message, onLongPress]);

  const handleAttachmentLongPress = useCallback(() => {
    messageService.emit('picker:close_all');
    if (onAttachmentLongPress) {
      onAttachmentLongPress(message);
      return;
    }
    handleLongPress();
  }, [handleLongPress, message, onAttachmentLongPress]);

  const handlePress = useCallback(() => {
    messageService.emit('picker:close_all');
    setPickerVisible(false);
    if (message.status === 'failed' && onRetry) {
      onRetry(message);
    }
  }, [message, onRetry]);

  // A photo defines its own edges, so a bubble around it stacks a second rounded
  // frame and reads as heavy chrome. A document does not: its chip is drawn with
  // its own readable colours either way, so an uncaptioned one goes bare too.
  // MessageAttachment is responsible for staying legible without a bubble.
  const isMediaOnly = !!message.media_url && !message.content?.trim();

  const content = (
    <BubbleContent
      message={message}
      isMine={isMine}
      isDark={isDark}
      onMediaLongPress={handleAttachmentLongPress}
      onJumpToReply={onJumpToReply}
    />
  );

  // Media-only messages skip the decorated bubble â€” but they still go through
  // MessageRow so they stay right-aligned with the sender's own colour and
  // metadata. Returning a bare view here dropped both.
  const renderBubble = () => {
    if (isMediaOnly) {
      return (
        <View style={[styles.bareMedia, isMine ? styles.bareMediaMine : styles.bareMediaTheirs]}>
          {content}
        </View>
      );
    }
    switch (selectedStyle) {
      case 'glass':
        return <GlassBubble isMine={isMine} media={hasMedia}>{content}</GlassBubble>;
      case 'neon':
        return <NeonBubble isMine={isMine} media={hasMedia}>{content}</NeonBubble>;
      case 'gradient':
        return <GradientBubble isMine={isMine} media={hasMedia}>{content}</GradientBubble>;
      case 'outline':
        return <OutlineBubble isMine={isMine} media={hasMedia}>{content}</OutlineBubble>;
      case 'shadow':
        return <ShadowBubble isMine={isMine} media={hasMedia}>{content}</ShadowBubble>;
      case 'pixel':
        return <PixelBubble isMine={isMine} media={hasMedia}>{content}</PixelBubble>;
      case 'cosmic':
        return <CosmicBubble isMine={isMine} media={hasMedia}>{content}</CosmicBubble>;
      case 'flame':
        // Flame is reserved for experimentation â€” renders minimal until implemented
        return <MinimalBubble isMine={isMine} media={hasMedia}>{content}</MinimalBubble>;
      case 'minimal':
      default:
        return <MinimalBubble isMine={isMine} media={hasMedia}>{content}</MinimalBubble>;
    }
  };

  return (
    // Flash wrapper: a brief accent wash marks the message a reply jumped to.
    <View style={[styles.rootWrap, highlighted && styles.highlighted]} pointerEvents="box-none">
      {!isMine && (senderName || senderAvatar) && (
        <View style={styles.sender}>
          {!!senderAvatar && <Image source={{ uri: senderAvatar }} style={styles.senderAvatar} />}
          <Text style={styles.senderName} numberOfLines={1}>{senderName || 'Member'}</Text>
        </View>
      )}
      <TouchableOpacity
        activeOpacity={0.85}
        onLongPress={handleLongPress}
        onPress={handlePress}
      >
        <MessageRow
          isMine={isMine}
          status={message.status}
          timestamp={message.created_at}
          showTimestamp={showTimestamp}
          reactions={reactions}
        >
          {renderBubble()}
        </MessageRow>
      </TouchableOpacity>
      {pickerVisible && (
        <Pressable
          style={{
            position: 'absolute',
            top: -100,
            left: -50,
            right: -50,
            bottom: -200,
            zIndex: 9998,
          }}
          onPress={() => setPickerVisible(false)}
          accessible={false}
        />
      )}
      <View style={[styles.pickerOverlay, pickerVisible ? { zIndex: 9999 } : {}]}>
        <ReactionPicker
          visible={pickerVisible}
          selected={(reactions || []).find(r => r.reacted)?.emoji || null}
          onSelect={async (emoji: string) => {
            setPickerVisible(false);
            if (onReaction) {
              onReaction(emoji);
              return;
            }
            const msgId = message.id || message.local_id;
            if (!msgId) return;
            try {
              const selected = (reactions || []).find(r => r.reacted)?.emoji || null;
              if (selected === emoji) {
                await messageService.removeMessageReaction(msgId, emoji);
              } else {
                await messageService.addMessageReaction(msgId, emoji);
              }
            } catch (e) {
              console.warn('Reaction toggle failed:', e);
            }
          }}
        />
      </View>
    </View>
  );
}

export default memo(ChatBubble, (prevProps, nextProps) => {
  const reactionsEqual = (a?: Reaction[], b?: Reaction[]) => {
    if (a === b) return true;
    const sa = (a || []).map(r => `${r.emoji}:${r.count}:${r.reacted ? 1 : 0}`).join(',');
    const sb = (b || []).map(r => `${r.emoji}:${r.count}:${r.reacted ? 1 : 0}`).join(',');
    return sa === sb;
  };

  return (
    prevProps.message.id === nextProps.message.id &&
    prevProps.message.status === nextProps.message.status &&
    prevProps.message.content === nextProps.message.content &&
    prevProps.isMine === nextProps.isMine &&
    prevProps.showTimestamp === nextProps.showTimestamp &&
    reactionsEqual(prevProps.reactions, nextProps.reactions)
  );
});

const styles = StyleSheet.create({
  // Bare media wrapper. Mirrors the bubble alignment so an image you sent sits
  // on the same side as your text does, without the extra rounded frame.
  // Light mode gets a faint tint behind it: on a pale background a bare photo
  // had no anchor and read as if it belonged to nobody.
  /**
   * Uncaptioned media renders without a bubble, so nothing supplies the inset the
   * bubble's own horizontal padding would have. Without this, images sat hard
   * against the screen edge while captioned media and text lined up further in.
   * 14 matches MinimalBubble's paddingHorizontal, which is what defines the text
   * bubble's text line.
   */
  bareMedia: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingHorizontal: 14,
  },
  bareMediaMine: {
    alignSelf: 'flex-end',
  },
  bareMediaTheirs: {
    alignSelf: 'flex-start',
  },
  // Caption inset for edge-to-edge media bubbles, matching the text bubbles'
  // horizontal padding so captions line up with plain messages.
  captionUnderMedia: {
    paddingHorizontal: 11,
    paddingTop: 5,
    paddingBottom: 6,
  },
  captionInset: {
    paddingHorizontal: 11,
  },
  // Flash target for reply jumps. Rounded and inset so the accent reads as a
  // highlight behind the bubble rather than a border around it.
  rootWrap: {
    borderRadius: 14,
  },
  highlighted: {
    backgroundColor: 'rgba(99,102,241,0.22)',
  },
  sender: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginLeft: 18,
    marginBottom: 2,
  },
  senderAvatar: { width: 20, height: 20, borderRadius: 10 },
  senderAvatarFallback: { width: 20, height: 20, borderRadius: 10, backgroundColor: '#64748b' },
  senderName: { fontSize: 11, fontWeight: '600', color: '#64748b' },
  replyPreview: {
    borderLeftWidth: 2,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 6,
  },
replyText: {
    fontSize: 12.5,
    fontWeight: '500',
  },

  forwardedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    // Aligns with the body text rather than the bubble edge. Media bubbles carry
    // no side padding, so the label supplies the inset the text would have had.
    paddingHorizontal: 2,
    paddingBottom: 3,
  },
  forwardedText: {
    fontSize: 11,
    fontStyle: 'italic',
    fontWeight: '500',
    letterSpacing: 0.1,
  },
  content: {
    fontSize: 15.5,
    lineHeight: 21,
    letterSpacing: -0.1,
  },
  failedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  pickerOverlay: {
    position: 'absolute',
    bottom: 30,
    left: 20,
    right: 20,
    zIndex: 9999,
    alignItems: 'center',
  },
  failedText: {
    fontSize: 10,
    color: '#ef4444',
    fontWeight: '600',
  },
});
