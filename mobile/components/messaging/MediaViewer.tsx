/**
 * MediaViewer — full-screen attachment preview.
 *
 * Tapping a photo used to call Linking.openURL, which on Android handed the URL
 * to Chrome: a browser tab with no back affordance, as if the link were
 * external. Images should open in place, like every messenger does.
 */
import React, { useState } from 'react';
import {
  ActivityIndicator, Modal, Pressable, StyleSheet, Text, View,
} from 'react-native';
import { Image } from 'expo-image';
import Animated, { FadeIn, FadeOut, ZoomIn, ZoomOut } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface MediaViewerProps {
  uri: string | null;
  mediaType?: 'image' | 'file' | null;
  fileName?: string | null;
  /** Same blurhash as the thumbnail, so the viewer is never blank while loading. */
  blurHash?: string | null;
  /** Low-quality derivative used when there is no blurhash. */
  placeholderUri?: string | null;
  onClose: () => void;
}

export default function MediaViewer({
  uri, mediaType, fileName, blurHash, placeholderUri, onClose,
}: MediaViewerProps) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  if (!uri) return null;

  // Deliberately no "open externally" affordance. It exposed the raw Cloudinary
  // URL, which both leaks where user media is hosted and breaks the illusion that
  // the attachment belongs to the conversation. Sharing is a separate action.
  const header = (
    <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
      <Pressable
        onPress={onClose}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Close preview"
        style={styles.iconBtn}
      >
        <Ionicons name="close" size={26} color="#fff" />
      </Pressable>
    </View>
  );

  if (mediaType === 'file') {
    // Documents have no in-app renderer. The only action is closing; opening
    // the raw URL is what used to leak the storage location.
    return (
      <Modal visible transparent animationType="fade" onRequestClose={onClose}>
        <View style={styles.backdrop}>
          {header}
          <View style={styles.filePanel}>
            <Ionicons name="document-text-outline" size={54} color="#94a3b8" />
            <Text style={styles.fileName} numberOfLines={2}>{fileName || 'Document'}</Text>
            <Text style={styles.fileHint}>
              No preview for this file type.
            </Text>
          </View>
        </View>
      </Modal>
    );
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        {header}
        <View style={styles.imageWrap}>
          {failed ? (
            <View style={styles.failedWrap}>
              <Ionicons name="image-outline" size={44} color="#64748b" />
              <Text style={styles.fileHint}>Image could not be loaded.</Text>
            </View>
          ) : (
            <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)} style={StyleSheet.absoluteFillObject}>
              <Animated.View entering={ZoomIn.duration(220)} exiting={ZoomOut.duration(160)} style={StyleSheet.absoluteFillObject}>
                <Image
                  source={{ uri }}
                  // Blurhash shows immediately rather than a blank frame.
                  placeholder={blurHash ? { blurhash: blurHash } : placeholderUri ? { uri: placeholderUri } : undefined}
                  contentFit="contain"
                  transition={220}
                  cachePolicy="memory-disk"
                  style={StyleSheet.absoluteFillObject}
                  onLoadEnd={() => setLoading(false)}
                  onError={() => { setLoading(false); setFailed(true); }}
                />
              </Animated.View>
            </Animated.View>
          )}
          {loading && !failed && (
            <View style={styles.loader} pointerEvents="none">
              <ActivityIndicator color="#fff" />
            </View>
          )}
        </View>
        <View style={[styles.footer, { paddingBottom: insets.bottom + 18 }]}>
          <Text style={styles.footerHint}>Pinch to zoom</Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: '#000' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  // 48dp tap target.
  iconBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  imageWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  loader: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  footer: { alignItems: 'center', paddingTop: 14 },
  footerHint: { color: 'rgba(255,255,255,0.55)', fontSize: 12 },
  filePanel: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 28 },
  fileName: { color: '#f1f5f9', fontSize: 16, fontWeight: '700', textAlign: 'center' },
  fileHint: { color: '#94a3b8', fontSize: 13, textAlign: 'center' },
  openBtn: {
    marginTop: 12,
    minHeight: 48,
    paddingHorizontal: 26,
    borderRadius: 24,
    backgroundColor: '#6366f1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  openBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  failedWrap: { alignItems: 'center', gap: 12 },
});
