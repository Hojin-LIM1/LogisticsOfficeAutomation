import assert from "node:assert/strict";
import test from "node:test";
import {
  authenticateRequest,
  enforceOcrRateLimit,
  SecurityError,
  withSecurityHeaders,
  type SecurityEnv,
  type SecurityIdentity,
} from "../worker/security.ts";

const encoder = new TextEncoder();
const keyPair = (await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
const accessPublicJwk = {
  ...publicJwk,
  kid: "security-v2-test-key",
  alg: "RS256",
  use: "sig",
};

const TEAM_ORIGIN = "https://logistics-test.cloudflareaccess.com";
const ACCESS_AUD = "attendance-security-v2-audience";
const ACCESS_ENV: SecurityEnv = {
  SECURITY_AUTH_MODE: "access",
  SECURITY_ALLOWED_EMAILS: "worker@example.com",
  ACCESS_TEAM_DOMAIN: TEAM_ORIGIN,
  ACCESS_AUD,
};

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return Buffer.from(bytes).toString("base64url");
}

async function accessToken(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const encodedHeader = base64Url(
    JSON.stringify({
      alg: "RS256",
      kid: accessPublicJwk.kid,
      typ: "JWT",
      ...header,
    }),
  );
  const encodedPayload = base64Url(
    JSON.stringify({
      iss: TEAM_ORIGIN,
      aud: ACCESS_AUD,
      sub: "user-123",
      email: "worker@example.com",
      iat: now,
      nbf: now - 1,
      exp: now + 300,
      ...claims,
    }),
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    encoder.encode(`${encodedHeader}.${encodedPayload}`),
  );
  return `${encodedHeader}.${encodedPayload}.${base64Url(
    new Uint8Array(signature),
  )}`;
}

const keyFetcher = (async () =>
  new Response(JSON.stringify({ keys: [accessPublicJwk] }), {
    headers: { "Content-Type": "application/json" },
  })) as typeof fetch;

async function expectSecurityCode(
  action: () => Promise<unknown>,
  code: string,
) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof SecurityError);
    assert.equal(error.code, code);
    return true;
  });
}

test("Cloudflare Access RS256 JWT의 서명·발급자·대상·사용자를 검증한다", async () => {
  const request = new Request("https://attendance.example.com/api/ocr/providers", {
    headers: { "Cf-Access-Jwt-Assertion": await accessToken() },
  });
  const identity = await authenticateRequest(request, ACCESS_ENV, keyFetcher);
  assert.deepEqual(identity, {
    id: "user-123",
    email: "worker@example.com",
    mode: "access",
  });
});

test("Access 헤더 없이 사용자가 이메일 헤더만 위조해도 인증하지 않는다", async () => {
  const request = new Request("https://attendance.example.com/api/ocr", {
    headers: { "oai-authenticated-user-email": "worker@example.com" },
  });
  await expectSecurityCode(
    () => authenticateRequest(request, ACCESS_ENV, keyFetcher),
    "missing_access_token",
  );
});

test("만료되거나 다른 애플리케이션용 Access JWT를 거부한다", async () => {
  const expired = new Request("https://attendance.example.com/", {
    headers: {
      "Cf-Access-Jwt-Assertion": await accessToken({
        exp: Math.floor(Date.now() / 1000) - 300,
      }),
    },
  });
  await expectSecurityCode(
    () => authenticateRequest(expired, ACCESS_ENV, keyFetcher),
    "expired_token",
  );

  const wrongAudience = new Request("https://attendance.example.com/", {
    headers: {
      "Cf-Access-Jwt-Assertion": await accessToken({ aud: "another-app" }),
    },
  });
  await expectSecurityCode(
    () => authenticateRequest(wrongAudience, ACCESS_ENV, keyFetcher),
    "invalid_audience",
  );
});

test("서명된 사용자라도 승인 이메일 목록 밖이면 거부한다", async () => {
  const request = new Request("https://attendance.example.com/", {
    headers: {
      "Cf-Access-Jwt-Assertion": await accessToken({
        email: "outsider@example.net",
      }),
    },
  });
  await expectSecurityCode(
    () => authenticateRequest(request, ACCESS_ENV, keyFetcher),
    "user_not_allowed",
  );
});

test("OpenAI 호스팅 헤더는 명시적 모드와 승인 목록이 있을 때만 사용한다", async () => {
  const request = new Request("https://attendance.example.com/", {
    headers: { "oai-authenticated-user-email": "worker@example.com" },
  });
  const identity = await authenticateRequest(request, {
    SECURITY_AUTH_MODE: "openai",
    SECURITY_ALLOWED_EMAIL_DOMAINS: "example.com",
  });
  assert.equal(identity.email, "worker@example.com");
  assert.equal(identity.mode, "openai");

  await expectSecurityCode(
    () =>
      authenticateRequest(request, {
        SECURITY_AUTH_MODE: "openai",
      }),
    "authorization_not_configured",
  );
});

test("로컬 모드는 loopback 주소만 허용한다", async () => {
  const localIdentity = await authenticateRequest(
    new Request("http://127.0.0.2:3000/"),
    { SECURITY_AUTH_MODE: "local" },
  );
  assert.equal(localIdentity.mode, "local");

  await expectSecurityCode(
    () =>
      authenticateRequest(new Request("http://192.168.0.12:3000/"), {
        SECURITY_AUTH_MODE: "local",
      }),
    "local_mode_public_host",
  );
});

test("운영 OCR는 사용자별 Rate Limit binding이 없으면 안전 중단한다", async () => {
  const identity: SecurityIdentity = {
    id: "user-rate-test",
    email: "worker@example.com",
    mode: "access",
  };
  await expectSecurityCode(
    () => enforceOcrRateLimit({}, identity),
    "rate_limit_not_configured",
  );

  let receivedKey = "";
  await enforceOcrRateLimit(
    {
      OCR_RATE_LIMITER: {
        async limit({ key }) {
          receivedKey = key;
          return { success: true };
        },
      },
    },
    identity,
  );
  assert.equal(receivedKey, "ocr:access:user-rate-test");
});

test("OCR 요청 제한을 초과하면 429 보안 오류를 반환한다", async () => {
  const identity: SecurityIdentity = {
    id: "user-rate-denied",
    email: "worker@example.com",
    mode: "access",
  };
  await expectSecurityCode(
    () =>
      enforceOcrRateLimit(
        {
          OCR_RATE_LIMITER: {
            async limit() {
              return { success: false };
            },
          },
        },
        identity,
      ),
    "rate_limit_exceeded",
  );
});

test("운영 응답에 CSP·클릭재킹·MIME·권한 제한 헤더를 추가한다", () => {
  const request = new Request("https://attendance.example.com/");
  const response = withSecurityHeaders(
    new Response("ok"),
    request,
    "access",
    "request-123",
  );
  assert.match(
    response.headers.get("Content-Security-Policy") ?? "",
    /frame-ancestors 'none'/,
  );
  assert.equal(response.headers.get("X-Frame-Options"), "DENY");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("X-Request-ID"), "request-123");
  assert.match(
    response.headers.get("Strict-Transport-Security") ?? "",
    /max-age=31536000/,
  );
  assert.match(
    response.headers.get("Permissions-Policy") ?? "",
    /camera=\(\)/,
  );
});
