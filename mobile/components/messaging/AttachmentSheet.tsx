/**
 * AttachmentSheet — shared photo/document picker for chat composers.
 *
 * The composer tray used to list five tiles that nothing handled. This sheet is
 * the real implementation behind the two kinds the schema stores, so every
 * composer that wires `onPlusPress` gets identical behaviour.
 *
 * Files always go to Cloudinary first: the backend rejects any mediaUrl that is
 * not a res.cloudinary.com URL, so a raw local file:// URI can never be sent.
 */
import React, { useRef, useState } from 'react';
import {
  View, Text, Modal, TouchableOpacity, StyleSheet, ActivityIndicator,
  Pressable, Image, TextInput,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import {
  uploadImage as uploadImageToCloudinary,
  uploadDocument as uploadDocumentToCloudinary,
  takeLastUploadBytes,
} from '../../services/cloudinaryService';
import { isNetworkOffline } from '../../services/api';

export interface PendingAttachment {
  /** Local file URI, used for the optimistic preview. */
  uri: string;
  /** Cloudinary URL, sent as mediaUrl. */
  mediaUrl: string;
  mediaType: 'image' | 'file';
  mediaName?: string;
  mediaSize?: number;
  /** Caption typed in the sheet. Sent as the message body. */
  caption?: string;
  /**
   * True when the device was offline: `mediaUrl` is empty and the caller must
   * queue the upload instead of sending.
   */
  deferred?: boolean;
}

interface AttachmentSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Resolves once the upload finishes; the sheet closes itself. */
  onPicked: (attachment: PendingAttachment) => void | Promise<void>;
  /** Destination folder in Cloudinary. */
  folder?: string;
  /** Text already in the composer; prefixed to the caption, like WhatsApp. */
  initialCaption?: string;
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;

export default function AttachmentSheet({
  visible, onClose, onPicked, folder = 'krios/chat', initialCaption = '',
}: AttachmentSheetProps) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState<'photo' | 'file' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Preview + caption stage. The picker hands back a local file instantly, so
  // the sheet opens here and the upload only starts once the user confirms —
  // which is what makes captions possible at all, and it avoids uploading a
  // photo the user then decides not to send.
  const [staged, setStaged] = useState<{ uri: string; kind: 'photo' | 'video' | 'file'; name?: string; size?: number } | null>(null);
  const [caption, setCaption] = useState('');
  const [uploading, setUploading] = useState(false);

  const fail = (message: string) => {
    setError(message);
    setBusy(null);
    setUploading(false);
  };

  const resetStage = () => {
    setStaged(null);
    setCaption('');
    setUploading(false);
  };

  // Discarding must always be possible. The previous guard refused to close while
  // an upload was in flight, so a hung or slow upload left the user trapped in
  // the sheet with no way out. The in-flight promise is abandoned instead; a
  // late resolution is ignored via the token below.
  const uploadToken = useRef(0);

  const close = () => {
    uploadToken.current += 1;
    setUploading(false);
    setStaged(null);
    setCaption('');
    onClose();
  };

  const pickPhoto = async (fromCamera: boolean) => {
    setBusy('photo');
    setError(null);
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();

      if (!perm.granted) {
        fail(fromCamera
          ? 'Camera permission is required. Enable it in Settings.'
          : 'Photo library permission is required.');
        return;
      }

      // No editing step: it added a round trip the user has to confirm twice.
      const result = fromCamera
        ? await ImagePicker.launchCameraAsync({ quality: 0.7, base64: false, exif: false })
        : await ImagePicker.launchImageLibraryAsync({
            quality: 0.7,
            base64: false,
            exif: false,
            mediaTypes: ['images', 'videos'],
          });

      setBusy(null);
      if (result.canceled || !result.assets?.[0]?.uri) return;
      const asset = result.assets[0];
      const isVideo = !fromCamera && asset.type === 'video';
      const size = asset.fileSize ?? 0;
      if (isVideo && size > MAX_FILE_BYTES) {
        fail('That video is larger than 10 MB.');
        return;
      }
      setStaged({
        uri: asset.uri,
        kind: isVideo ? 'video' : 'photo',
        name: isVideo ? asset.fileName ?? undefined : undefined,
        size: isVideo ? asset.fileSize : undefined,
      });
    } catch (e: any) {
      fail(e?.message || 'Could not open that.');
    }
  };

  const pickDocument = async () => {
    setBusy('file');
    setError(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        // Cloudinary raw uploads are used for anything that is not an image.
        copyToCacheDirectory: true,
        multiple: false,
      });

      setBusy(null);
      if (result.canceled || !result.assets?.[0]?.uri) return;

      const asset = result.assets[0];
      const size = asset.size ?? 0;
      if (size > MAX_FILE_BYTES) {
        fail('That file is larger than 10 MB.');
        return;
      }
      setStaged({ uri: asset.uri, kind: 'file', name: asset.name, size });
    } catch (e: any) {
      fail(e?.message || 'Could not open that document.');
    }
  };

/** Upload the staged file and hand it off with its caption. */
  const sendStaged = async () => {
    if (!staged || uploading) return;
    setUploading(true);
    setError(null);
    const token = ++uploadToken.current;

    // Whatever is in the composer leads, then the sheet's caption, so a typed
    // line plus a photo reads like one message rather than two.
    const typed = initialCaption.trim();
    const sheetCaption = caption.trim();
    const combined = [typed, sheetCaption].filter(Boolean).join('\n') || undefined;

    try {
      // Offline path: hand the local file to the caller, which writes the
      // message optimistically and queues the upload. Uploading here would
      // reject immediately and lose the photo the user just picked.
      if (isNetworkOffline()) {
        setUploading(false);
        resetStage();
        onPicked({
          uri: staged.uri,
          mediaUrl: '',
          mediaType: staged.kind === 'photo' ? 'image' : 'file',
          mediaName: staged.name,
          mediaSize: staged.size,
          caption: combined,
          deferred: true,
        });
        return;
      }

      const mediaUrl = staged.kind === 'photo'
        ? await uploadImageToCloudinary(staged.uri, folder)
        : await uploadDocumentToCloudinary(staged.uri, folder, staged.name);

      // The sheet may have been dismissed mid-upload; do not resurrect it.
      if (token !== uploadToken.current) return;

      await onPicked({
        uri: staged.uri,
        mediaUrl,
        mediaType: staged.kind === 'photo' ? 'image' : 'file',
        mediaName: staged.name,
        mediaSize: takeLastUploadBytes() ?? staged.size,
        caption: combined,
      });
      resetStage();
    } catch (e: any) {
      if (token !== uploadToken.current) return;
      fail(e?.message || 'Upload failed. Please try again.');
    }
  };

  const sheetBg = isDark ? '#14141f' : '#ffffff';
  const border = isDark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.08)';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => !busy && !staged && onClose()} />

        <View style={[styles.sheet, {
          backgroundColor: sheetBg,
          borderColor: border,
          paddingBottom: Math.max(insets.bottom + 12, 24),
        }]}>
          <View style={styles.headerRow}>
            <Text style={[styles.title, { color: colors.text }]}>
              {staged ? 'Add a caption' : 'Send'}
            </Text>
            {!busy && !uploading && (
              <TouchableOpacity onPress={close} hitSlop={10} accessibilityLabel="Close">
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            )}
          </View>

          {/* ── Staged file: preview + caption + send ── */}
          {staged ? (
            <View>
              <View style={[styles.previewBox, { borderColor: border, backgroundColor: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)' }]}>
                {staged.kind === 'photo' ? (
                  <Image source={{ uri: staged.uri }} style={styles.previewImage} resizeMode="cover" />
                ) : (
                  <>
                    <Ionicons
                      name={staged.kind === 'video' ? 'play-circle-outline' : 'document-text-outline'}
                      size={30}
                      color={colors.textSecondary}
                    />
                    <Text style={[styles.previewFileName, { color: colors.text }]} numberOfLines={1}>
                      {staged.name}
                    </Text>
                    {!!staged.size && (
                      <Text style={[styles.previewFileSize, { color: colors.textSecondary }]}>
                        {(staged.size / 1024 / 1024).toFixed(1)} MB
                      </Text>
                    )}
                  </>
                )}
              </View>

              <TextInput
                style={[
                  styles.captionInput,
                  {
                    backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)',
                    borderColor: border,
                    color: colors.text,
                  },
                ]}
                value={caption}
                onChangeText={setCaption}
                placeholder="Add a caption"
                placeholderTextColor={colors.textSecondary}
                multiline
                maxLength={300}
                editable={!uploading}
                accessibilityLabel="Attachment caption"
              />

              {error && <Text style={styles.error}>{error}</Text>}

              <View style={styles.stageActions}>
                <TouchableOpacity
                  style={[styles.stageButton, { borderColor: border }]}
                  onPress={resetStage}
                  disabled={uploading}
                  activeOpacity={0.75}
                  accessibilityLabel="Choose a different file"
                >
                  <Text style={[styles.stageButtonText, { color: colors.text }]}>Change</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.stageButton, { backgroundColor: colors.primary, borderColor: colors.primary }]}
                  onPress={sendStaged}
                  disabled={uploading}
                  activeOpacity={0.82}
                  accessibilityRole="button"
                >
                  {uploading ? (
                    <ActivityIndicator color="#fff" size="small" />
                  ) : (
                    <Text style={[styles.stageButtonText, { color: '#fff' }]}>Send</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          ) : (
          /* ── Source picker ── */
          <>
          <View style={styles.row}>
            <TouchableOpacity
              style={[styles.option, { borderColor: border }]}
              onPress={() => !busy && pickPhoto(false)}
              disabled={!!busy}
              activeOpacity={0.75}
              accessibilityLabel="Choose a photo or video from your library"
            >
              {busy === 'photo' ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <Ionicons name="images-outline" size={24} color="#8b5cf6" />
              )}
              <Text style={[styles.label, { color: colors.text }]}>Photo / video</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.option, { borderColor: border }]}
              onPress={() => !busy && pickPhoto(true)}
              disabled={!!busy}
              activeOpacity={0.75}
              accessibilityLabel="Take a photo with the camera"
            >
              {busy === 'photo' ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <Ionicons name="camera-outline" size={24} color="#6366f1" />
              )}
              <Text style={[styles.label, { color: colors.text }]}>Camera</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.option, { borderColor: border }]}
              onPress={() => !busy && pickDocument()}
              disabled={!!busy}
              activeOpacity={0.75}
              accessibilityLabel="Choose a document"
            >
              {busy === 'file' ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <Ionicons name="document-text-outline" size={24} color="#06b6d4" />
              )}
              <Text style={[styles.label, { color: colors.text }]}>Document</Text>
            </TouchableOpacity>
          </View>

          {error && (
            <Text style={styles.error}>{error}</Text>
          )}
          </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  previewBox: {
    height: 168,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    overflow: 'hidden',
    marginBottom: 12,
  },
  previewImage: {
    width: '100%',
    height: '100%',
  },
  previewFileName: {
    fontSize: 13,
    fontWeight: '600',
    maxWidth: '80%',
  },
  previewFileSize: {
    fontSize: 11,
  },
  captionInput: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 13,
    paddingTop: 11,
    paddingBottom: 11,
    fontSize: 14,
    minHeight: 62,
    maxHeight: 110,
    textAlignVertical: 'top',
  },
  stageActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  // 48dp minimum tap target, per platform guidance.
  stageButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stageButtonText: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 24,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
  },
  row: {
    flexDirection: 'row',
    gap: 12,
  },
  option: {
    flex: 1,
    alignItems: 'center',
    gap: 8,
    paddingVertical: 18,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
  },
  error: {
    marginTop: 14,
    fontSize: 12.5,
    color: '#ef4444',
    textAlign: 'center',
  },
});
