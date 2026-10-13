import { Platform } from 'react-native';
import {
  CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_UPLOAD_PRESET,
  CLOUDINARY_UPLOAD_URL,
  CLOUDINARY_DELETE_URL,
} from '../constants/config';

export interface CloudinaryUploadResult {
  secure_url: string;
  public_id: string;
  width: number;
  height: number;
  format: string;
  /** Stored byte size, used to show the user what the attachment costs. */
  bytes?: number;
}

export function isCloudinaryUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false;

  try {
    const url = new URL(value);
    return (
      url.hostname === 'res.cloudinary.com' &&
      url.pathname.includes('/image/upload/')
    );
  } catch {
    return false;
  }
}

export async function uploadImage(fileUri: string, folder: string): Promise<string> {
  try {
    if (!fileUri || typeof fileUri !== 'string') {
      throw new Error('An image file URI is required');
    }
    if (fileUri.startsWith('data:') || /^[A-Za-z0-9+/]+=*$/.test(fileUri)) {
      throw new Error('Base64 image data is not accepted; provide a file URI');
    }

    const ext = fileUri.split('.').pop()?.toLowerCase() || 'jpg';
    const mimeType =
      ext === 'png'
        ? 'image/png'
        : ext === 'gif'
          ? 'image/gif'
          : ext === 'webp'
            ? 'image/webp'
            : 'image/jpeg';

    const formData = new FormData();
    formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
    formData.append('folder', folder);
    formData.append('quality', 'auto');
    formData.append('fetch_format', 'auto');

    if (Platform.OS === 'web') {
      const response = await fetch(fileUri);
      const blob = await response.blob();
      formData.append('file', blob, `upload.${ext}`);
    } else {
      formData.append('file', {
        uri: fileUri,
        type: mimeType,
        name: `upload.${ext}`,
      } as any);
    }

    const response = await fetch(CLOUDINARY_UPLOAD_URL, {
      method: 'POST',
      body: formData as any,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Cloudinary upload failed: ${response.status} ${errorText}`);
    }

    const result: CloudinaryUploadResult = await response.json();
    if (!isCloudinaryUrl(result.secure_url)) {
      throw new Error('Cloudinary returned an invalid secure URL');
    }
    // Surfaced so the bubble can show the data cost before anyone taps.
    lastUploadBytes = typeof result.bytes === 'number' ? result.bytes : null;
    return result.secure_url;
  } catch (error: any) {
    console.error('[cloudinaryService] Upload failed:', error);
    throw new Error(error.message || 'Failed to upload image');
  }
}

const RAW_UPLOAD_URL = CLOUDINARY_UPLOAD_URL.replace('/image/upload', '/raw/upload');

/**
 * Byte size of the most recent successful upload.
 *
 * The picker reports a local size for documents, but an image goes through a
 * resize before it is sent, so the stored size differs from what the user chose.
 * Cloudinary reports the real figure after the fact; reading it here lets the
 * attachment show the true cost.
 */
let lastUploadBytes: number | null = null;

export function takeLastUploadBytes(): number | null {
  const bytes = lastUploadBytes;
  lastUploadBytes = null;
  return bytes;
}

/**
 * Upload a non-image attachment (PDF, doc, text, etc.) as a Cloudinary "raw"
 * resource. Raw assets are served verbatim from res.cloudinary.com, which is
 * what the backend's Cloudinary-only mediaUrl check requires.
 */
export async function uploadDocument(
  fileUri: string,
  folder: string,
  fileName?: string | null,
): Promise<string> {
  try {
    if (!fileUri || typeof fileUri !== 'string') {
      throw new Error('A file URI is required');
    }

    const uriName = fileUri.split('/').pop()?.split('?')[0] || 'document';
    const name = (fileName || uriName).replace(/[\\/]/g, '_');
    const extension = name.split('.').pop()?.toLowerCase();
    const mimeType = extension === 'mp4'
      ? 'video/mp4'
      : extension === 'mov'
        ? 'video/quicktime'
        : extension === 'm4v'
          ? 'video/x-m4v'
          : extension === 'webm'
            ? 'video/webm'
            : 'application/octet-stream';

    const formData = new FormData();
    formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
    formData.append('folder', folder);

    if (Platform.OS === 'web') {
      const response = await fetch(fileUri);
      const blob = await response.blob();
      formData.append('file', blob, name);
    } else {
      formData.append('file', {
        uri: fileUri,
        type: mimeType,
        name,
      } as any);
    }

    const response = await fetch(RAW_UPLOAD_URL, {
      method: 'POST',
      body: formData as any,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Upload failed: ${response.status} ${errorText}`);
    }

    const result = await response.json();
    if (typeof result?.secure_url !== 'string' || !result.secure_url.startsWith('https://')) {
      throw new Error('Upload returned an invalid URL');
    }
    // Prefer the stored size; raw uploads are not re-encoded, so it matches the
    // file the user picked.
    if (typeof result.bytes === 'number') lastUploadBytes = result.bytes;
    return result.secure_url;
  } catch (error: any) {
    console.error('[cloudinaryService] Document upload failed:', error);
    throw new Error(error.message || 'Failed to upload document');
  }
}

export async function deleteImage(publicId: string): Promise<void> {
  try {
    const body = new URLSearchParams({
      public_id: publicId,
      upload_preset: CLOUDINARY_UPLOAD_PRESET,
    }).toString();

    const response = await fetch(CLOUDINARY_DELETE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });

    if (!response.ok) {
      console.warn('[cloudinaryService] Delete failed:', response.status);
    }
  } catch (error: any) {
    console.error('[cloudinaryService] Delete failed:', error);
  }
}

export function extractPublicIdFromUrl(url: string): string | null {
  if (!url || typeof url !== 'string') return null;
  if (!url.includes('res.cloudinary.com')) return null;

  const match = url.match(
    /res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:v\d+\/)?(.+?)(?:\.[^.]+)?$/
  );
  return match ? decodeURIComponent(match[1]) : null;
}
