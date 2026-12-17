import { type NextRequest } from "next/server";
import { checkRateLimit, getTrustedClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Endpoint pengiriman absensi Monev Kemnaker.
 * Meneruskan request ke backend proxy mandiri (api.genmagang.web.id / api.mobogen.online)
 * untuk menghindari blokir datacenter Cloudflare dari server Vercel.
 */

const PRIMARY_PROXY_BASE = process.env.KEMNAKER_PROXY_BASE_URL || "https://api.genmagang.web.id";
const FALLBACK_PROXY_BASE = "https://api.mobogen.online";

export async function POST(request: NextRequest) {
  try {
    const rl = checkRateLimit(request, "kemnaker-submit", 15, 60_000);
    if (!rl.allowed) {
      return Response.json(
        { error: "Terlalu banyak permintaan pengiriman. Silakan tunggu sebentar." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
      );
    }

    const body = await request.json();
    const { token, payload } = body;

    if (!token) {
      return Response.json(
        { error: "Token otentikasi Kemnaker tidak ditemukan. Silakan login ulang." },
        { status: 401 }
      );
    }

    if (!payload || !payload.date || !payload.status) {
      return Response.json(
        { error: "Tanggal dan status kehadiran wajib diisi." },
        { status: 400 }
      );
    }

    // Validation for Hadir (PRESENT)
    if (payload.status === "PRESENT") {
      const shortFields: string[] = [];
      if ((payload.activity_log || "").trim().length < 100) {
        shortFields.push("Uraian Aktivitas");
      }
      if ((payload.lesson_learned || "").trim().length < 100) {
        shortFields.push("Pembelajaran yang Diperoleh");
      }
      if ((payload.obstacles || "").trim().length < 100) {
        shortFields.push("Kendala yang Dialami");
      }

      if (shortFields.length > 0) {
        return Response.json(
          {
            error: `Sistem Monev mensyaratkan minimal 100 karakter untuk: ${shortFields.join(
              ", "
            )}. Perpanjang isian Anda lalu coba kirim kembali.`,
          },
          { status: 400 }
        );
      }
    }

    // Validation for Tidak Hadir Dengan Keterangan (ON_LEAVE)
    if (payload.status === "ON_LEAVE") {
      const reason = (payload.leave_reason || payload.activity_log || "").trim();
      if (reason.length < 100) {
        return Response.json(
          {
            error:
              "Sistem Monev mensyaratkan minimal 100 karakter untuk Alasan Tidak Hadir. Silakan lengkapi alasan Anda.",
          },
          { status: 400 }
        );
      }
    }

    const clientIp = getTrustedClientIp(request);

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

    const payloadStr = JSON.stringify({ token, payload });

    let upstreamRes: Response | null = null;
    let data: any = null;

    const tryProxy = async (baseUrl: string) => {
      const res = await fetch(`${baseUrl}/api/kemnaker/submit-attendance`, {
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

    if (
      payload.status !== "PRESENT" &&
      upstreamRes &&
      !upstreamRes.ok &&
      typeof data?.error === "string" &&
      data.error.includes("PRESENT")
    ) {
      // Fallback langsung ke /attendances jika proxy remote belum ter-update ke routing baru
      try {
        const directPayload: Record<string, unknown> = {
          date: payload.date,
          status: payload.status,
          leave_reason: payload.leave_reason ?? "",
        };
        if (payload.participant_id) {
          directPayload.participant_id = payload.participant_id;
        }
        const directRes = await fetch("https://monev-api.maganghub.kemnaker.go.id/api/v1/attendances", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            "User-Agent": upstreamHeaders["User-Agent"],
          },
          body: JSON.stringify(directPayload),
        });
        const directData = await directRes.json().catch(() => null);
        if (directRes.ok) {
          return Response.json({
            success: true,
            message: directData?.message || "Laporan absensi berhasil dikirim ke Monev Kemnaker.",
            data: directData?.data || directData || null,
          });
        }
        if (directData?.message || directData?.error) {
          upstreamRes = directRes;
          data = { error: directData.message || directData.error };
        }
      } catch (directErr) {
        console.warn("Direct non-PRESENT fallback failed:", directErr);
      }
    }

    if (upstreamRes?.status === 401) {
      return Response.json(
        {
          error:
            data?.error || "Sesi Monev telah berakhir atau token kedaluwarsa. Silakan login ulang.",
        },
        { status: 401 }
      );
    }

    if (!upstreamRes || !upstreamRes.ok || !data || !data.success) {
      const errorMessage =
        data?.error || `Pengiriman absensi gagal (HTTP ${upstreamRes?.status || "ERR"}).`;
      return Response.json({ error: errorMessage }, { status: upstreamRes?.status || 500 });
    }

    return Response.json({
      success: true,
      message: data.message || "Laporan absensi berhasil dikirim ke Monev Kemnaker.",
      data: data.data || null,
    });
  } catch (error: unknown) {
    console.error("Kemnaker submit error:", error);
    const message =
      error instanceof Error ? error.message : "Terjadi kesalahan saat mengirim absensi ke Monev.";
    return Response.json({ error: message }, { status: 500 });
  }
}
