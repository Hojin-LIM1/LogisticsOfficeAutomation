/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { handleCloudOcrRequest, type CloudOcrEnv } from "./cloud-ocr";
import {
  authenticateRequest,
  enforceOcrRateLimit,
  SecurityError,
  securityErrorResponse,
  type SecurityEnv,
  withSecurityHeaders,
  writeSecurityAudit,
} from "./security";

interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}

interface Env extends CloudOcrEnv, SecurityEnv {
  ASSETS: AssetFetcher;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const runtimeEnv = env ?? ({} as Env);
    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    const url = new URL(request.url);

    try {
      const identity = await authenticateRequest(request, runtimeEnv);
      let response: Response;

      if (url.pathname === "/api/ocr" || url.pathname === "/api/ocr/providers") {
        if (url.pathname === "/api/ocr" && request.method === "POST") {
          await enforceOcrRateLimit(runtimeEnv, identity);
        }
        response = await handleCloudOcrRequest(request, runtimeEnv);
      } else if (url.pathname === "/_vinext/image") {
        const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
        response = await handleImageOptimization(request, {
          fetchAsset: (path) => runtimeEnv.ASSETS.fetch(new Request(new URL(path, request.url))),
          transformImage: async (body, { width, format, quality }) => {
            const result = await runtimeEnv.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
            return result.response();
          },
        }, allowedWidths);
      } else {
        response = await handler.fetch(request, runtimeEnv, ctx);
      }

      const securedResponse = withSecurityHeaders(
        response,
        request,
        identity.mode,
        requestId,
      );
      const audit = writeSecurityAudit(
        runtimeEnv,
        identity,
        request,
        securedResponse,
        requestId,
        startedAt,
      );
      if (typeof ctx?.waitUntil === "function") {
        ctx.waitUntil(audit);
      } else {
        void audit.catch(() => undefined);
      }
      return securedResponse;
    } catch (error) {
      if (error instanceof SecurityError) {
        return securityErrorResponse(error, request, requestId);
      }
      console.error(
        JSON.stringify({
          type: "unhandled_worker_error",
          requestId,
          path: url.pathname,
          error:
            error instanceof Error
              ? { name: error.name, message: error.message }
              : { name: "UnknownError" },
        }),
      );
      return withSecurityHeaders(
        new Response("요청을 안전하게 처리할 수 없습니다.", { status: 500 }),
        request,
        "access",
        requestId,
      );
    }
  },
};

export default worker;
