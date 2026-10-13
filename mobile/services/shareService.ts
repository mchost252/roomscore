/**
 * shareService — Android's native "share / open with" flows.
 *
 * For file attachments (image, PDF, document), we download to cache, then pass
 * the file:// URI to expo-sharing or platform share sheet. This ensures the OS
 * receives an actual file and not just a URL, so app choosers work correctly.
 *
 * `Linking.openURL` handed URLs to the browser, which both looked wrong and
 * leaked the Cloudinary location of user media. IntentLauncher raises a real
 * ACTION_VIEW chooser instead, so the user picks an app and the URL is never
 * rendered anywhere.
 *
 * iOS has no equivalent chooser, so sharing falls back to the platform share
 * sheet, which is the correct native behaviour there.
 */
import { Platform, Share } from 'react-native';
import * as IntentLauncher from 'expo-intent-launcher';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

/** Minimal extension → MIME map. Anything unknown becomes a generic blob. */
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  csv: 'text/csv',
  rtf: 'application/rtf',
  zip: 'application/zip',
  json: 'application/json',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
};

export function mimeFromName(nameOrUrl: string, fallback = '*/*'): string {
  const clean = nameOrUrl.split('?')[0].split('#')[0];
  const ext = clean.split('.').pop()?.toLowerCase();
  if (!ext || ext === clean) return fallback;
  return MIME_BY_EXT[ext] || fallback;
}

function safeFileName(fileName: string | null | undefined, url: string): string {
  const urlName = url.split('/').pop()?.split('?')[0];
  let name = (fileName || urlName || `attachment_${Date.now()}`)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim();
  if (!name || name === '.' || name === '..') {
    name = `attachment_${Date.now()}`;
  }
  return name;
}

/** Download a remote attachment to an app-private temporary file. */
async function downloadForSharing(url: string, fileName?: string | null): Promise<string> {
  if (!FileSystem.cacheDirectory) {
    throw new Error('Cache directory not available');
  }

  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return url;
  }

  const name = safeFileName(fileName, url);
  const localUri = `${FileSystem.cacheDirectory}${Date.now()}_${name}`;
  const result = await FileSystem.downloadAsync(url, localUri);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Attachment download failed with status ${result.status}`);
  }
  return result.uri;
}

/**
 * Opens the system app chooser for a file or URL.
 * Returns false when nothing on the device can handle it.
 */
export async function openWithChooser(
  url: string,
  mimeType: string,
  fileName?: string | null,
): Promise<boolean> {
  if (Platform.OS === 'android') {
    try {
      const localUri = await downloadForSharing(url, fileName);
      const contentUri = await FileSystem.getContentUriAsync(localUri);
      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: contentUri,
        type: mimeType,
        flags: 1,
      });
      return true;
    } catch (error) {
      console.warn('[shareService] Unable to open attachment with another app:', error);
      return false;
    }
  }

  // iOS: use native share sheet with downloaded file.
  try {
    const localUri = await downloadForSharing(url, fileName);
    await Sharing.shareAsync(localUri, { mimeType });
    return true;
  } catch (error) {
    console.warn('[shareService] Unable to open attachment share sheet:', error);
    return false;
  }
}

/**
 * Native share sheet — downloads file first if needed, then opens the share UI.
 * This ensures the OS receives an actual file and can pass it to the chosen app.
 */
export async function shareUrl(
  url: string,
  mimeType = '*/*',
  title = 'Share',
  fileName?: string | null,
): Promise<void> {
  const fileUri = Platform.OS === 'web' ? url : await downloadForSharing(url, fileName);

  // Use expo-sharing on native for better file support
  if (Platform.OS !== 'web') {
    const available = await Sharing.isAvailableAsync();
    if (available) {
      try {
        await Sharing.shareAsync(fileUri, {
          UTI: mimeType,
          mimeType,
          dialogTitle: title,
        });
        return;
      } catch (error) {
        console.warn('[shareService] expo-sharing failed:', error);
        // Fall through to platform Share
      }
    }
  }

  // Fallback: platform Share sheet (web and fallback)
  await Share.share({ url: fileUri, title });
}

/** Save an attachment in persistent, app-private Krios storage. */
export async function saveAttachmentToAppStorage(
  url: string,
  fileName?: string | null,
): Promise<'saved'> {
  if (Platform.OS === 'web') {
    throw new Error('Saving attachments to app storage is only available in the mobile app');
  }
  if (!FileSystem.documentDirectory) {
    throw new Error('Krios storage is not available on this device');
  }

  const name = safeFileName(fileName, url);
  const directory = `${FileSystem.documentDirectory}Krios/Attachments/`;
  const directoryInfo = await FileSystem.getInfoAsync(directory);
  if (!directoryInfo.exists) {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  }

  const destinationUri = `${directory}${Date.now()}_${name}`;
  try {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      const result = await FileSystem.downloadAsync(url, destinationUri);
      if (result.status < 200 || result.status >= 300) {
        throw new Error(`Attachment download failed with status ${result.status}`);
      }
    } else if (url.startsWith('file://')) {
      const sourceInfo = await FileSystem.getInfoAsync(url);
      if (!sourceInfo.exists) {
        throw new Error('The attachment is no longer available on this device');
      }
      await FileSystem.copyAsync({ from: url, to: destinationUri });
    } else {
      throw new Error('Attachment has an unsupported location');
    }
  } catch (error) {
    try {
      await FileSystem.deleteAsync(destinationUri, { idempotent: true });
    } catch (cleanupError) {
      console.warn('[shareService] Unable to remove incomplete saved attachment:', cleanupError);
    }
    throw error;
  }

  return 'saved';
}

export async function shareAttachment(
  url: string,
  mediaType: 'image' | 'file' | null | undefined,
  fileName?: string | null,
): Promise<void> {
  const mimeType = mimeFromName(
    fileName || url,
    mimeFromName(url, mediaType === 'image' ? 'image/*' : '*/*'),
  );
  const title = fileName || (mediaType === 'image' ? 'Share photo' : 'Share attachment');
  try {
    await shareUrl(url, mimeType, title, fileName);
  } catch (error) {
    console.warn('[shareService] Attachment sharing failed:', error);
    throw error;
  }
}

export async function shareText(text: string, title = 'Share'): Promise<void> {
  await Share.share({ message: text, title }).catch(() => {});
}

/** Chooses the right verb for an attachment: share it out, or view it. */
export async function openAttachment(
  url: string,
  mediaType: 'image' | 'file',
  fileName?: string | null,
): Promise<'shared' | 'opened' | 'failed'> {
  const mime = mediaType === 'image'
    ? mimeFromName(url, 'image/*')
    : mimeFromName(fileName || url, mimeFromName(url));

  const shared = await openWithChooser(url, mime, fileName);
  return shared ? 'opened' : 'failed';
}