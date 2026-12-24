const {
  isAllowedOrigin,
  resolveCsrfSessionBinding,
  verifyCsrfToken,
} = require("../services/csrfTokenService");

const CSRF_EXEMPT_PATH_PREFIXES = [
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/auth/csrf",
  "/internal/ai",
  "/api/security/csp-report",
];

function isUnsafeMethod(method) {
  return ["POST", "PUT", "PATCH", "DELETE"].includes(
    String(method || "").toUpperCase()
  );
}

function isCsrfExemptPath(pathname) {
  return CSRF_EXEMPT_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function createCsrfProtectionMiddleware() {
  return async function csrfProtection(req, res, next) {
    // Native bearer credentials are not ambient browser cookies. Validate the
    // revocable native session before exempting its request from cookie CSRF.
    const { bearer, verifyMobileToken } = require('../features/mobile/mobileSession');
    const nativeToken = bearer(req);
    if (nativeToken) {
      try { req.mobileAuth = await verifyMobileToken(nativeToken); return next(); }
      catch { return res.status(401).json({ error: 'Native session expired or revoked.' }); }
    }
    if (['/api/auth/mobile/login', '/api/auth/mobile/refresh', '/api/auth/mobile/logout'].includes(req.path)) { next(); return; }
    if (!isUnsafeMethod(req.method) || isCsrfExemptPath(req.path || req.originalUrl || "")) {
      next();
      return;
    }

    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const csrfToken = req.headers["x-csrf-token"];

    if (origin && !isAllowedOrigin(origin)) {
      res.status(403).json({ error: "Invalid CSRF origin." });
      return;
    }

    if (!origin && referer) {
      const refererOrigin = (() => {
        try {
          return new URL(referer).origin;
        } catch {
          return null;
        }
      })();

      if (!refererOrigin || !isAllowedOrigin(refererOrigin)) {
        res.status(403).json({ error: "Invalid CSRF referer." });
        return;
      }
    }

    const verification = verifyCsrfToken(
      csrfToken,
      resolveCsrfSessionBinding(req)
    );

    if (!verification.valid) {
      res.status(403).json({ error: verification.reason || "Invalid CSRF token." });
      return;
    }

    req.csrf = {
      verified: true,
      issuedAt: verification.issuedAt,
    };
    next();
  };
}

module.exports = {
  createCsrfProtectionMiddleware,
  isCsrfExemptPath,
};
