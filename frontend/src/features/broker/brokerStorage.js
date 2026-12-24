const FORBIDDEN_SECRET_KEY_PATTERN =
  /(password|secret|token|key|apiKey|privateKey|tradingPassword|tradingPasswordMd5|authorization|cookie|csrf)/i;

function devWarn(message, details = {}) {
  if (import.meta.env.DEV) {
    console.warn(`[Broker Center] ${message}`, details);
  }
}

function isForbiddenSecretKey(key) {
  return FORBIDDEN_SECRET_KEY_PATTERN.test(String(key || ""));
}

export function sanitizeBrokerConfigForStorage(config = {}, context = "broker-config") {
  const sanitized = {};

  Object.entries(config || {}).forEach(([key, value]) => {
    if (isForbiddenSecretKey(key)) {
      devWarn("Removed secret-like key from broker localStorage payload.", {
        context,
        key,
      });
      return;
    }
    sanitized[key] = value;
  });

  return sanitized;
}

export { isForbiddenSecretKey, devWarn };
