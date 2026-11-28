const crypto = require('crypto');
const https = require('https');

const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME;
const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY;
const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET;

function generateSignature(params) {
  const signable = Object.fromEntries(
    Object.entries(params).filter(
      ([k]) => k !== 'file' && k !== 'api_key' && k !== 'signature'
    )
  );
  const sorted = Object.keys(signable)
    .sort()
    .map((k) => `${k}=${signable[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(sorted + CLOUDINARY_API_SECRET).digest('hex');
}

function httpsPost(path, bodyParams) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(bodyParams).toString();
    const req = https.request(
      {
        hostname: 'api.cloudinary.com',
        path: `/v1_1/${CLOUDINARY_CLOUD_NAME}${path}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, data });
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function extractPublicId(url) {
  if (!url || typeof url !== 'string' || !url.includes('res.cloudinary.com')) {
    return null;
  }

  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(
      /\/[^/]+\/(image|video|raw|audio|auto)\/(?:upload|fetch|private|authenticated)\/(?:v\d+\/)?(.+)$/i,
    );

    if (!match) return null;
    // Cloudinary raw assets include their extension in the public ID; image and
    // video delivery URLs do not. Stripping `.pdf` makes destroy return not found.
    const resourceType = match[1].toLowerCase();
    const publicId = resourceType === 'raw'
      ? match[2]
      : match[2].replace(/\.[^.]+$/, '');
    return publicId ? decodeURIComponent(publicId) : null;
  } catch {
    return null;
  }
}

function getResourceType(urlOrPublicId) {
  if (!urlOrPublicId || typeof urlOrPublicId !== 'string') return 'image';
  if (urlOrPublicId.includes('res.cloudinary.com')) {
    const match = urlOrPublicId.match(
      /res\.cloudinary\.com\/[^/]+\/([^/]+)\/(?:upload|fetch|private|authenticated)/i,
    );
    if (match && match[1]) return match[1].toLowerCase();
  }
  return 'image';
}

async function uploadImage(buffer, folder, options = {}) {
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    throw new Error('Cloudinary is not configured');
  }

  const base64 = buffer.toString('base64');
  const timestamp = Math.round(Date.now() / 1000);
  const signParams = {
    timestamp: timestamp.toString(),
    folder: folder,
  };
  if (options.publicId) signParams.public_id = options.publicId;
  if (options.overwrite) signParams.overwrite = 'true';
  const signature = generateSignature(signParams);

  const result = await httpsPost('/image/upload', {
    file: `data:${options.mimeType || 'image/jpeg'};base64,${base64}`,
    api_key: CLOUDINARY_API_KEY,
    ...signParams,
    signature: signature,
  });

  if (result.status !== 200) {
    throw new Error(
      `Cloudinary upload failed: ${result.status} ${JSON.stringify(result.data)}`
    );
  }

  return result.data.secure_url;
}

async function deleteImage(publicId, resourceType = 'image') {
  if (!publicId) throw new Error('Cloudinary public ID is required');
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    throw new Error('Cloudinary is not configured');
  }

  const resolvedResourceType = getResourceType(publicId).toLowerCase();
  const type = resourceType || resolvedResourceType || 'image';
  const timestamp = Math.round(Date.now() / 1000);
  const signParams = {
    public_id: publicId,
    timestamp: timestamp.toString(),
  };
  const signature = generateSignature(signParams);

  const result = await httpsPost(`/${type}/destroy`, {
    ...signParams,
    api_key: CLOUDINARY_API_KEY,
    signature: signature,
    resource_type: type,
  });

  if (result.status !== 200) {
    throw new Error(`Cloudinary delete failed with status ${result.status}`);
  }
  if (result.data?.result && !['ok', 'not found'].includes(result.data.result)) {
    throw new Error(`Cloudinary delete failed with result ${result.data.result}`);
  }
  return true;
}

async function migrateBase64ToCloudinary(base64String, folder) {
  const matches = base64String.match(/^data:(.+?);base64,(.+)$/);
  if (!matches) {
    throw new Error('Invalid base64 data URI');
  }

  const buffer = Buffer.from(matches[2], 'base64');
  return uploadImage(buffer, folder);
}

module.exports = {
  uploadImage,
  deleteImage,
  extractPublicId,
  migrateBase64ToCloudinary,
};
