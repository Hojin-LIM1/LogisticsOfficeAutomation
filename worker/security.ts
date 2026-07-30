/**
 * Security boundary for the public Worker.
 *
 * Authentication modes:
 * - access: validate Cloudflare Access' signed JWT.
 * - openai: accept the authenticated-user header only when the hosting
 *   dispatcher is the sole upstream and an explicit allowlist is configured.
 * - local: allow loopback development only. This mode can never authorize a
 *   LAN or public hostname.
 */

export type SecurityAuthMode = "access" | "openai" | "local";

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface SecurityEnv {
  SECURITY_AUTH_MODE?: string;
  SECURITY_ALLOWED_EMAILS?: string;
  SECURITY_ALLOWED_EMAIL_DOMAINS?: string;
  SECURITY_ALLOW_ANY_AUTHENTICATED_USER?: string;
  SECURITY_REQUIRE_RATE_LIMIT_BINDING?: string;
  SECURITY_LOCAL_RATE_LIMIT_PER_MINUTE?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  AUDIT_LOG_SALT?: string;
  OCR_RATE_LIMITER?: RateLimitBinding;
}

export interface SecurityIdentity {
  id: string;
  email: string;
  mode: SecurityAuthMode;
}

type AccessJwtHeader = {
  alg?: string;
  kid?: string;
  typ?: string;
};

type AccessJwtClaims = {
  aud?: string | string[];
  email?: string;
  exp?: number;
  iat?: number;
  iss?: string;
  nbf?: number;
  sub?: string;
};

type AccessJwk = JsonWebKey & {
  alg?: string;
  kid?: string;
  use?: string;
};

type JwksResponse = {
  keys?: AccessJwk[];
};

type JwksCacheEntry = {
  expiresAt: number;
  keys: AccessJwk[];
};

const ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion";
const OPENAI_USER_EMAIL_HEADER = "oai-authenticated-user-email";
const CLOCK_TOLERANCE_SECONDS = 60;
const JWKS_CACHE_MS = 5 * 60 * 1000;
const LOCAL_RATE_WINDOW_MS = 60 * 1000;
const DEFAULT_LOCAL_RATE_LIMIT = 10;
const jwksCache = new Map<string, JwksCacheEntry>();
const localRateCounters = new Map<string, { count: number; resetAt: number }>();

export class SecurityError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "SecurityError";
    this.status = status;
    this.code = code;
  }
}

function envFlag(value: string | undefined): boolean {
  return /^(?:1|true|yes|on)$/i.test(value?.trim() ?? "");
}

function commaSeparated(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "127.0.0.2" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function resolveAuthMode(request: Request, env: SecurityEnv): SecurityAuthMode {
  const configured = env.SECURITY_AUTH_MODE?.trim().toLowerCase();
  if (
    configured === "access" ||
    configured === "openai" ||
    configured === "local"
  ) {
    return configured;
  }
  if (configured) {
    throw new SecurityError(
      "서버 인증 방식 설정이 올바르지 않습니다.",
      503,
      "invalid_auth_mode",
    );
  }
  return isLoopbackHost(new URL(request.url).hostname) ? "local" : "access";
}

function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") return "";
  const normalized = value.trim().toLowerCase();
  if (
    normalized.length > 254 ||
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)
  ) {
    return "";
  }
  return normalized;
}

function assertAuthorizedEmail(email: string, env: SecurityEnv) {
  if (!email) {
    throw new SecurityError(
      "인증 정보에서 사용자 이메일을 확인할 수 없습니다.",
      403,
      "missing_email",
    );
  }
  if (envFlag(env.SECURITY_ALLOW_ANY_AUTHENTICATED_USER)) return;

  const allowedEmails = new Set(commaSeparated(env.SECURITY_ALLOWED_EMAILS));
  const allowedDomains = new Set(
    commaSeparated(env.SECURITY_ALLOWED_EMAIL_DOMAINS).map((domain) =>
      domain.replace(/^@/, ""),
    ),
  );
  if (!allowedEmails.size && !allowedDomains.size) {
    throw new SecurityError(
      "승인 사용자 또는 회사 이메일 도메인이 설정되지 않았습니다.",
      503,
      "authorization_not_configured",
    );
  }

  const domain = email.split("@").at(-1) ?? "";
  if (!allowedEmails.has(email) && !allowedDomains.has(domain)) {
    throw new SecurityError(
      "승인된 현장 작업자 계정이 아닙니다.",
      403,
      "user_not_allowed",
    );
  }
}

function base64UrlBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new SecurityError(
      "인증 토큰 형식이 올바르지 않습니다.",
      401,
      "malformed_token",
    );
  }
  const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(
    Math.ceil(value.length / 4) * 4,
    "=",
  );
  try {
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new SecurityError(
      "인증 토큰을 해석할 수 없습니다.",
      401,
      "malformed_token",
    );
  }
}

function decodeJwtPart<T>(value: string): T {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlBytes(value))) as T;
  } catch (error) {
    if (error instanceof SecurityError) throw error;
    throw new SecurityError(
      "인증 토큰 내용을 해석할 수 없습니다.",
      401,
      "malformed_token",
    );
  }
}

function accessTeamOrigin(value: string | undefined): string {
  if (!value?.trim()) {
    throw new SecurityError(
      "Cloudflare Access 팀 주소가 설정되지 않았습니다.",
      503,
      "access_not_configured",
    );
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new SecurityError(
      "Cloudflare Access 팀 주소 설정이 올바르지 않습니다.",
      503,
      "access_not_configured",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new SecurityError(
      "Cloudflare Access 팀 주소는 HTTPS 출처만 허용합니다.",
      503,
      "access_not_configured",
    );
  }
  return url.origin;
}

async function loadAccessKeys(
  teamOrigin: string,
  fetcher: typeof fetch,
  forceRefresh = false,
): Promise<AccessJwk[]> {
  const cached = jwksCache.get(teamOrigin);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }

  let response: Response;
  try {
    response = await fetcher(`${teamOrigin}/cdn-cgi/access/certs`, {
      headers: { Accept: "application/json" },
      cf: { cacheTtl: 300, cacheEverything: true },
    } as RequestInit);
  } catch {
    throw new SecurityError(
      "인증 공개키를 확인할 수 없습니다.",
      503,
      "access_keys_unavailable",
    );
  }
  if (!response.ok) {
    throw new SecurityError(
      "인증 공개키를 확인할 수 없습니다.",
      503,
      "access_keys_unavailable",
    );
  }

  const payload = (await response.json().catch(() => null)) as JwksResponse | null;
  const keys = payload?.keys?.filter(
    (key) => key.kty === "RSA" && typeof key.kid === "string",
  );
  if (!keys?.length) {
    throw new SecurityError(
      "사용 가능한 인증 공개키가 없습니다.",
      503,
      "access_keys_unavailable",
    );
  }
  jwksCache.set(teamOrigin, {
    expiresAt: Date.now() + JWKS_CACHE_MS,
    keys,
  });
  return keys;
}

async function accessKeyFor(
  teamOrigin: string,
  keyId: string,
  fetcher: typeof fetch,
): Promise<AccessJwk> {
  let keys = await loadAccessKeys(teamOrigin, fetcher);
  let key = keys.find((candidate) => candidate.kid === keyId);
  if (!key) {
    keys = await loadAccessKeys(teamOrigin, fetcher, true);
    key = keys.find((candidate) => candidate.kid === keyId);
  }
  if (!key) {
    throw new SecurityError(
      "인증 토큰의 서명 키를 찾을 수 없습니다.",
      401,
      "unknown_signing_key",
    );
  }
  return key;
}

function assertAccessClaims(
  claims: AccessJwtClaims,
  teamOrigin: string,
  expectedAudience: string,
) {
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== teamOrigin) {
    throw new SecurityError(
      "인증 토큰 발급자를 신뢰할 수 없습니다.",
      401,
      "invalid_issuer",
    );
  }
  const audiences = Array.isArray(claims.aud)
    ? claims.aud
    : typeof claims.aud === "string"
      ? [claims.aud]
      : [];
  if (!audiences.includes(expectedAudience)) {
    throw new SecurityError(
      "다른 애플리케이션용 인증 토큰입니다.",
      401,
      "invalid_audience",
    );
  }
  if (
    typeof claims.exp !== "number" ||
    claims.exp < now - CLOCK_TOLERANCE_SECONDS
  ) {
    throw new SecurityError(
      "로그인 인증이 만료되었습니다.",
      401,
      "expired_token",
    );
  }
  if (
    typeof claims.nbf === "number" &&
    claims.nbf > now + CLOCK_TOLERANCE_SECONDS
  ) {
    throw new SecurityError(
      "아직 사용할 수 없는 인증 토큰입니다.",
      401,
      "token_not_active",
    );
  }
  if (
    typeof claims.iat === "number" &&
    claims.iat > now + CLOCK_TOLERANCE_SECONDS
  ) {
    throw new SecurityError(
      "인증 토큰의 발급 시간이 올바르지 않습니다.",
      401,
      "invalid_issued_at",
    );
  }
  if (!claims.sub?.trim()) {
    throw new SecurityError(
      "인증 토큰에 사용자 식별자가 없습니다.",
      401,
      "missing_subject",
    );
  }
}

async function authenticateAccess(
  request: Request,
  env: SecurityEnv,
  fetcher: typeof fetch,
): Promise<SecurityIdentity> {
  const token = request.headers.get(ACCESS_JWT_HEADER)?.trim();
  if (!token) {
    throw new SecurityError(
      "Cloudflare Access 로그인이 필요합니다.",
      401,
      "missing_access_token",
    );
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new SecurityError(
      "인증 토큰 형식이 올바르지 않습니다.",
      401,
      "malformed_token",
    );
  }

  const header = decodeJwtPart<AccessJwtHeader>(parts[0]);
  const claims = decodeJwtPart<AccessJwtClaims>(parts[1]);
  if (header.alg !== "RS256" || !header.kid?.trim()) {
    throw new SecurityError(
      "허용되지 않은 인증 서명 방식입니다.",
      401,
      "invalid_signing_algorithm",
    );
  }

  const teamOrigin = accessTeamOrigin(env.ACCESS_TEAM_DOMAIN);
  const audience = env.ACCESS_AUD?.trim();
  if (!audience) {
    throw new SecurityError(
      "Cloudflare Access 애플리케이션 식별자가 설정되지 않았습니다.",
      503,
      "access_not_configured",
    );
  }
  const jwk = await accessKeyFor(teamOrigin, header.kid, fetcher);
  let publicKey: CryptoKey;
  try {
    publicKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
  } catch {
    throw new SecurityError(
      "인증 공개키를 사용할 수 없습니다.",
      503,
      "access_keys_unavailable",
    );
  }

  const verified = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    base64UrlBytes(parts[2]).buffer as ArrayBuffer,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!verified) {
    throw new SecurityError(
      "인증 토큰의 서명이 올바르지 않습니다.",
      401,
      "invalid_signature",
    );
  }

  assertAccessClaims(claims, teamOrigin, audience);
  const email = normalizeEmail(claims.email);
  assertAuthorizedEmail(email, env);
  return { id: claims.sub!.trim(), email, mode: "access" };
}

function authenticateOpenAi(
  request: Request,
  env: SecurityEnv,
): SecurityIdentity {
  const email = normalizeEmail(request.headers.get(OPENAI_USER_EMAIL_HEADER));
  if (!email) {
    throw new SecurityError(
      "ChatGPT 로그인이 필요합니다.",
      401,
      "missing_openai_user",
    );
  }
  assertAuthorizedEmail(email, env);
  return { id: email, email, mode: "openai" };
}

function authenticateLocal(request: Request): SecurityIdentity {
  const hostname = new URL(request.url).hostname;
  if (!isLoopbackHost(hostname)) {
    throw new SecurityError(
      "로컬 인증 모드는 이 컴퓨터에서만 사용할 수 있습니다.",
      403,
      "local_mode_public_host",
    );
  }
  return {
    id: "local-operator",
    email: "local-operator@localhost",
    mode: "local",
  };
}

export async function authenticateRequest(
  request: Request,
  env: SecurityEnv,
  fetcher: typeof fetch = fetch,
): Promise<SecurityIdentity> {
  const mode = resolveAuthMode(request, env);
  if (mode === "local") return authenticateLocal(request);
  if (mode === "openai") return authenticateOpenAi(request, env);
  return authenticateAccess(request, env, fetcher);
}

function localRateLimit(env: SecurityEnv, key: string): boolean {
  const configured = Number(env.SECURITY_LOCAL_RATE_LIMIT_PER_MINUTE);
  const limit =
    Number.isInteger(configured) && configured >= 1 && configured <= 60
      ? configured
      : DEFAULT_LOCAL_RATE_LIMIT;
  const now = Date.now();
  const current = localRateCounters.get(key);
  if (!current || current.resetAt <= now) {
    localRateCounters.set(key, { count: 1, resetAt: now + LOCAL_RATE_WINDOW_MS });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

export async function enforceOcrRateLimit(
  env: SecurityEnv,
  identity: SecurityIdentity,
): Promise<void> {
  const key = `ocr:${identity.mode}:${identity.id}`;
  if (env.OCR_RATE_LIMITER) {
    const result = await env.OCR_RATE_LIMITER.limit({ key });
    if (!result.success) {
      throw new SecurityError(
        "OCR 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.",
        429,
        "rate_limit_exceeded",
      );
    }
    return;
  }

  const requireBinding =
    envFlag(env.SECURITY_REQUIRE_RATE_LIMIT_BINDING) ||
    identity.mode !== "local";
  if (requireBinding) {
    throw new SecurityError(
      "운영 OCR 요청 제한 장치가 연결되지 않았습니다.",
      503,
      "rate_limit_not_configured",
    );
  }
  if (!localRateLimit(env, key)) {
    throw new SecurityError(
      "OCR 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.",
      429,
      "rate_limit_exceeded",
    );
  }
}

function productionCsp(): string {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
  ].join("; ");
}

export function withSecurityHeaders(
  response: Response,
  request: Request,
  mode: SecurityAuthMode,
  requestId: string,
): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  headers.set("X-Frame-Options", "DENY");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("X-Permitted-Cross-Domain-Policies", "none");
  headers.set("X-Request-ID", requestId);
  if (mode !== "local") {
    headers.set("Content-Security-Policy", productionCsp());
  }
  if (new URL(request.url).protocol === "https:") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function securityErrorResponse(
  error: SecurityError,
  request: Request,
  requestId: string,
): Response {
  const isApi = new URL(request.url).pathname.startsWith("/api/");
  const response = isApi
    ? new Response(
        JSON.stringify({
          error: error.message,
          code: error.code,
          requestId,
        }),
        {
          status: error.status,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        },
      )
    : new Response(
        `접근할 수 없습니다.\n\n${error.message}\n\n문의 코드: ${requestId}`,
        {
          status: error.status,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        },
      );
  return withSecurityHeaders(response, request, "access", requestId);
}

async function hashedAuditUser(
  identity: SecurityIdentity,
  salt: string | undefined,
): Promise<string> {
  if (!salt?.trim()) return "redacted";
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${salt.trim()}:${identity.id}`),
  );
  return Array.from(new Uint8Array(bytes).slice(0, 12))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

export async function writeSecurityAudit(
  env: SecurityEnv,
  identity: SecurityIdentity,
  request: Request,
  response: Response,
  requestId: string,
  startedAt: number,
) {
  if (!new URL(request.url).pathname.startsWith("/api/")) return;
  const user = await hashedAuditUser(identity, env.AUDIT_LOG_SALT);
  console.log(
    JSON.stringify({
      type: "security_audit",
      requestId,
      user,
      authMode: identity.mode,
      method: request.method,
      path: new URL(request.url).pathname,
      status: response.status,
      durationMs: Math.max(0, Date.now() - startedAt),
    }),
  );
}
