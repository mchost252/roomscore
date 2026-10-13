const locationCache = new Map();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 2500;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === '::1' || ip === '127.0.0.1' || ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  return false;
}

function getRequestIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  const candidate = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
  return String(candidate || req.ip || '').trim();
}

async function lookupLocation(ip) {
  if (isPrivateIp(ip)) return null;
  const cached = locationCache.get(ip);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) return cached.location;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.error || !data.country_name) return null;
    const location = {
      city: data.city || data.region || null,
      country: data.country_name,
      countryCode: data.country_code || null,
    };
    locationCache.set(ip, { location, cachedAt: Date.now() });
    return location;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function updateUserLocation(req, userId, prisma) {
  if (!userId) return null;
  const location = await lookupLocation(getRequestIp(req));
  if (!location) return null;
  const current = await prisma.user.findUnique({
    where: { id: userId },
    select: { city: true, country: true, countryCode: true },
  });
  if (
    current?.city === location.city &&
    current?.country === location.country &&
    current?.countryCode === location.countryCode
  ) {
    return location;
  }
  await prisma.user.update({
    where: { id: userId },
    data: location,
  });
  return location;
}

module.exports = { getRequestIp, isPrivateIp, lookupLocation, updateUserLocation };
