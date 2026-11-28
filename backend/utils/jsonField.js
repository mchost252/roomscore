function parseJsonField(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function serializeJsonField(value, isSQLite) {
  if (value == null) return null;
  if (!isSQLite) return parseJsonField(value);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

module.exports = { parseJsonField, serializeJsonField };
