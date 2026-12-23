import { type NextRequest } from "next/server";
import { checkRateLimit, getTrustedClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Endpoint login Kemnaker.
 * Meneruskan request ke backend proxy mandiri (api.genmagang.web.id / api.mobogen.online)
 * yang menjalankan alur OAuth2 langsung ke SSO Kemnaker tanpa pihak ketiga.
 */

const PRIMARY_PROXY_BASE = process.env.KEMNAKER_PROXY_BASE_URL || "https://api.genmagang.web.id";
const FALLBACK_PROXY_BASE = "https://api.mobogen.online";

export async function GET() {
  return Response.json({
    turnstileSiteKey: (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "").trim(),
  });
}

export async function POST(request: NextRequest) {
  try {
    const rl = checkRateLimit(request, "kemnaker-login", 10, 60_000);
    if (!rl.allowed) {
      return Response.json(
        { error: "Terlalu banyak percobaan login. Silakan tunggu sebentar." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
      );
    }

    const body = await request.json();
    const { username, password, turnstileToken } = body;

    if (!username || !username.trim() || !password) {
      return Response.json(
        { error: "Email / No. HP / NIK dan password wajib diisi." },
        { status: 400 }
      );
    }

    const clientIp = getTrustedClientIp(request);

    const turnstileSecret = (process.env.TURNSTILE_SECRET_KEY || "").trim();
    if (turnstileSecret) {
      if (typeof turnstileToken !== "string" || !turnstileToken.trim()) {
        return Response.json(
          { error: "Harap selesaikan verifikasi keamanan Cloudflare Turnstile terlebih dahulu." },
          { status: 400 }
        );
      }

      const verifyParams = new URLSearchParams({
        secret: turnstileSecret,
        response: turnstileToken.trim(),
      });
      if (clientIp) {
        verifyParams.set("remoteip", clientIp);
      }

      const verifyController = new AbortController();
      const verifyTimeout = setTimeout(() => verifyController.abort(), 8000);
      try {
        const verifyRes = await fetch(
          "https://challenges.cloudflare.com/turnstile/v0/siteverify",
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: verifyParams.toString(),
            signal: verifyController.signal,
          }
        );
        const verifyData = (await verifyRes.json().catch(() => null)) as {
          success?: boolean;
        } | null;

        if (!verifyRes.ok || !verifyData?.success) {
          return Response.json(
            { error: "Verifikasi Cloudflare Turnstile gagal atau kedaluwarsa. Silakan ulangi." },
            { status: 403 }
          );
        }
      } finally {
        clearTimeout(verifyTimeout);
      }
    }

    const upstreamHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    };

    if (clientIp) {
      upstreamHeaders["X-Forwarded-For"] = clientIp;
    }
    if (process.env.KEMNAKER_PROXY_SECRET) {
      upstreamHeaders["X-Proxy-Secret"] = process.env.KEMNAKER_PROXY_SECRET;
    }

    const payloadStr = JSON.stringify({
      username: username.trim(),
      password,
    });

    let upstreamRes: Response | null = null;
    let data: any = null;

    const tryProxy = async (baseUrl: string) => {
      const res = await fetch(`${baseUrl}/api/kemnaker/login`, {
        method: "POST",
        headers: upstreamHeaders,
        body: payloadStr,
      });
      const parsed = await res.json().catch(() => null);
      return { res, parsed };
    };

    try {
      const primary = await tryProxy(PRIMARY_PROXY_BASE);
      upstreamRes = primary.res;
      data = primary.parsed;
    } catch (primaryErr) {
      console.warn("Primary proxy unreachable:", primaryErr);
    }

    if (
      PRIMARY_PROXY_BASE !== FALLBACK_PROXY_BASE &&
      (!upstreamRes || upstreamRes.status >= 500 || !data)
    ) {
      console.warn(
        `Primary proxy failed (HTTP ${upstreamRes?.status || "ERR"}), trying fallback proxy...`
      );
      try {
        const fallback = await tryProxy(FALLBACK_PROXY_BASE);
        upstreamRes = fallback.res;
        data = fallback.parsed;
      } catch (fallbackErr) {
        console.error("Fallback proxy also failed:", fallbackErr);
      }
    }

    if (!upstreamRes || !upstreamRes.ok || !data) {
      const errorMessage =
        data?.error || `Login gagal ke server Kemnaker (HTTP ${upstreamRes?.status || "ERR"}).`;
      return Response.json({ error: errorMessage }, { status: upstreamRes?.status || 401 });
    }

    if (!data.access_token) {
      return Response.json(
        { error: data.error || "Token otentikasi tidak ditemukan dari server." },
        { status: 401 }
      );
    }

    return Response.json({
      access_token: data.access_token,
      user: data.user || null,
    });
  } catch (error: unknown) {
    console.error("Kemnaker login error:", error);
    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan saat menghubungi server Kemnaker.";
    return Response.json({ error: message }, { status: 500 });
  }
}
