"use client";

import Link from "next/link";
import React, { useState, useEffect, useCallback, useRef } from "react";

// ─── Types ───────────────────────────────────────────────────────────────────
type Status =
  | "Hadir"
  | "Tidak Hadir Dengan Keterangan"
  | "Tidak Hadir Tanpa Keterangan";

interface GeneratedReport {
  uraian_aktivitas?: string;
  pembelajaran?: string;
  kendala?: string;
  alasan_tidak_hadir?: string;
  model?: string;
}

interface KemnakerUser {
  id?: string | number;
  name?: string;
  email?: string;
  phone?: string;
  nik?: string;
  [key: string]: unknown;
}

interface MonevHistoryItem {
  id: string;
  date: string;
  submittedAt: string;
  timeLabel: string;
  status: Status;
  summary: string;
}

interface ScreenshotItem {
  id: string;
  name: string;
  mimeType: string;
  data: string;
  previewUrl: string;
  sizeBytes: number;
}

const MAX_SCREENSHOTS = 10;
const MAX_SCREENSHOT_DIMENSION = 1440;
const SCREENSHOT_JPEG_QUALITY = 0.82;

function compressScreenshotFile(file: File): Promise<ScreenshotItem> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        const scale = Math.min(
          1,
          MAX_SCREENSHOT_DIMENSION / Math.max(img.width || 1, img.height || 1)
        );
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("Canvas context unavailable");
        }

        // Fill white background so transparent PNG screenshots convert cleanly to JPEG
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL("image/jpeg", SCREENSHOT_JPEG_QUALITY);
        const base64Data = dataUrl.split(",")[1] || "";
        const estimatedBytes = Math.round((base64Data.length * 3) / 4);

        resolve({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name || "screenshot.jpg",
          mimeType: "image/jpeg",
          data: base64Data,
          previewUrl: dataUrl,
          sizeBytes: estimatedBytes,
        });
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Gagal membaca gambar ${file.name || ""}`.trim()));
    };

    img.src = objectUrl;
  });
}

const MONEV_HISTORY_STORAGE_KEY = "genmonev_submit_history";
const MONEV_DRAFT_STORAGE_KEY = "genmonev_draft_input";
const TURNSTILE_SITE_KEY = (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "").trim();

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    }
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const STATUS_MAP: Record<Status, "PRESENT" | "ON_LEAVE" | "ABSENT"> = {
  Hadir: "PRESENT",
  "Tidak Hadir Dengan Keterangan": "ON_LEAVE",
  "Tidak Hadir Tanpa Keterangan": "ABSENT",
};

// ─── Quick Activity Presets ──────────────────────────────────────────────────
const QUICK_PRESETS = [
  {
    icon: "🚀",
    label: "Frontend Dev",
    text: `- Mengerjakan slicing UI komponen dashboard dan navigasi responsif
- Integrasi API endpoint verifikasi data dan penanganan state error
- Memperbaiki bug styling pada tampilan layar mobile dan tablet
- Melakukan code review dan pull request bersama mentor pembimbing`,
  },
  {
    icon: "⚙️",
    label: "Backend & API",
    text: `- Merancang endpoint REST API baru untuk modul otorisasi pengguna
- Melakukan optimasi query database PostgreSQL pada tabel transaksi
- Menulis unit testing untuk service layer guna memastikan stabilitas
- Diskusi arsitektur dan penyesuaian payload bersama tim pengembang`,
  },
  {
    icon: "🧪",
    label: "QA & Testing",
    text: `- Menjalankan skenario regression testing pada fitur rilis terbaru
- Mencatat dan mendokumentasikan temuan bug pada issue tracker proyek
- Verifikasi hasil perbaikan bug di lingkungan staging bersama developer
- Menyusun test case checklist untuk validasi kelayakan deployment`,
  },
  {
    icon: "🎨",
    label: "UI/UX Design",
    text: `- Melakukan eksplorasi wireframe dan high-fidelity prototype di Figma
- Mengaudit kepatuhan design system dan konsistensi warna komponen
- Mengikuti sesi evaluasi desain bersama lead designer dan product owner
- Menyiapkan asset export dan dokumentasi handoff untuk tim engineer`,
  },
  {
    icon: "🤝",
    label: "Daily Standup",
    text: `- Mengikuti daily standup meeting tim untuk menyampaikan progress tugas
- Koordinasi teknis dengan mentor terkait kendala integrasi dependensi
- Membantu rekan tim dalam penyelesaian error konfigurasi environment
- Merangkum catatan tindak lanjut dan target penyelesaian sprint hari ini`,
  },
];

// ─── Helper Functions ────────────────────────────────────────────────────────
function isTokenExpired(token: string): boolean {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return true;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof payload.exp === "number") {
      return payload.exp * 1000 < Date.now();
    }
    return false;
  } catch {
    return false;
  }
}

function getWibDateString(): string {
  const d = new Date();
  const tzOffset = d.getTimezoneOffset(); // in minutes
  // WIB is UTC+7 (420 minutes)
  const wibTime = new Date(d.getTime() + (420 + tzOffset) * 60000);
  return wibTime.toISOString().split("T")[0];
}

// ─── Helper Components ───────────────────────────────────────────────────────
function CharBadge({ count, min = 100 }: { count: number; min?: number }) {
  const isValid = count >= min;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold transition-all duration-300 ${
        isValid
          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
          : "bg-amber-50 text-amber-700 border border-amber-200"
      }`}
    >
      <i
        className={`mdi ${
          isValid
            ? "mdi-check-circle text-xs font-bold text-emerald-600"
            : "mdi-alert-circle-outline text-xs text-amber-600"
        }`}
      />
      <span>
        {count}/{min} {isValid ? "✓ Lolos" : "Kurang"}
      </span>
    </span>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={!text}
      title={`Salin ${label}`}
      className="p-1.5 rounded-lg transition-all duration-200 hover:bg-surface-100 disabled:opacity-30 disabled:cursor-not-allowed group cursor-pointer"
    >
      <i
        className={`mdi ${
          copied
            ? "mdi-check text-emerald-600 animate-bounce-in"
            : "mdi-content-copy text-surface-400 group-hover:text-surface-700"
        } text-base transition-colors`}
      />
    </button>
  );
}

function ReportSection({
  title,
  icon,
  content,
  onEdit,
  colorClass,
  placeholder,
}: {
  title: string;
  icon: React.ReactNode;
  content: string;
  onEdit: (val: string) => void;
  colorClass: string;
  placeholder?: string;
}) {
  return (
    <div className="bg-white/80 backdrop-blur-md rounded-2xl p-4 sm:p-5 border border-white/90 shadow-2xs transition-all hover:border-slate-300">
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-2">
          <span className={`p-1.5 rounded-xl ${colorClass}`}>{icon}</span>
          <h3 className="text-xs sm:text-sm font-bold text-slate-800">{title}</h3>
        </div>
        <div className="flex items-center gap-2">
          <CharBadge count={content.length} />
          <CopyButton text={content} label={title} />
        </div>
      </div>
      <textarea
        value={content}
        onChange={(e) => onEdit(e.target.value)}
        rows={4}
        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200/80 bg-white/70 text-xs sm:text-sm text-slate-800 leading-relaxed resize-none transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 focus:border-emerald-400 focus:bg-white hover:border-slate-300 placeholder:text-slate-400 font-sans shadow-inner"
        placeholder={placeholder || `${title} akan muncul di sini setelah di-generate...`}
      />
      <div className="flex items-center justify-between text-[11px] text-slate-400 mt-1.5 px-0.5">
        <span>Ketentuan Kemnaker: Minimal 100 karakter</span>
        <span className={content.length >= 100 ? "text-emerald-600 font-semibold" : "text-amber-600 font-semibold"}>
          {content.length >= 100 ? "✓ Memenuhi syarat" : `Sisa ${100 - content.length} karakter`}
        </span>
      </div>
    </div>
  );
}

// ─── Main Page ───────────────────────────────────────────────────────────────
export default function GenMonevDashboard() {
  const [status, setStatus] = useState<Status>("Hadir");
  const [aktivitas, setAktivitas] = useState("");
  const [report, setReport] = useState<GeneratedReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [currentTime, setCurrentTime] = useState("");
  const [currentDate, setCurrentDate] = useState("");
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [showExtensionModal, setShowExtensionModal] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeyError, setApiKeyError] = useState("");
  const [copyAllDone, setCopyAllDone] = useState(false);
  const [isConfirmed, setIsConfirmed] = useState(false);

  // ─── Kemnaker Auth & Submit State ───
  const [kemnakerToken, setKemnakerToken] = useState("");
  const [kemnakerUser, setKemnakerUser] = useState<KemnakerUser | null>(null);
  const [showKemnakerModal, setShowKemnakerModal] = useState(false);
  const [kemnakerUsername, setKemnakerUsername] = useState("");
  const [kemnakerPassword, setKemnakerPassword] = useState("");
  const [showKemnakerPassword, setShowKemnakerPassword] = useState(false);
  const [kemnakerLoginLoading, setKemnakerLoginLoading] = useState(false);
  const [kemnakerLoginError, setKemnakerLoginError] = useState("");
  const [turnstileSiteKey, setTurnstileSiteKey] = useState(TURNSTILE_SITE_KEY);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileError, setTurnstileError] = useState("");
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const [submitLoading, setSubmitLoading] = useState(false);
  const [submitResult, setSubmitResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [submitHistory, setSubmitHistory] = useState<MonevHistoryItem[]>([]);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const draftRestoredRef = useRef(false);

  // ─── Work Screenshots State ───
  const [screenshots, setScreenshots] = useState<ScreenshotItem[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [compressingImages, setCompressingImages] = useState(false);
  const [screenshotNotice, setScreenshotNotice] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Load saved data from localStorage
  useEffect(() => {
    const savedApiKey = localStorage.getItem("monev_api_key");
    if (savedApiKey) {
      setApiKey(savedApiKey);
      setApiKeyInput(savedApiKey);
    }

    try {
      const savedDraft = localStorage.getItem(MONEV_DRAFT_STORAGE_KEY);
      if (savedDraft) {
        const parsed = JSON.parse(savedDraft) as { aktivitas?: string; status?: Status };
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.aktivitas === "string" && parsed.aktivitas.trim()) {
            setAktivitas(parsed.aktivitas);
          }
          if (
            parsed.status === "Hadir" ||
            parsed.status === "Tidak Hadir Dengan Keterangan" ||
            parsed.status === "Tidak Hadir Tanpa Keterangan"
          ) {
            setStatus(parsed.status);
          }
        }
      }
    } catch {
      // ignore invalid draft JSON
    } finally {
      draftRestoredRef.current = true;
    }

    try {
      const savedHistory = localStorage.getItem(MONEV_HISTORY_STORAGE_KEY);
      if (savedHistory) {
        const parsed = JSON.parse(savedHistory);
        if (Array.isArray(parsed)) {
          setSubmitHistory(
            parsed.filter(
              (item): item is MonevHistoryItem =>
                Boolean(item && typeof item === "object" && typeof item.date === "string" && typeof item.status === "string")
            )
          );
        }
      }
    } catch {
      // ignore invalid history JSON
    }

    try {
      const savedToken = localStorage.getItem("kemnaker_monev_token");
      if (savedToken) {
        if (isTokenExpired(savedToken)) {
          localStorage.removeItem("kemnaker_monev_token");
          localStorage.removeItem("kemnaker_monev_user");
        } else {
          setKemnakerToken(savedToken);
          const savedUser = localStorage.getItem("kemnaker_monev_user");
          if (savedUser) {
            setKemnakerUser(JSON.parse(savedUser));
          }
        }
      }
    } catch {
      // ignore JSON parse errors
    }
  }, []);

  // Reset report and validation when status changes
  const handleStatusChange = (newStatus: Status) => {
    setStatus(newStatus);
    setReport(null);
    setError("");
    setSubmitResult(null);
  };

  // Live clock (WIB)
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setCurrentTime(
        now.toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          timeZone: "Asia/Jakarta",
        })
      );
      setCurrentDate(
        now.toLocaleDateString("id-ID", {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
          timeZone: "Asia/Jakarta",
        })
      );
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, []);

  const getProviderInfo = (key: string) => {
    const clean = (key || "").trim();
    if (clean.startsWith("sk-ant-")) {
      return { name: "Claude", full: "Anthropic Claude", model: "Claude 3.5 Sonnet / Haiku (Auto)", icon: "mdi-brain", color: "text-amber-700 bg-amber-50 border-amber-200" };
    }
    if (clean.startsWith("xai-")) {
      return { name: "Grok", full: "xAI Grok", model: "Grok-2 / Grok-beta (Auto)", icon: "mdi-flash", color: "text-purple-700 bg-purple-50 border-purple-200" };
    }
    if (clean.startsWith("sk-")) {
      return { name: "ChatGPT", full: "OpenAI ChatGPT", model: "GPT-4o / GPT-4o Mini (Auto)", icon: "mdi-robot", color: "text-emerald-700 bg-emerald-50 border-emerald-200" };
    }
    if (clean.startsWith("AIza") || clean.length > 5) {
      return { name: "Gemini", full: "Google Gemini", model: "Gemini 1.5 Flash / 2.0 Flash (Auto)", icon: "mdi-google", color: "text-blue-700 bg-blue-50 border-blue-200" };
    }
    return { name: "AI", full: "Multi-Provider AI", model: "Auto sesuai langganan", icon: "mdi-key-variant", color: "text-slate-700 bg-slate-50 border-slate-200" };
  };

  const handleSaveApiKey = () => {
    const trimmedKey = apiKeyInput.trim();
    if (!trimmedKey) {
      setApiKeyError("Kolom API Key tidak boleh kosong. Silakan masukkan API Key Anda.");
      return;
    }
    setApiKeyError("");
    localStorage.setItem("monev_api_key", trimmedKey);
    setApiKey(trimmedKey);
    setShowApiKeyModal(false);
  };

  // Fetch runtime Turnstile Site Key from Worker if not inlined at build time
  useEffect(() => {
    if (!showKemnakerModal || turnstileSiteKey) return;
    let active = true;
    fetch("/api/kemnaker/login")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && typeof data?.turnstileSiteKey === "string" && data.turnstileSiteKey.trim()) {
          setTurnstileSiteKey(data.turnstileSiteKey.trim());
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [showKemnakerModal, turnstileSiteKey]);

  // Render Cloudflare Turnstile widget when Kemnaker login modal is open
  useEffect(() => {
    if (!showKemnakerModal || !turnstileSiteKey) {
      setTurnstileToken("");
      setTurnstileError("");
      return;
    }

    let cancelled = false;

    const mountWidget = () => {
      if (cancelled || !turnstileContainerRef.current || !window.turnstile) return;
      if (turnstileWidgetIdRef.current) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }

      turnstileWidgetIdRef.current = window.turnstile.render(
        turnstileContainerRef.current,
        {
          sitekey: turnstileSiteKey,
          theme: "light",
          callback: (token: string) => {
            if (cancelled) return;
            setTurnstileToken(token);
            setTurnstileError("");
          },
          "expired-callback": () => {
            if (cancelled) return;
            setTurnstileToken("");
          },
          "error-callback": () => {
            if (cancelled) return;
            setTurnstileToken("");
            setTurnstileError("Gagal memuat verifikasi Turnstile. Coba muat ulang halaman.");
          },
        }
      );
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const scriptId = "cf-turnstile-script";
      let script = document.getElementById(scriptId) as HTMLScriptElement | null;
      const onLoad = () => mountWidget();

      if (!script) {
        script = document.createElement("script");
        script.id = scriptId;
        script.src =
          "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        script.addEventListener("load", onLoad);
        script.addEventListener("error", () => {
          if (!cancelled) {
            setTurnstileError("Gagal memuat skrip Cloudflare Turnstile.");
          }
        });
        document.head.appendChild(script);
      } else {
        script.addEventListener("load", onLoad);
      }

      return () => {
        cancelled = true;
        script?.removeEventListener("load", onLoad);
        if (turnstileWidgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.remove(turnstileWidgetIdRef.current);
          } catch {
            // ignore
          }
          turnstileWidgetIdRef.current = null;
        }
      };
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [showKemnakerModal, turnstileSiteKey]);

  const handleKemnakerLogin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!kemnakerUsername.trim() || !kemnakerPassword) {
      setKemnakerLoginError("Email / No. HP / NIK dan password wajib diisi.");
      return;
    }

    if (turnstileSiteKey && !turnstileToken) {
      setKemnakerLoginError("Harap selesaikan verifikasi keamanan Cloudflare Turnstile.");
      return;
    }

    setKemnakerLoginLoading(true);
    setKemnakerLoginError("");

    try {
      const res = await fetch("/api/kemnaker/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: kemnakerUsername.trim(),
          password: kemnakerPassword,
          turnstileToken: turnstileToken || undefined,
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.access_token) {
        throw new Error(data?.error || `Login gagal (HTTP ${res.status}).`);
      }

      setKemnakerToken(data.access_token);
      setKemnakerUser(data.user || null);
      localStorage.setItem("kemnaker_monev_token", data.access_token);
      if (data.user) {
        localStorage.setItem("kemnaker_monev_user", JSON.stringify(data.user));
      }

      setKemnakerPassword("");
      setTurnstileToken("");
      setShowKemnakerModal(false);
      setSubmitResult(null);
    } catch (err: unknown) {
      setKemnakerLoginError(err instanceof Error ? err.message : "Login gagal.");
      if (turnstileSiteKey && turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.reset(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        setTurnstileToken("");
      }
    } finally {
      setKemnakerLoginLoading(false);
    }
  };

  const handleKemnakerLogout = () => {
    setKemnakerToken("");
    setKemnakerUser(null);
    localStorage.removeItem("kemnaker_monev_token");
    localStorage.removeItem("kemnaker_monev_user");
    setSubmitResult(null);
  };

  const addScreenshotFiles = useCallback(
    async (incoming: FileList | File[]) => {
      const imageFiles = Array.from(incoming).filter((file) =>
        file.type.startsWith("image/")
      );
      if (imageFiles.length === 0) {
        setScreenshotNotice("Hanya file gambar (PNG, JPG, WebP) yang didukung.");
        return;
      }

      const remainingSlots = MAX_SCREENSHOTS - screenshots.length;
      if (remainingSlots <= 0) {
        setScreenshotNotice(`Maksimal ${MAX_SCREENSHOTS} screenshot per generate.`);
        return;
      }

      const filesToProcess = imageFiles.slice(0, remainingSlots);
      if (imageFiles.length > remainingSlots) {
        setScreenshotNotice(
          `Maksimal ${MAX_SCREENSHOTS} screenshot. ${imageFiles.length - remainingSlots} gambar dilewati.`
        );
      } else {
        setScreenshotNotice("");
      }

      setCompressingImages(true);
      try {
        const compressed = await Promise.all(
          filesToProcess.map((file) => compressScreenshotFile(file))
        );
        setScreenshots((prev) => [...prev, ...compressed].slice(0, MAX_SCREENSHOTS));
      } catch (err) {
        setScreenshotNotice(
          err instanceof Error ? err.message : "Gagal memproses screenshot."
        );
      } finally {
        setCompressingImages(false);
      }
    },
    [screenshots.length]
  );

  // Support global Cmd+V / Ctrl+V clipboard screenshot paste when status is Hadir
  useEffect(() => {
    const handleWindowPaste = (e: ClipboardEvent) => {
      if (status !== "Hadir") return;
      if (showApiKeyModal || showKemnakerModal || showExtensionModal) return;

      const items = e.clipboardData?.items;
      if (!items) return;

      const pastedImages: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) pastedImages.push(file);
        }
      }

      if (pastedImages.length > 0) {
        e.preventDefault();
        addScreenshotFiles(pastedImages);
      }
    };

    window.addEventListener("paste", handleWindowPaste);
    return () => window.removeEventListener("paste", handleWindowPaste);
  }, [status, showApiKeyModal, showKemnakerModal, showExtensionModal, addScreenshotFiles]);

  const handleGenerate = useCallback(async () => {
    const hasText = Boolean(aktivitas.trim());
    const hasImages = status === "Hadir" && screenshots.length > 0;
    if (!hasText && !hasImages) return;

    setLoading(true);
    setError("");
    setSubmitResult(null);

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status,
          aktivitas: aktivitas.trim(),
          images: hasImages
            ? screenshots.map(({ mimeType, data }) => ({ mimeType, data }))
            : undefined,
          customApiKey: apiKey || undefined,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Gagal menghasilkan laporan.");
      }

      setReport(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Terjadi kesalahan.");
    } finally {
      setLoading(false);
    }
  }, [aktivitas, status, screenshots, apiKey]);

  const handleSubmitToMonev = async () => {
    if (!kemnakerToken) {
      setKemnakerLoginError("");
      setShowKemnakerModal(true);
      return;
    }

    if (!isConfirmed) {
      setSubmitResult({
        ok: false,
        msg: "Harap centang pernyataan peninjauan isian laporan terlebih dahulu sebelum mengirim.",
      });
      return;
    }

    const kemnakerStatus = STATUS_MAP[status];

    // Validation for Hadir
    if (kemnakerStatus === "PRESENT") {
      if (!report) {
        setSubmitResult({
          ok: false,
          msg: "Generate laporan terlebih dahulu sebelum mengirim ke Monev.",
        });
        return;
      }
      const shortFields: string[] = [];
      if ((report.uraian_aktivitas || "").trim().length < 100) {
        shortFields.push("Uraian Aktivitas");
      }
      if ((report.pembelajaran || "").trim().length < 100) {
        shortFields.push("Pembelajaran yang Diperoleh");
      }
      if ((report.kendala || "").trim().length < 100) {
        shortFields.push("Kendala yang Dialami");
      }

      if (shortFields.length > 0) {
        setSubmitResult({
          ok: false,
          msg: `Sistem Monev mensyaratkan minimal 100 karakter untuk: ${shortFields.join(
            ", "
          )}. Perpanjang isian Anda lalu coba kirim kembali.`,
        });
        return;
      }
    }

    // Validation for Tidak Hadir Dengan Keterangan
    if (kemnakerStatus === "ON_LEAVE") {
      const reason = (report?.alasan_tidak_hadir || aktivitas).trim();
      if (reason.length < 100) {
        setSubmitResult({
          ok: false,
          msg: "Sistem Monev mensyaratkan minimal 100 karakter untuk Alasan Tidak Hadir. Silakan lengkapi alasan Anda.",
        });
        return;
      }
    }

    setSubmitLoading(true);
    setSubmitResult(null);

    const wibDate = getWibDateString();

    try {
      const payloadData: {
        date: string;
        status: "PRESENT" | "ON_LEAVE" | "ABSENT";
        activity_log?: string;
        lesson_learned?: string;
        obstacles?: string;
        leave_reason?: string;
        participant_id?: string | number;
      } = {
        date: wibDate,
        status: kemnakerStatus,
        participant_id: kemnakerUser?.id,
      };

      if (kemnakerStatus === "PRESENT" && report) {
        payloadData.activity_log = report.uraian_aktivitas || "";
        payloadData.lesson_learned = report.pembelajaran || "";
        payloadData.obstacles = report.kendala || "";
      } else if (kemnakerStatus === "ON_LEAVE") {
        const leaveText = (report?.alasan_tidak_hadir || aktivitas).trim();
        payloadData.leave_reason = leaveText;
      } else if (kemnakerStatus === "ABSENT") {
        payloadData.leave_reason = "";
      }

      const res = await fetch("/api/kemnaker/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: kemnakerToken,
          payload: payloadData,
        }),
      });

      const data = await res.json().catch(() => null);

      if (res.status === 401) {
        handleKemnakerLogout();
        throw new Error(
          data?.error || "Sesi Monev telah berakhir atau token kedaluwarsa. Silakan login ulang."
        );
      }

      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Pengiriman gagal (HTTP ${res.status}).`);
      }

      const now = new Date();
      const timeLabel = `${now.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Jakarta",
      })} WIB`;

      const summaryText =
        status === "Hadir"
          ? (report?.uraian_aktivitas || aktivitas || "").trim()
          : status === "Tidak Hadir Dengan Keterangan"
          ? (report?.alasan_tidak_hadir || aktivitas || "").trim()
          : "Tidak hadir tanpa keterangan";

      const newEntry: MonevHistoryItem = {
        id: `${wibDate}-${now.getTime()}`,
        date: wibDate,
        submittedAt: now.toISOString(),
        timeLabel,
        status,
        summary: summaryText.slice(0, 220),
      };

      setSubmitHistory((prev) => {
        const updated = [newEntry, ...prev.filter((item) => item.date !== wibDate)].slice(0, 30);
        try {
          localStorage.setItem(MONEV_HISTORY_STORAGE_KEY, JSON.stringify(updated));
        } catch {
          // ignore quota errors
        }
        return updated;
      });

      try {
        localStorage.removeItem(MONEV_DRAFT_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }

      setSubmitResult({
        ok: true,
        msg: `Laporan kehadiran "${status}" berhasil tercatat di Monev Kemnaker untuk tanggal ${wibDate}.`,
      });
    } catch (err: unknown) {
      setSubmitResult({
        ok: false,
        msg: err instanceof Error ? err.message : "Pengiriman absensi gagal.",
      });
    } finally {
      setSubmitLoading(false);
    }
  };

  const handleCopyAll = async () => {
    if (!report) return;
    let fullText = "";
    if (status === "Hadir") {
      fullText = `Uraian Aktivitas:
${report.uraian_aktivitas || ""}

Pembelajaran yang Diperoleh:
${
        report.pembelajaran || ""
      }

Kendala yang Dialami:
${report.kendala || ""}`;
    } else if (status === "Tidak Hadir Dengan Keterangan") {
      fullText = `Alasan Tidak Hadir:
${report.alasan_tidak_hadir || ""}`;
    }
    if (!fullText) return;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopyAllDone(true);
      setTimeout(() => setCopyAllDone(false), 2500);
    } catch {
      /* fallback silently */
    }
  };

  const handleApplyPreset = (presetText: string) => {
    setAktivitas(presetText);
    setError("");
  };

  const statusOptions: { key: Status; label: string; badgeColor: string; activeClass: string }[] = [
    {
      key: "Hadir",
      label: "Hadir",
      badgeColor: "bg-emerald-50 text-emerald-700 border-emerald-200",
      activeClass: "bg-emerald-600 border-emerald-600 text-white shadow-md shadow-emerald-200",
    },
    {
      key: "Tidak Hadir Dengan Keterangan",
      label: "Tidak Hadir Dengan Keterangan",
      badgeColor: "bg-amber-50 text-amber-700 border-amber-200",
      activeClass: "bg-amber-500 border-amber-500 text-white shadow-md shadow-amber-200",
    },
    {
      key: "Tidak Hadir Tanpa Keterangan",
      label: "Tidak Hadir Tanpa Keterangan",
      badgeColor: "bg-rose-50 text-rose-700 border-rose-200",
      activeClass: "bg-rose-500 border-rose-500 text-white shadow-md shadow-rose-200",
    },
  ];

  const allValid =
    status === "Hadir"
      ? Boolean(
          report &&
            (report.uraian_aktivitas || "").length >= 100 &&
            (report.pembelajaran || "").length >= 100 &&
            (report.kendala || "").length >= 100
        )
      : status === "Tidak Hadir Dengan Keterangan"
      ? Boolean(report && (report.alasan_tidak_hadir || "").length >= 100)
      : true;

  // Debounced auto-save for draft input
  useEffect(() => {
    if (!draftRestoredRef.current) return;
    const timer = setTimeout(() => {
      try {
        if (!aktivitas.trim()) {
          localStorage.removeItem(MONEV_DRAFT_STORAGE_KEY);
        } else {
          localStorage.setItem(
            MONEV_DRAFT_STORAGE_KEY,
            JSON.stringify({ aktivitas, status, updatedAt: Date.now() })
          );
        }
      } catch {
        // ignore quota errors
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [aktivitas, status]);

  const wibToday = getWibDateString();
  const todaySubmission = submitHistory.find((item) => item.date === wibToday) || null;
  const visibleHistory = showAllHistory ? submitHistory : submitHistory.slice(0, 5);

  const handleClearHistory = () => {
    setSubmitHistory([]);
    setShowAllHistory(false);
    try {
      localStorage.removeItem(MONEV_HISTORY_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden flex flex-col text-surface-900 font-sans selection:bg-slate-900 selection:text-white">
      {/* Ambient Atmosphere & Dot Grid Canvas matching GenMagang */}
      <div className="ambient-glow-lavender" aria-hidden="true" />
      <div className="ambient-glow-yellow" aria-hidden="true" />
      <div className="ambient-glow-center" aria-hidden="true" />
      <div className="waypilot-canvas" aria-hidden="true" />

      {/* ─── Fixed Floating Navbar (Pill Capsule) ─────────────────────────── */}
      <header className="fixed top-3 sm:top-5 left-0 right-0 z-50 px-3 sm:px-4 w-full max-w-6xl mx-auto pointer-events-none">
        <nav className="liquid-glass-pill rounded-full px-3.5 sm:px-5 py-2 sm:py-2.5 flex items-center justify-between gap-2 sm:gap-4 shadow-lg border border-white/85 pointer-events-auto">
          
          {/* Logo & Breadcrumb Navigation */}
          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0 min-w-0">
            <Link
              href="/"
              className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-600 via-blue-700 to-indigo-700 flex items-center justify-center text-white shadow-md shadow-blue-500/25 hover:scale-105 transition-transform shrink-0"
              title="Kembali ke Beranda GenMagang"
            >
              <i className="mdi mdi-school text-lg" />
            </Link>
            <div className="flex flex-col text-left shrink-0">
              <div className="flex items-center gap-1.5 leading-none">
                <Link
                  href="/"
                  className="font-extrabold text-[0.95rem] sm:text-[1.05rem] tracking-tight text-slate-900 hover:text-blue-600 transition-colors whitespace-nowrap"
                >
                  Gen<span className="text-blue-600">Magang</span>
                </Link>
                <span className="text-slate-300 font-bold">/</span>
                <span className="font-extrabold text-[0.95rem] sm:text-[1.05rem] tracking-tight text-emerald-700 whitespace-nowrap">
                  GenMonev
                </span>
              </div>
              <span className="text-[0.55rem] sm:text-[0.6rem] text-slate-400 font-bold tracking-wider uppercase whitespace-nowrap">
                MagangHub Kemnaker Auto-Formulator
              </span>
            </div>

            {/* Validation Badge Tag - matching Image 2, strictly single line */}
            <div className="hidden lg:flex items-center ml-1 sm:ml-2 shrink-0">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 text-[11px] font-semibold shadow-2xs whitespace-nowrap shrink-0">
                <i className="mdi mdi-check-decagram text-emerald-500 text-xs shrink-0" />
                <span>Min. 100 Karakter Lolos Validasi</span>
              </span>
            </div>
          </div>

          {/* Right Header Statuses & Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Optional Browser Auto-Open Extension Modal Trigger */}
            <button
              type="button"
              onClick={() => setShowExtensionModal(true)}
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold text-slate-700 bg-white/75 hover:bg-white border border-slate-200/70 shadow-2xs hover:border-slate-300 transition-all cursor-pointer whitespace-nowrap shrink-0"
              title="Unduh Ekstensi Browser Auto-Open GenMonev (16:00 Weekdays)"
            >
              <i className="mdi mdi-puzzle-outline text-emerald-600 text-sm" />
              <span>Ekstensi Auto-Open</span>
            </button>
            <button
              type="button"
              onClick={() => setShowExtensionModal(true)}
              className="inline-flex sm:hidden items-center justify-center w-8 h-8 rounded-full text-slate-700 bg-white/75 hover:bg-white border border-slate-200/70 shadow-2xs transition-all cursor-pointer shrink-0"
              title="Ekstensi Auto-Open GenMonev (16:00 Weekdays)"
            >
              <i className="mdi mdi-puzzle-outline text-emerald-600 text-sm" />
            </button>

            {/* Kemnaker Auth Status (Only shown if connected, keeping navbar neat and clean like Image 2) */}
            {kemnakerToken && (
              <div className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium shadow-2xs whitespace-nowrap shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                <span className="max-w-[100px] truncate">{kemnakerUser?.name || "Kemnaker"}</span>
              </div>
            )}

            {/* API Key Modal Button */}
            <button
              type="button"
              onClick={() => {
                setApiKeyInput(apiKey);
                setApiKeyError("");
                setShowApiKeyModal(true);
              }}
              className={`flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all border cursor-pointer shadow-2xs whitespace-nowrap shrink-0 ${
                apiKey
                  ? "bg-slate-900 border-slate-900 text-white hover:bg-black"
                  : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              <i className={`mdi ${apiKey ? getProviderInfo(apiKey).icon : "mdi-key-variant"} text-sm shrink-0`} />
              <span className="hidden md:inline">{apiKey ? `AI: ${getProviderInfo(apiKey).name}` : "Set API Key"}</span>
            </button>

            {/* WIB Clock */}
            <div className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/70 text-xs font-mono text-slate-700 border border-slate-200/70 shadow-2xs whitespace-nowrap shrink-0">
              <i className="mdi mdi-clock-outline text-slate-400 shrink-0" />
              <span>{currentTime || "16:00:00"} WIB</span>
            </div>
          </div>
        </nav>
      </header>

      {/* ─── Main Content Layout (Offset for fixed floating navbar) ─────── */}
      <main className="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-24 sm:pt-28 pb-12 flex flex-col justify-start">
        
        {/* Sub-Header Notice Bar */}
        <div className="mb-6 flex flex-col md:flex-row md:items-center justify-between gap-3 p-4 rounded-3xl liquid-glass-card border border-white/85 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <i className="mdi mdi-shield-check-outline text-lg" />
            </div>
            <div>
              <p className="text-xs font-bold text-surface-900">
                Format Pelaporan Resmi Kemnaker RI &middot; {currentDate}
              </p>
              <p className="text-[11px] text-surface-500">
                Semua isian otomatis diformulasikan di atas 100 karakter dengan bahasa formal korporat siap lolos audit.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
            {todaySubmission ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
                <i className="mdi mdi-check-circle text-sm" />
                <span>Hari ini sudah dikirim ({todaySubmission.timeLabel})</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                <span>Hari ini belum dikirim</span>
              </span>
            )}
            <span className="text-[11px] font-mono text-surface-400 bg-surface-100 px-2.5 py-1 rounded-lg">
              Portal: monev.maganghub.kemnaker.go.id
            </span>
          </div>
        </div>

        {/* 2-Column Responsive Dashboard Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          
          {/* ═════════════════════════════════════════════════════════════════
              LEFT COLUMN: Form Input & Options (5 cols)
              ═════════════════════════════════════════════════════════════════ */}
          <div className="lg:col-span-5 space-y-5">
            
            {/* 1. Status Kehadiran Card */}
            <div className="liquid-glass-card rounded-3xl border border-white/85 shadow-xl p-5 sm:p-6 space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider text-primary-800 flex items-center gap-1.5">
                  <i className="mdi mdi-checkbox-marked-circle-outline text-emerald-600 text-sm" />
                  Status Kehadiran Hari Ini
                </label>
                <span className="text-[10px] text-surface-400 font-mono">Status Aktual</span>
              </div>

              {/* Status Radio Options */}
              <div className="space-y-2">
                {statusOptions.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => handleStatusChange(opt.key)}
                    className={`w-full py-2.5 px-3.5 rounded-xl text-xs font-semibold border-2 transition-all duration-200 cursor-pointer flex items-center justify-between text-left ${
                      status === opt.key
                        ? opt.activeClass
                        : "bg-white border-surface-200 text-surface-700 hover:border-surface-300 hover:bg-surface-50"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {status === opt.key ? (
                      <i className="mdi mdi-check text-base shrink-0 font-bold" />
                    ) : (
                      <span className="w-3.5 h-3.5 rounded-full border border-surface-300 shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* 2. Catatan Aktivitas / Alasan Input Card */}
            {status === "Hadir" ? (
              <div className="liquid-glass-card rounded-3xl border border-white/85 shadow-xl p-5 sm:p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <label
                      htmlFor="aktivitas-input"
                      className="block text-xs font-bold uppercase tracking-wider text-primary-800"
                    >
                      Poin Catatan Harian
                    </label>
                    <p className="text-[11px] text-surface-500 mt-0.5">
                      Tulis poin kegiatan singkat atau pilih contoh preset di bawah.
                    </p>
                  </div>
                  {aktivitas && (
                    <button
                      type="button"
                      onClick={() => setAktivitas("")}
                      className="text-[11px] text-surface-400 hover:text-red-500 transition-colors"
                    >
                      Bersihkan
                    </button>
                  )}
                </div>

                {/* Quick Preset Chips */}
                <div>
                  <div className="text-[10px] font-bold text-surface-400 uppercase tracking-wider mb-1.5 flex items-center gap-1">
                    <span>💡 Contoh Cepat (Klik untuk Isi):</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => handleApplyPreset(preset.text)}
                        className="text-[11px] px-2.5 py-1 rounded-lg bg-surface-100 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-200 border border-surface-200 text-surface-600 transition-all cursor-pointer flex items-center gap-1"
                      >
                        <span>{preset.icon}</span>
                        <span>{preset.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Textarea */}
                <textarea
                  id="aktivitas-input"
                  value={aktivitas}
                  onChange={(e) => setAktivitas(e.target.value)}
                  rows={8}
                  placeholder={`- briefing proyek sistem transaksi
- membuat komponen UI responsive
- diskusi dengan mentor tentang validasi data
- tidak ada kesulitan berarti hari ini`}
                  className="w-full px-3.5 py-3 rounded-xl border border-surface-200 text-xs sm:text-sm text-surface-800 bg-surface-50/50 placeholder:text-surface-400 resize-none focus:outline-none focus:ring-2 focus:ring-primary-400/40 focus:border-primary-400 focus:bg-white hover:border-surface-300 transition-all leading-relaxed font-sans"
                />

                <div className="flex items-center justify-between text-[11px] text-surface-400 pt-0.5">
                  <span>
                    {aktivitas.length} karakter diinput
                    {aktivitas.trim() && (
                      <span className="ml-2 text-emerald-600/80 font-medium">&middot; Draft tersimpan otomatis</span>
                    )}
                  </span>
                  <span className="hidden sm:inline">Bisa diisi teks, screenshot, atau keduanya</span>
                </div>

                {/* Screenshot Pekerjaan Dropzone (Opsional) */}
                <div className="pt-3 border-t border-surface-100 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-primary-800">
                        Screenshot Pekerjaan
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80">
                        {screenshots.length}/{MAX_SCREENSHOTS}
                      </span>
                    </div>
                    {screenshots.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setScreenshots([]);
                          setScreenshotNotice("");
                        }}
                        className="text-[11px] text-surface-400 hover:text-red-500 transition-colors cursor-pointer"
                      >
                        Hapus Semua
                      </button>
                    )}
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        addScreenshotFiles(e.target.files);
                      }
                      e.target.value = "";
                    }}
                  />

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (screenshots.length < MAX_SCREENSHOTS) {
                        fileInputRef.current?.click();
                      }
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === "Enter" || e.key === " ") && screenshots.length < MAX_SCREENSHOTS) {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (screenshots.length < MAX_SCREENSHOTS) {
                        setIsDraggingOver(true);
                      }
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      setIsDraggingOver(false);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingOver(false);
                      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        addScreenshotFiles(e.dataTransfer.files);
                      }
                    }}
                    className={`rounded-xl border-2 border-dashed px-4 py-3.5 text-center transition-all ${
                      screenshots.length >= MAX_SCREENSHOTS
                        ? "border-slate-200 bg-slate-50/70 opacity-60 cursor-not-allowed"
                        : isDraggingOver
                        ? "border-emerald-500 bg-emerald-50/80 scale-[1.01] cursor-copy"
                        : "border-surface-200 bg-surface-50/50 hover:border-emerald-400 hover:bg-emerald-50/30 cursor-pointer"
                    }`}
                  >
                    <div className="flex flex-col items-center gap-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-surface-700">
                        <i
                          className={`mdi ${
                            compressingImages
                              ? "mdi-loading mdi-spin text-emerald-600"
                              : "mdi-image-multiple-outline text-emerald-600"
                          } text-base`}
                        />
                        <span>
                          {compressingImages
                            ? "Mengompres screenshot..."
                            : screenshots.length >= MAX_SCREENSHOTS
                            ? `Batas ${MAX_SCREENSHOTS} screenshot tercapai`
                            : "Pilih gambar, drag & drop, atau tekan Cmd+V / Ctrl+V"}
                        </span>
                      </div>
                      <p className="text-[11px] text-surface-400">
                        Maks. {MAX_SCREENSHOTS} screenshot &middot; Otomatis dikompres agar cepat dirangkum AI
                      </p>
                    </div>
                  </div>

                  {screenshotNotice && (
                    <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5">
                      {screenshotNotice}
                    </p>
                  )}

                  {screenshots.length > 0 && (
                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                      {screenshots.map((shot, idx) => (
                        <div
                          key={shot.id}
                          className="relative group rounded-lg overflow-hidden border border-surface-200 bg-slate-100"
                        >
                          <img
                            src={shot.previewUrl}
                            alt={`Screenshot ${idx + 1}`}
                            className="w-full h-16 object-cover"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setScreenshots((prev) => prev.filter((item) => item.id !== shot.id));
                              setScreenshotNotice("");
                            }}
                            title="Hapus screenshot"
                            className="absolute top-1 right-1 w-5 h-5 rounded-full bg-slate-900/75 text-white hover:bg-red-600 flex items-center justify-center text-xs transition-colors cursor-pointer"
                          >
                            <i className="mdi mdi-close text-xs" />
                          </button>
                          <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-slate-900/70 text-white text-[9px] font-mono">
                            #{idx + 1} &middot; {Math.max(1, Math.round(shot.sizeBytes / 1024))}KB
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : status === "Tidak Hadir Dengan Keterangan" ? (
              <div className="bg-white rounded-2xl border border-surface-200/80 shadow-sm p-5 space-y-3">
                <label
                  htmlFor="izin-input"
                  className="block text-xs font-bold uppercase tracking-wider text-amber-700"
                >
                  Catatan Alasan Izin / Sakit
                </label>
                <p className="text-[11px] text-surface-500">
                  Tuliskan alasan izin/sakit secara singkat. AI akan menyusun narasi santun formal minimal 100 karakter.
                </p>
                <textarea
                  id="izin-input"
                  value={aktivitas}
                  onChange={(e) => setAktivitas(e.target.value)}
                  rows={6}
                  placeholder="Contoh: Mengalami demam dan flu, sudah berkonsultasi ke dokter dan beristirahat sesuai instruksi..."
                  className="w-full px-3.5 py-3 rounded-xl border border-surface-200 text-xs sm:text-sm text-surface-800 bg-white placeholder:text-surface-400 resize-none focus:outline-none focus:ring-2 focus:ring-amber-400/40 focus:border-amber-400 leading-relaxed font-sans"
                />
              </div>
            ) : (
              <div className="bg-white rounded-2xl border border-rose-200/80 shadow-sm p-5 space-y-2">
                <div className="flex items-center gap-2 text-rose-600 text-xs font-bold uppercase tracking-wider">
                  <i className="mdi mdi-information-outline text-base shrink-0" />
                  Status Tanpa Keterangan
                </div>
                <p className="text-xs text-surface-600 leading-relaxed">
                  Status <strong>Tidak Hadir Tanpa Keterangan</strong> tidak mensyaratkan penulisan uraian laporan harian pada sistem Kemnaker. Anda dapat langsung mencentang konfirmasi peninjauan dan mengirim status ke server Monev.
                </p>
              </div>
            )}

            {/* 3. Generate Action Button */}
            {status !== "Tidak Hadir Tanpa Keterangan" && (
              <button
                id="generate-button"
                type="button"
                onClick={handleGenerate}
                disabled={
                  loading ||
                  compressingImages ||
                  (status === "Tidak Hadir Dengan Keterangan"
                    ? !aktivitas.trim()
                    : !aktivitas.trim() && screenshots.length === 0)
                }
                className={`w-full px-5 py-3.5 rounded-full font-bold text-sm transition-[filter,box-shadow,background-color,border-color] duration-200 flex items-center justify-center gap-2 ${
                  loading || compressingImages
                    ? "bg-slate-100 text-slate-400 border border-slate-200 cursor-wait"
                    : (status === "Tidak Hadir Dengan Keterangan"
                        ? !aktivitas.trim()
                        : !aktivitas.trim() && screenshots.length === 0)
                    ? "bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed"
                    : status === "Tidak Hadir Dengan Keterangan"
                    ? "bg-gradient-to-r from-amber-500 to-amber-600 text-white shadow-[0_4px_14px_rgba(245,158,11,0.28)] hover:brightness-105 hover:shadow-[0_6px_20px_rgba(245,158,11,0.35)] active:brightness-95 cursor-pointer"
                    : "bg-gradient-to-br from-[#134f5c] to-[#10b981] text-white shadow-[0_4px_14px_rgba(19,79,92,0.25)] hover:brightness-105 hover:shadow-[0_6px_20px_rgba(19,79,92,0.35)] active:brightness-95 cursor-pointer"
                }`}
              >
                {loading ? (
                  <>
                    <i className="mdi mdi-loading mdi-spin text-lg shrink-0" />
                    <span>AI Sedang Menyusun Laporan Formal...</span>
                  </>
                ) : (
                  <>
                    <i className="mdi mdi-auto-fix text-lg shrink-0" />
                    <span>
                      {status === "Tidak Hadir Dengan Keterangan"
                        ? "Generate Narasi Izin Resmi"
                        : "Generate Laporan Monev (Min. 100 Karakter)"}
                    </span>
                  </>
                )}
              </button>
            )}

            {/* Error Message Alert */}
            {error && (
              <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2.5">
                <i className="mdi mdi-alert-circle text-base text-red-500 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Terjadi Kesalahan</p>
                  <p className="mt-0.5 text-red-600">{error}</p>
                </div>
              </div>
            )}

            {/* 4. Riwayat Kiriman Monev Card (Compact) */}
            <div className="liquid-glass-card rounded-2xl border border-white/85 shadow-md px-4 py-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-6 h-6 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 border border-emerald-100">
                    <i className="mdi mdi-history text-sm" />
                  </div>
                  <h2 className="text-xs font-bold text-surface-800 flex items-center gap-1.5">
                    <span>Riwayat Kiriman</span>
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">
                      {submitHistory.length}
                    </span>
                  </h2>
                </div>

                {submitHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearHistory}
                    className="text-[11px] font-semibold text-slate-400 hover:text-red-600 transition-colors cursor-pointer"
                  >
                    Hapus
                  </button>
                )}
              </div>

              {submitHistory.length === 0 ? (
                <p className="text-[11px] text-slate-400 py-1">
                  Belum ada riwayat kiriman dari perangkat ini.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {visibleHistory.map((item) => {
                    const badgeStyle =
                      item.status === "Hadir"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : item.status === "Tidak Hadir Dengan Keterangan"
                        ? "bg-amber-50 text-amber-700 border-amber-200"
                        : "bg-rose-50 text-rose-700 border-rose-200";

                    const shortStatus =
                      item.status === "Hadir"
                        ? "Hadir"
                        : item.status === "Tidak Hadir Dengan Keterangan"
                        ? "Izin"
                        : "Alpha";

                    return (
                      <div
                        key={item.id}
                        className="px-3 py-2 rounded-xl bg-white/80 border border-slate-200/70 flex items-center justify-between gap-2.5 min-w-0"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span className="font-mono text-[11px] font-bold text-slate-800 shrink-0">
                            {item.date}
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${badgeStyle}`}>
                            {shortStatus}
                          </span>
                          {item.summary && (
                            <span className="text-[11px] text-slate-500 truncate min-w-0">
                              {item.summary}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400 font-mono shrink-0">
                          {item.timeLabel}
                        </span>
                      </div>
                    );
                  })}

                  {submitHistory.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setShowAllHistory((prev) => !prev)}
                      className="w-full py-1.5 rounded-full border border-slate-200 bg-white/80 hover:bg-white text-[11px] font-semibold text-slate-600 transition-colors cursor-pointer"
                    >
                      {showAllHistory
                        ? "Ringkas"
                        : `Lihat Semua (${submitHistory.length})`}
                    </button>
                  )}
                </div>
              )}
            </div>

          </div>

          {/* ═════════════════════════════════════════════════════════════════
              RIGHT COLUMN: Preview & Auto-Sync Kemnaker (7 cols)
              ═════════════════════════════════════════════════════════════════ */}
          <div className="lg:col-span-7 space-y-5">
            
            {/* 1. Preview Card */}
            <div className="liquid-glass-card rounded-3xl border border-white/85 shadow-xl overflow-hidden flex flex-col min-h-[460px]">
              
              {/* Preview Card Header */}
              <div className="px-5 py-4 border-b border-slate-100/80 flex items-center justify-between bg-white/40">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-bold">
                    <i className="mdi mdi-file-document-check-outline text-lg" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-surface-900">
                      Preview Laporan Monev
                    </h2>
                    <p className="text-[11px] text-surface-500">
                      Standar Kemnaker RI &middot; 3 Bagian Wajib
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {allValid && report && (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold border border-emerald-200">
                      ✓ SIAP KIRIM
                    </span>
                  )}
                  {report && (
                    <button
                      type="button"
                      onClick={handleCopyAll}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer shadow-2xs"
                    >
                      {copyAllDone ? (
                        <>
                          <i className="mdi mdi-check text-emerald-600 text-sm" />
                          <span className="text-emerald-700">Tersalin!</span>
                        </>
                      ) : (
                        <>
                          <i className="mdi mdi-content-copy text-sm" />
                          <span>Salin Semua</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {/* Preview Card Body */}
              <div className="flex-1 p-5 flex flex-col justify-between">
                
                {status === "Tidak Hadir Tanpa Keterangan" ? (
                  <div className="flex flex-col items-center justify-center py-12 text-center space-y-3">
                    <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center">
                      <i className="mdi mdi-alert-circle-outline text-3xl" />
                    </div>
                    <div>
                      <p className="text-surface-800 text-sm font-bold">
                        Status: Tidak Hadir Tanpa Keterangan
                      </p>
                      <p className="text-surface-500 text-xs mt-1 max-w-sm mx-auto">
                        Sesuai sistem Monev Kemnaker, status ini tidak memerlukan isian laporan harian. Silakan langsung verifikasi dan kirim pada panel di bawah.
                      </p>
                    </div>
                  </div>
                ) : loading ? (
                  /* Loading Shimmer State */
                  <div className="space-y-5 py-4">
                    <div className="flex items-center gap-3 p-3 bg-emerald-50/50 rounded-xl border border-emerald-100 text-xs text-emerald-800">
                      <i className="mdi mdi-loading mdi-spin text-base text-emerald-600" />
                      <span>Sedang memproses catatan Anda dengan AI Gemini...</span>
                    </div>
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="space-y-2">
                        <div className="h-4 w-40 bg-surface-100 rounded-md animate-pulse" />
                        <div className="h-20 bg-surface-100 rounded-xl animate-pulse" />
                      </div>
                    ))}
                  </div>
                ) : report ? (
                  /* Report Generated Successfully */
                  status === "Tidak Hadir Dengan Keterangan" ? (
                    <div className="space-y-4">
                      <ReportSection
                        title="Alasan Tidak Hadir"
                        colorClass="bg-amber-50 text-amber-600"
                        icon={<i className="mdi mdi-alert-circle-outline text-base" />}
                        content={report.alasan_tidak_hadir || ""}
                        onEdit={(val) => setReport({ ...report, alasan_tidak_hadir: val })}
                        placeholder="Alasan tidak hadir minimal 100 karakter..."
                      />
                      {report.model && (
                        <div className="flex items-center justify-end gap-1.5 pt-2">
                          <span className="text-[10px] text-surface-400">Model AI:</span>
                          <span className="px-2 py-0.5 rounded-full bg-surface-100 text-[10px] text-surface-600 font-mono">
                            {report.model}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <ReportSection
                        title="1. Uraian Aktivitas"
                        colorClass="bg-blue-50 text-blue-600"
                        icon={<i className="mdi mdi-notebook-edit-outline text-base" />}
                        content={report.uraian_aktivitas || ""}
                        onEdit={(val) => setReport({ ...report, uraian_aktivitas: val })}
                      />
                      <ReportSection
                        title="2. Pembelajaran yang Diperoleh"
                        colorClass="bg-emerald-50 text-emerald-600"
                        icon={<i className="mdi mdi-book-open-variant-outline text-base" />}
                        content={report.pembelajaran || ""}
                        onEdit={(val) => setReport({ ...report, pembelajaran: val })}
                      />
                      <ReportSection
                        title="3. Kendala yang Dialami & Solusi"
                        colorClass="bg-amber-50 text-amber-600"
                        icon={<i className="mdi mdi-alert-outline text-base" />}
                        content={report.kendala || ""}
                        onEdit={(val) => setReport({ ...report, kendala: val })}
                      />

                      {report.model && (
                        <div className="flex items-center justify-end gap-1.5 pt-1">
                          <span className="text-[10px] text-surface-400">Diformulasikan oleh:</span>
                          <span className="px-2 py-0.5 rounded-full bg-surface-100 text-[10px] text-surface-600 font-mono">
                            {report.model}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                ) : (
                  /* Rich Interactive Guide & Empty State Showcase */
                  <div className="flex flex-col justify-center h-full py-6 space-y-5">
                    <div className="text-center space-y-2">
                      <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto text-2xl shadow-inner">
                        📄
                      </div>
                      <h3 className="text-base font-bold text-surface-800">
                        Format Standar Laporan Monev Kemnaker
                      </h3>
                      <p className="text-xs text-surface-500 max-w-md mx-auto">
                        Sistem MagangHub Kemnaker mewajibkan pengisian 3 kategori laporan harian dengan ketentuan minimal 100 karakter per kategori.
                      </p>
                    </div>

                    {/* 3 Criteria Explanation Cards */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                      <div className="p-3.5 rounded-xl bg-surface-50 border border-surface-200/80">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="w-5 h-5 rounded-md bg-blue-100 text-blue-700 font-bold text-[10px] flex items-center justify-center">
                            1
                          </span>
                          <span className="text-xs font-bold text-surface-800">Aktivitas</span>
                        </div>
                        <p className="text-[11px] text-surface-500 leading-snug">
                          Uraian tugas fungsional, proyek, dan implementasi yang dikerjakan.
                        </p>
                        <span className="text-[10px] font-semibold text-emerald-700 mt-2 block">
                          ≥ 100 Karakter
                        </span>
                      </div>

                      <div className="p-3.5 rounded-xl bg-surface-50 border border-surface-200/80">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="w-5 h-5 rounded-md bg-emerald-100 text-emerald-700 font-bold text-[10px] flex items-center justify-center">
                            2
                          </span>
                          <span className="text-xs font-bold text-surface-800">Pembelajaran</span>
                        </div>
                        <p className="text-[11px] text-surface-500 leading-snug">
                          Ilmu teknis, tools, atau soft skill baru yang dipelajari hari ini.
                        </p>
                        <span className="text-[10px] font-semibold text-emerald-700 mt-2 block">
                          ≥ 100 Karakter
                        </span>
                      </div>

                      <div className="p-3.5 rounded-xl bg-surface-50 border border-surface-200/80">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="w-5 h-5 rounded-md bg-amber-100 text-amber-700 font-bold text-[10px] flex items-center justify-center">
                            3
                          </span>
                          <span className="text-xs font-bold text-surface-800">Kendala</span>
                        </div>
                        <p className="text-[11px] text-surface-500 leading-snug">
                          Tantangan yang dihadapi dan cara penyelesaian bersama tim/mentor.
                        </p>
                        <span className="text-[10px] font-semibold text-emerald-700 mt-2 block">
                          ≥ 100 Karakter
                        </span>
                      </div>
                    </div>

                    {/* Pre-fill CTA for quick preview */}
                    <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
                      <div className="text-xs text-emerald-900">
                        <strong>Ingin coba langsung?</strong> Klik contoh preset di samping kiri untuk menguji coba generator AI.
                      </div>
                      <button
                        type="button"
                        onClick={() => handleApplyPreset(QUICK_PRESETS[0].text)}
                        className="px-4 py-1.5 rounded-full bg-gradient-to-br from-[#134f5c] to-[#10b981] text-white text-xs font-bold shadow-sm hover:brightness-105 active:brightness-95 transition-[filter] cursor-pointer shrink-0"
                      >
                        Isi Contoh Frontend Dev
                      </button>
                    </div>

                  </div>
                )}

              </div>
            </div>

            {/* 2. Kirim Otomatis ke Monev Card (Kemnaker Portal Sync) */}
            <div className="liquid-glass-card rounded-3xl border border-white/85 shadow-xl p-5 sm:p-6 space-y-4">
              
              {/* Header section */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-accent-50 text-accent-600 flex items-center justify-center shrink-0 border border-accent-100">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
                      />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm font-bold text-surface-800">
                      Kirim Otomatis ke Monev Kemnaker
                    </h2>
                    <p className="text-[11px] text-surface-500">
                      Sinkronisasi presensi &amp; laporan ke portal monev.maganghub.kemnaker.go.id
                    </p>
                  </div>
                </div>

                {/* Account badge */}
                <div className="shrink-0">
                  {kemnakerToken ? (
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        TERHUBUNG
                      </span>
                      <button
                        type="button"
                        onClick={handleKemnakerLogout}
                        title="Keluar dari akun Kemnaker"
                        className="text-xs text-surface-400 hover:text-red-500 hover:underline transition-colors cursor-pointer"
                      >
                        Keluar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowKemnakerModal(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer shadow-2xs"
                    >
                      <i className="mdi mdi-login text-sm" />
                      <span>Hubungkan Akun</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Status & Information Box */}
              <div className="p-4 rounded-2xl bg-white/70 border border-slate-200/70 space-y-2.5 text-xs shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-surface-500 flex items-center gap-1.5">
                    <i className="mdi mdi-calendar-today text-surface-400" />
                    Tanggal Absensi:
                  </span>
                  <span className="font-semibold text-surface-800 font-mono">
                    {wibToday}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-surface-500 flex items-center gap-1.5">
                    <i className="mdi mdi-account-check-outline text-surface-400" />
                    Status Presensi:
                  </span>
                  <span className="font-semibold text-surface-800">
                    {status} {kemnakerUser?.name ? `(${kemnakerUser.name})` : ""}
                  </span>
                </div>

                <div className="flex items-start justify-between text-[11px] text-surface-400 pt-2 border-t border-surface-200/60">
                  <span className="flex items-center gap-1">
                    <i className="mdi mdi-clock-outline text-surface-400" />
                    Waktu Server: {currentTime} WIB (GMT+7)
                  </span>
                  <span>{currentDate}</span>
                </div>
              </div>

              {/* Confirmation Checkbox */}
              <div>
                <label className="flex items-start gap-2.5 p-2 rounded-xl hover:bg-surface-50 cursor-pointer select-none transition-colors border border-transparent hover:border-surface-200">
                  <input
                    type="checkbox"
                    checked={isConfirmed}
                    onChange={(e) => setIsConfirmed(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-surface-300 text-primary-600 focus:ring-primary-500 cursor-pointer"
                  />
                  <span className="text-xs text-surface-700 leading-relaxed">
                    Saya menyatakan telah meninjau dan memastikan isian laporan ini sudah benar sesuai kegiatan magang hari ini
                  </span>
                </label>
              </div>

              {/* Validation warning if fields under 100 chars */}
              {report && !allValid && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                  <i className="mdi mdi-alert text-base text-amber-500 shrink-0 mt-0.5" />
                  <p>
                    <strong>Perhatian:</strong> Sistem Monev mensyaratkan setiap isian minimal 100 karakter. Lengkapi catatan pada kotak di atas sebelum mengirim.
                  </p>
                </div>
              )}

              {/* Submit result feedback */}
              {submitResult && (
                <div
                  className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                    submitResult.ok
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-red-50 border-red-200 text-red-800"
                  }`}
                >
                  {submitResult.ok ? (
                    <i className="mdi mdi-check-circle text-base text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <i className="mdi mdi-close-circle text-base text-red-500 shrink-0 mt-0.5" />
                  )}
                  <p className="leading-relaxed">{submitResult.msg}</p>
                </div>
              )}

              {/* Today already submitted notice */}
              {todaySubmission && (
                <div className="p-3 rounded-xl bg-emerald-50/80 border border-emerald-200 text-xs text-emerald-800 flex items-start gap-2">
                  <i className="mdi mdi-check-decagram text-base text-emerald-600 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    Presensi hari ini (<strong>{wibToday}</strong>) sudah dikirim pada{" "}
                    <strong>{todaySubmission.timeLabel}</strong> dengan status{" "}
                    <strong>{todaySubmission.status}</strong>.
                  </p>
                </div>
              )}

              {/* Action Button */}
              <div>
                <button
                  type="button"
                  onClick={handleSubmitToMonev}
                  disabled={
                    submitLoading ||
                    (Boolean(kemnakerToken) &&
                      (!isConfirmed || (status !== "Tidak Hadir Tanpa Keterangan" && !report)))
                  }
                  className={`w-full px-5 py-3.5 rounded-full font-bold text-sm transition-[filter,box-shadow,background-color,border-color] duration-200 flex items-center justify-center ${
                    !kemnakerToken
                      ? "bg-slate-900 hover:bg-slate-800 text-white shadow-md cursor-pointer"
                      : submitLoading
                      ? "bg-slate-100 text-slate-400 border border-slate-200 cursor-wait"
                      : !isConfirmed || (status !== "Tidak Hadir Tanpa Keterangan" && !report)
                      ? "bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200"
                      : "bg-gradient-to-br from-[#134f5c] to-[#10b981] text-white shadow-[0_4px_14px_rgba(19,79,92,0.25)] hover:brightness-105 hover:shadow-[0_6px_20px_rgba(19,79,92,0.35)] active:brightness-95 cursor-pointer"
                  }`}
                >
                  {submitLoading ? (
                    <span className="flex items-center gap-2">
                      <i className="mdi mdi-loading mdi-spin text-base" />
                      <span>Mengirimkan Laporan ke Monev Kemnaker...</span>
                    </span>
                  ) : !kemnakerToken ? (
                    <span className="flex items-center gap-2">
                      <i className="mdi mdi-login text-base" />
                      <span>Hubungkan Akun Kemnaker untuk Mengirim</span>
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <i className="mdi mdi-send text-base" />
                      <span>Kirim Laporan ke Monev Kemnaker Sekarang</span>
                    </span>
                  )}
                </button>
              </div>

            </div>

          </div>

        </div>

      </main>

      {/* ─── Minimalist Floating Footer ─────────────────────────────────── */}
      <footer className="relative z-10 print:hidden border-t border-slate-200/60 bg-white/85 md:bg-white/55 md:backdrop-blur-md py-4 sm:py-5 text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-4 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1">
            <div className="w-5 h-5 rounded-md bg-emerald-600 text-white flex items-center justify-center font-bold text-[10px] shrink-0">
              <i className="mdi mdi-school" />
            </div>
            <span className="font-semibold text-slate-700">GenMonev</span>
            <span className="text-slate-300" aria-hidden="true">&middot;</span>
            <span className="text-slate-400">Ekosistem GenMagang</span>
          </div>
          <div className="flex flex-wrap items-center justify-center sm:justify-end gap-x-4 gap-y-1.5 text-slate-600 font-medium">
            <Link href="/" className="hover:text-emerald-700 transition-colors">Beranda</Link>
            <Link href="/notulen" className="hover:text-emerald-700 transition-colors">GenNotulis</Link>
            <a
              href="https://monev.maganghub.kemnaker.go.id"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-emerald-700 transition-colors inline-flex items-center gap-0.5"
            >
              <span>Portal Kemnaker</span>
              <i className="mdi mdi-arrow-top-right text-xs" />
            </a>
          </div>
        </div>
      </footer>

      {/* ─── API Key Modal ──────────────────────────────────────────────── */}
      {showApiKeyModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-fade-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowApiKeyModal(false);
              setApiKeyError("");
            }
          }}
        >
          <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto bg-white rounded-3xl shadow-2xl border border-slate-200/80 p-5 sm:p-7 animate-scale-in">
            {/* Modal Header */}
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center border border-blue-100">
                  <i className="mdi mdi-key-variant text-xl" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Pengaturan AI Key Multi-Provider
                  </h3>
                  <p className="text-xs text-slate-400">
                    ChatGPT &middot; Claude &middot; Grok &middot; Gemini &middot; Tersimpan Lokal
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowApiKeyModal(false);
                  setApiKeyError("");
                }}
                className="p-1 rounded-lg hover:bg-slate-100 transition-colors text-slate-400 cursor-pointer"
              >
                <i className="mdi mdi-close text-xl" />
              </button>
            </div>

            <p className="text-xs text-slate-600 mb-4 leading-relaxed">
              Masukkan API Key dari provider AI langganan Anda. Sistem akan <strong>mendeteksi provider dan memilih model terbaik secara otomatis</strong> sesuai kuota langganan akun Anda (GPT-4o, Claude 3.5 Sonnet, Grok-2, atau Gemini Flash).
            </p>

            {/* Provider Badges Showcase */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
              <div className={`p-2 rounded-xl border text-center transition-all ${apiKeyInput.startsWith("sk-") && !apiKeyInput.startsWith("sk-ant-") ? "bg-emerald-50 border-emerald-300 ring-2 ring-emerald-400/30" : "bg-slate-50 border-slate-200"}`}>
                <div className="font-bold text-xs text-slate-800 flex items-center justify-center gap-1">
                  <i className="mdi mdi-robot text-emerald-600" />
                  <span>ChatGPT</span>
                </div>
                <span className="text-[10px] text-slate-400">sk-...</span>
              </div>

              <div className={`p-2 rounded-xl border text-center transition-all ${apiKeyInput.startsWith("sk-ant-") ? "bg-amber-50 border-amber-300 ring-2 ring-amber-400/30" : "bg-slate-50 border-slate-200"}`}>
                <div className="font-bold text-xs text-slate-800 flex items-center justify-center gap-1">
                  <i className="mdi mdi-brain text-amber-600" />
                  <span>Claude</span>
                </div>
                <span className="text-[10px] text-slate-400">sk-ant-...</span>
              </div>

              <div className={`p-2 rounded-xl border text-center transition-all ${apiKeyInput.startsWith("xai-") ? "bg-purple-50 border-purple-300 ring-2 ring-purple-400/30" : "bg-slate-50 border-slate-200"}`}>
                <div className="font-bold text-xs text-slate-800 flex items-center justify-center gap-1">
                  <i className="mdi mdi-flash text-purple-600" />
                  <span>Grok</span>
                </div>
                <span className="text-[10px] text-slate-400">xai-...</span>
              </div>

              <div className={`p-2 rounded-xl border text-center transition-all ${apiKeyInput.startsWith("AIza") || (!apiKeyInput.startsWith("sk-") && !apiKeyInput.startsWith("xai-") && apiKeyInput.length > 5) ? "bg-blue-50 border-blue-300 ring-2 ring-blue-400/30" : "bg-slate-50 border-slate-200"}`}>
                <div className="font-bold text-xs text-slate-800 flex items-center justify-center gap-1">
                  <i className="mdi mdi-google text-blue-600" />
                  <span>Gemini</span>
                </div>
                <span className="text-[10px] text-slate-400">AIzaSy...</span>
              </div>
            </div>

            {/* Input & Helper links */}
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tempel API Key Anda:
                </label>
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => {
                    setApiKeyInput(e.target.value);
                    if (apiKeyError) setApiKeyError("");
                  }}
                  placeholder="Tempel API Key (sk-..., sk-ant-..., xai-..., atau AIzaSy...)"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-800 bg-white placeholder:text-slate-400 focus:outline-none font-mono transition-all ${
                    apiKeyError
                      ? "border-red-400 ring-2 ring-red-400/30 focus:border-red-500 focus:ring-red-400/40"
                      : "border-slate-200 focus:ring-2 focus:ring-blue-400/40 focus:border-blue-400"
                  }`}
                />
              </div>

              {/* Alert jika Kolom API Key Kosong */}
              {apiKeyError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2.5 animate-fade-in"
                >
                  <i className="mdi mdi-alert-circle text-base text-red-500 shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <p className="font-bold">Kolom Tidak Boleh Kosong</p>
                    <p className="text-red-600 mt-0.5">{apiKeyError}</p>
                  </div>
                </div>
              )}

              {/* Detected Provider Status Banner */}
              {apiKeyInput.trim() && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs flex items-center gap-2 text-slate-700">
                  <i className="mdi mdi-check-circle text-emerald-600 text-base" />
                  <span>
                    Provider: <strong>{getProviderInfo(apiKeyInput).full}</strong> &middot; Model: <strong>{getProviderInfo(apiKeyInput).model}</strong>
                  </span>
                </div>
              )}

              {/* Links to get keys */}
              <div className="pt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                <span className="font-semibold text-slate-400">Dapatkan Key:</span>
                <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer" className="text-emerald-700 hover:underline">OpenAI ↗</a>
                <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer" className="text-amber-700 hover:underline">Claude ↗</a>
                <a href="https://console.x.ai/" target="_blank" rel="noopener noreferrer" className="text-purple-700 hover:underline">xAI Grok ↗</a>
                <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer" className="text-blue-700 hover:underline">Gemini ↗</a>
              </div>
            </div>

            <div className="flex gap-2 mt-6 pt-2 border-t border-slate-100">
              {apiKey && (
                <button
                  type="button"
                  onClick={() => {
                    setApiKey("");
                    setApiKeyInput("");
                    setApiKeyError("");
                    localStorage.removeItem("monev_api_key");
                    setShowApiKeyModal(false);
                  }}
                  className="px-4 py-2.5 rounded-full border border-red-200 text-xs font-semibold text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                >
                  Hapus Key
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowApiKeyModal(false);
                  setApiKeyError("");
                }}
                className="flex-1 py-2.5 rounded-full border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSaveApiKey}
                className="flex-1 py-2.5 rounded-full bg-gradient-to-br from-[#134f5c] to-[#10b981] text-white text-sm font-bold hover:brightness-105 active:brightness-95 transition-[filter,box-shadow] cursor-pointer shadow-[0_4px_14px_rgba(19,79,92,0.25)]"
              >
                Simpan Key
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Kemnaker Login Modal ───────────────────────────────────────── */}
      {showKemnakerModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-fade-in"
          onClick={(e) => {
            if (e.target === e.currentTarget && !kemnakerLoginLoading) {
              setShowKemnakerModal(false);
            }
          }}
        >
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-surface-200 p-5 sm:p-6 animate-scale-in">
            {/* Modal Header */}
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary-50 text-primary-600 flex items-center justify-center border border-primary-100">
                  <i className="mdi mdi-account-lock-outline text-xl" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-surface-800">
                    Masuk Akun Kemnaker
                  </h3>
                  <p className="text-xs text-surface-400">
                    SIAPkerja ID &middot; MagangHub
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowKemnakerModal(false);
                  setKemnakerLoginError("");
                }}
                disabled={kemnakerLoginLoading}
                className="p-1 rounded-lg hover:bg-surface-100 transition-colors text-surface-400 cursor-pointer disabled:opacity-30"
              >
                <i className="mdi mdi-close text-xl text-surface-400" />
              </button>
            </div>

            <p className="text-xs text-surface-500 mb-4 leading-relaxed">
              Login menggunakan akun SIAPkerja untuk memungkinkan GenMonev mengirim presensi dan laporan langsung ke portal Monev Kemnaker.
            </p>

            <form onSubmit={handleKemnakerLogin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-surface-700 mb-1">
                  Email / Nomor HP / NIK
                </label>
                <input
                  type="text"
                  value={kemnakerUsername}
                  onChange={(e) => setKemnakerUsername(e.target.value)}
                  placeholder="contoh@email.com atau 0812xxxxxxxx"
                  disabled={kemnakerLoginLoading}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-surface-200 text-sm text-surface-800 bg-white placeholder:text-surface-400 focus:outline-none focus:ring-2 focus:ring-primary-400/40 focus:border-primary-400"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-surface-700 mb-1">
                  Kata Sandi (Password)
                </label>
                <div className="relative">
                  <input
                    type={showKemnakerPassword ? "text" : "password"}
                    value={kemnakerPassword}
                    onChange={(e) => setKemnakerPassword(e.target.value)}
                    placeholder="••••••••"
                    disabled={kemnakerLoginLoading}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-surface-200 text-sm text-surface-800 bg-white placeholder:text-surface-400 focus:outline-none focus:ring-2 focus:ring-primary-400/40 focus:border-primary-400 pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKemnakerPassword(!showKemnakerPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-surface-400 hover:text-surface-600 cursor-pointer"
                  >
                    <i className={`mdi ${showKemnakerPassword ? "mdi-eye-off-outline" : "mdi-eye-outline"} text-base`} />
                  </button>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-surface-50 border border-surface-200/70 text-[11px] text-surface-500 flex items-start gap-2">
                <i className="mdi mdi-shield-check-outline text-base text-primary-600 shrink-0 mt-0.5" />
                <span>
                  Kredensial Anda aman dan hanya diproses langsung untuk mendapatkan sesi otorisasi ke server Kemnaker.
                </span>
              </div>

              {turnstileSiteKey && (
                <div className="space-y-1.5">
                  <div ref={turnstileContainerRef} className="flex justify-center min-h-[65px]" />
                  {turnstileError && (
                    <p className="text-[11px] text-center text-red-600">{turnstileError}</p>
                  )}
                </div>
              )}

              {kemnakerLoginError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                  <i className="mdi mdi-alert-circle text-base text-red-500 shrink-0 mt-0.5" />
                  <p>{kemnakerLoginError}</p>
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowKemnakerModal(false);
                    setKemnakerLoginError("");
                  }}
                  disabled={kemnakerLoginLoading}
                  className="flex-1 py-2.5 rounded-full border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={kemnakerLoginLoading || (Boolean(turnstileSiteKey) && !turnstileToken)}
                  className="flex-1 py-2.5 rounded-full bg-gradient-to-br from-[#134f5c] to-[#10b981] text-white text-sm font-bold hover:brightness-105 active:brightness-95 transition-[filter,box-shadow] cursor-pointer flex items-center justify-center gap-2 shadow-[0_4px_14px_rgba(19,79,92,0.25)] disabled:opacity-50"
                >
                  {kemnakerLoginLoading ? (
                    <>
                      <i className="mdi mdi-loading mdi-spin text-base" />
                      <span>Menghubungkan...</span>
                    </>
                  ) : (
                    <>
                      <i className="mdi mdi-login text-base" />
                      <span>Masuk &amp; Hubungkan</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── Browser Extension Modal (Optional Auto-Open 16:00 Weekdays) ─── */}
      {showExtensionModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-fade-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowExtensionModal(false);
            }
          }}
        >
          <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto bg-white rounded-3xl shadow-2xl border border-slate-200/80 p-5 sm:p-7 animate-scale-in">
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center border border-emerald-100 shrink-0">
                  <i className="mdi mdi-puzzle-outline text-xl" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Ekstensi Browser Auto-Open
                  </h3>
                  <p className="text-xs text-slate-400">
                    Chrome &middot; Brave &middot; Edge &middot; Arc (Basis Chromium)
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowExtensionModal(false)}
                className="p-1 rounded-lg hover:bg-slate-100 transition-colors text-slate-400 cursor-pointer"
                aria-label="Tutup modal ekstensi"
              >
                <i className="mdi mdi-close text-xl" />
              </button>
            </div>

            <p className="text-xs text-slate-600 mb-4 leading-relaxed">
              Opsional untuk pengguna laptop/desktop yang ingin browser <strong>otomatis membuka halaman GenMonev setiap hari kerja pukul 16:00</strong> sesuai jam lokal perangkat (bisa diubah ke WIB di popup ekstensi).
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-4">
              <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200/70">
                <div className="font-bold text-xs text-emerald-900 flex items-center gap-1.5 mb-0.5">
                  <i className="mdi mdi-clock-check-outline text-emerald-600" />
                  <span>16:00 Weekdays</span>
                </div>
                <p className="text-[11px] text-emerald-800/80 leading-snug">
                  Aktif Senin–Jumat, jam &amp; zona waktu bisa diatur.
                </p>
              </div>

              <div className="p-2.5 rounded-xl bg-blue-50/70 border border-blue-200/70">
                <div className="font-bold text-xs text-blue-900 flex items-center gap-1.5 mb-0.5">
                  <i className="mdi mdi-restore text-blue-600" />
                  <span>Catch-up Harian</span>
                </div>
                <p className="text-[11px] text-blue-800/80 leading-snug">
                  Telat buka browser lewat 16:00 tetap dibuka 1&times;.
                </p>
              </div>

              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="font-bold text-xs text-slate-800 flex items-center gap-1.5 mb-0.5">
                  <i className="mdi mdi-tab-unselected text-slate-600" />
                  <span>Anti-Duplikat</span>
                </div>
                <p className="text-[11px] text-slate-600 leading-snug">
                  Fokus ke tab GenMonev jika sudah terbuka.
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-3.5 sm:p-4 mb-5">
              <div className="text-xs font-bold text-slate-800 mb-2 flex items-center gap-1.5">
                <i className="mdi mdi-google-chrome text-slate-600 text-sm" />
                <span>Cara Pasang (4 Langkah Singkat)</span>
              </div>
              <ol className="text-xs text-slate-600 space-y-1.5 list-decimal list-inside leading-relaxed">
                <li>
                  Klik tombol <strong>Unduh Ekstensi (.zip)</strong> di bawah lalu ekstrak foldernya.
                </li>
                <li>
                  Buka <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-800">chrome://extensions</code> (atau <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-800">edge://extensions</code>).
                </li>
                <li>
                  Aktifkan toggle <strong>Developer mode</strong> di pojok kanan atas.
                </li>
                <li>
                  Klik <strong>Load unpacked</strong> dan pilih folder hasil ekstrak tadi.
                </li>
              </ol>
            </div>

            <div className="flex flex-col-reverse sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => setShowExtensionModal(false)}
                className="sm:w-32 py-2.5 rounded-full bg-slate-100 text-slate-700 text-sm font-semibold hover:bg-slate-200 transition-colors cursor-pointer"
              >
                Tutup
              </button>
              <a
                href="/downloads/genmonev-auto-open.zip"
                download="genmonev-auto-open.zip"
                className="flex-1 py-2.5 px-4 rounded-full bg-gradient-to-br from-[#134f5c] to-[#10b981] text-white text-sm font-bold hover:brightness-105 active:brightness-95 transition-[filter,box-shadow] cursor-pointer flex items-center justify-center gap-2 shadow-[0_4px_14px_rgba(19,79,92,0.25)]"
              >
                <i className="mdi mdi-download text-base" />
                <span>Unduh Ekstensi (.zip)</span>
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
