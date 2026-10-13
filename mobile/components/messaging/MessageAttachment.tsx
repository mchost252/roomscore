/**
 * MessageAttachment — renders the photo / document carried by a chat message.
 *
 * Both message surfaces (1:1 and room) share ChatBubble, so this is the single
 * place attachments are drawn. Images render as a tappable preview; documents
 * render as a chip that opens the file, because a document has no inline
 * preview worth showing.
 */
import React, { memo, useState } from 'react';
import {
ActivityIndicator, Alert, Dimensions, StyleSheet, Text, TouchableOpacity, View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import MediaViewer from './MediaViewer';
import { openAttachment } from '../../services/shareService';

const { width: screenWidth } = Dimensions.get('window');

const MAX_PREVIEW_WIDTH = 240;
/** Portrait-biased, like a phone photo. */
const PREVIEW_ASPECT = 0.75;

export interface MessageAttachmentData {
  mediaUrl?: string | null;
  mediaType?: 'image' | 'file' | null;
  mediaName?: string | null;
  mediaSize?: number | null;
}

interface MessageAttachmentProps extends MessageAttachmentData {
  isMine: boolean;
  width?: number;
  /** True when a caption follows the media, so only then is bottom space added. */
  hasCaption?: boolean;
  /**
   * Long-press is forwarded so the image participates in the message action
   * sheet (reply/react/delete) like any other message. A nested TouchableOpacity
   * consumes the gesture, so without this the bubble's own long-press never
   * fired for media.
   */
  onLongPress?: () => void;
  /**
   * Blurhash placeholder. Without one the frame is empty grey while the bytes
   * download, which reads as a broken message.
   */
  blurHash?: string | null;
}

/**
 * A tiny low-quality version of a Cloudinary image, used as the placeholder.
 *
 * This stands in for a blurhash: no encoder is installed, and fetching a 10px
 * wide derivative costs almost nothing while still showing the real colours
 * rather than an empty grey box. Non-Cloudinary URLs get no placeholder.
 */
function thumbnailUrl(url: string): string | null {
  // Only image resources accept this transformation; a raw (document) URL would
  // return a 404 if transformed.
  if (!url.includes('/image/upload/')) return null;
  return url.replace('/image/upload/', '/image/upload/w_16,q_15,e_blur:200/');
}

/**
 * A short descriptor for a message carrying media.
 *
 * Used for reply previews: an attachment has no text, so quoting one produced
 * an empty quoted bubble.
 */
export function attachmentLabel(media?: {
  media_type?: 'image' | 'file' | null;
  media_name?: string | null;
}): string {
  if (media?.media_type === 'image') return 'Photo';
  if (media?.media_type === 'file') return media.media_name || 'Document';
  return '';
}

export function formatBytes(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Word-wrap a filename without letting one long token blow out the chip. */
function shortName(name?: string | null): string {
  if (!name) return 'Document';
  return name.length > 42 ? `${name.slice(0, 39)}...` : name;
}

function MessageAttachment({
  mediaUrl, mediaType, mediaName, mediaSize, isMine, width, hasCaption = false,
  onLongPress, blurHash,
}: MessageAttachmentProps) {
  const { isDark } = useTheme();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [openingFile, setOpeningFile] = useState(false);
  // Full-screen preview instead of handing the URL to the browser.
  const [viewing, setViewing] = useState(false);

  if (!mediaUrl) return null;

    // A definite width in px, derived from the screen, and an aspect ratio for
  // the height. `width: '100%'` cannot work here: the bubble is shrink-to-fit,
  // so a percentage resolved against its own max width and, paired with a fixed
  // height, collapsed the photo into a sliver.
  const previewWidth = Math.min(Math.round(screenWidth * 0.56), 240);
  const sizeLabel = formatBytes(mediaSize);
  // Blurhash when the server stored one, otherwise a Cloudinary thumbnail.
  const thumb = mediaType === 'image' ? thumbnailUrl(mediaUrl) : null;
  const placeholder = blurHash ? { blurhash: blurHash } : thumb ? { uri: thumb } : undefined;
  const handleOpenFile = async () => {
    if (openingFile) return;
    setOpeningFile(true);
    try {
      const result = await openAttachment(mediaUrl, 'file', mediaName);
      if (result === 'failed') {
        Alert.alert(
          'Unable to open file',
          'No app could open this file. Try saving it to your device from the attachment actions.',
        );
      }
    } catch (error) {
      console.warn('[MessageAttachment] Unable to open attachment:', error);
      Alert.alert('Unable to open file', 'Please try again.');
    } finally {
      setOpeningFile(false);
    }
  };

  if (mediaType === 'image') {
    if (failed) {
      return (
        <TouchableOpacity
          activeOpacity={1}
          onLongPress={onLongPress}
          delayLongPress={350}
          style={[styles.imageWrapper, isMine ? styles.imageWrapperMine : null, hasCaption ? styles.imageWrapperWithCaption : null]}
          accessibilityRole="button"
          accessibilityLabel="Image unavailable"
        >
          <View style={[styles.imageFrame, { width: previewWidth, height: 140, backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)' }]}>
            <Ionicons name="image-outline" size={22} color={isDark ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.35)'} />
            <Text style={[styles.failedLabel, { color: isDark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.4)' }]}>
              Image unavailable
            </Text>
          </View>
        </TouchableOpacity>
      );
    }

    return (
      <>
      <TouchableOpacity
        activeOpacity={0.9}
        // Opens the in-app viewer. Tapping the message body must NOT do this —
        // only the attachment itself.
        onPress={() => setViewing(true)}
        onLongPress={onLongPress}
        delayLongPress={350}
        style={[
          styles.imageWrapper,
          isMine ? styles.imageWrapperMine : null,
          hasCaption ? styles.imageWrapperWithCaption : null,
        ]}
        accessibilityRole="imagebutton"
        accessibilityLabel="Photo attachment, tap to open"
      >
        <Image
          source={{ uri: mediaUrl }}
          style={[
            styles.image,
            { width: previewWidth, backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)' },
          ]}
          // Blurred stand-in resolves almost instantly, so the frame is never empty.
          placeholder={placeholder}
          contentFit="cover"
          // Short crossfade from the blurred thumbnail to the real image, so the
          // swap is felt but not jarring.
          transition={180}
          cachePolicy="memory-disk"
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onError={() => { setLoading(false); setFailed(true); }}
        />

        {/* Download in progress: a spinner over the blurred placeholder, so the
            wait is legible instead of looking like a stuck image. */}
        {loading && (
          <View style={styles.imageOverlay} pointerEvents="none">
            <ActivityIndicator color="#fff" size="small" />
          </View>
        )}

        {sizeLabel && (
          <View style={styles.sizeBadge} pointerEvents="none">
            <Text style={styles.sizeBadgeText}>{sizeLabel}</Text>
          </View>
        )}
      </TouchableOpacity>

      <MediaViewer
        uri={viewing ? mediaUrl : null}
        mediaType="image"
        blurHash={blurHash}
        placeholderUri={thumb}
        onClose={() => setViewing(false)}
      />
      </>
    );
  }

  // Document chip.
  // These must be readable with or without a bubble behind them. The previous
  // version tinted the label white for "mine", which is invisible on a light
  // surface when the chip is rendered bare (no caption). Owning its own
  // contrast removes that dependency on the bubble entirely.
  const chipBg = isDark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.06)';
  const chipText = isDark ? '#f1f5f9' : '#0f172a';
  const chipSub = isDark ? 'rgba(255,255,255,0.55)' : 'rgba(15,23,42,0.5)';

  return (
    <>
      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => { void handleOpenFile(); }}
        onLongPress={onLongPress}
        delayLongPress={350}
        style={[styles.docChip, { backgroundColor: chipBg, maxWidth: previewWidth, marginBottom: hasCaption ? 2 : 0 }]}
        accessibilityRole="button"
        accessibilityLabel={`Document attachment${mediaName ? `: ${mediaName}` : ''}, tap to open with another app`}
      >
        <View style={styles.docIcon}>
          {openingFile
            ? <ActivityIndicator size="small" color="#06b6d4" />
            : <Ionicons name="document-text" size={18} color="#06b6d4" />}
        </View>
        <View style={styles.docText}>
          <Text style={[styles.docName, { color: chipText }]} numberOfLines={1}>
            {shortName(mediaName)}
          </Text>
          {sizeLabel && (
            <Text style={[styles.docSize, { color: chipSub }]} numberOfLines={1}>
              {sizeLabel}
            </Text>
          )}
        </View>
      </TouchableOpacity>
    </>
  );
}

const styles = StyleSheet.create({
  // Spinner over the blurred placeholder while the full image downloads.
  imageOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Data cost, so the user knows what the photo costs before opening it.
  sizeBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  sizeBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '700',
  },
  // No trailing gap unless a caption follows, so a standalone photo sits tight
  // against its timestamp instead of floating above dead space. Corners are
  // barely rounded and unbordered — the media itself should define the edge.
  imageWrapper: {
    alignSelf: 'flex-start',
    borderRadius: 6,
    overflow: 'hidden',
  },
  imageWrapperMine: {
    alignSelf: 'flex-end',
  },
  // A caption renders inside the bubble, so the bubble's own padding is the gap.
// Anything added here compounds with it and reads as a double margin.
  imageWrapperWithCaption: {
    marginBottom: 2,
  },
  image: {
    width: '100%',
    // Height follows the width, so the bubble hugs the photo and the caption
    // sits directly under it instead of a fixed block of dead space.
    aspectRatio: PREVIEW_ASPECT,
    borderRadius: 6,
  },
  imageFrame: {
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  failedLabel: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  // Tight on every side: the chip sits inside a bubble that already has padding,
// so any extra inset here reads as a gap inside the bubble.
  docChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 5,
    paddingHorizontal: 7,
    borderRadius: 7,
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  docIcon: {
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(6,182,212,0.15)',
  },
  docText: {
    flex: 1,
    minWidth: 0,
  },
  docName: {
    fontSize: 13,
    fontWeight: '600',
  },
  docSize: {
    fontSize: 11,
    marginTop: 1,
  },
});

export default memo(MessageAttachment);
