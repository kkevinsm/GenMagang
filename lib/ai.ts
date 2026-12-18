export type AIProvider = "auto" | "openai" | "anthropic" | "xai" | "gemini";

export interface AIImagePart {
  mimeType: string;
  data: string;
}

export interface AIProviderConfig {
  id: "openai" | "anthropic" | "xai" | "gemini";
  name: string;
  badge: string;
  color: string;
  icon: string;
  keyPrefix: string;
  keyPlaceholder: string;
  keyHelpUrl: string;
  defaultModels: string[];
}

export const AI_PROVIDERS: Record<string, AIProviderConfig> = {
  openai: {
    id: "openai",
    name: "OpenAI ChatGPT",
    badge: "ChatGPT",
    color: "emerald",
    icon: "mdi-robot",
    keyPrefix: "sk-",
    keyPlaceholder: "sk-proj-... atau sk-...",
    keyHelpUrl: "https://platform.openai.com/api-keys",
    defaultModels: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "gpt-3.5-turbo"],
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic Claude",
    badge: "Claude",
    color: "amber",
    icon: "mdi-brain",
    keyPrefix: "sk-ant-",
    keyPlaceholder: "sk-ant-api03-...",
    keyHelpUrl: "https://console.anthropic.com/settings/keys",
    defaultModels: [
      "claude-3-5-sonnet-20241022",
      "claude-3-5-sonnet-latest",
      "claude-3-5-haiku-20241022",
      "claude-3-5-haiku-latest",
      "claude-3-haiku-20240307",
    ],
  },
  xai: {
    id: "xai",
    name: "xAI Grok",
    badge: "Grok",
    color: "purple",
    icon: "mdi-flash",
    keyPrefix: "xai-",
    keyPlaceholder: "xai-...",
    keyHelpUrl: "https://console.x.ai/",
    defaultModels: ["grok-2-latest", "grok-2", "grok-beta"],
  },
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    badge: "Gemini",
    color: "blue",
    icon: "mdi-google",
    keyPrefix: "AIza",
    keyPlaceholder: "AIzaSy...",
    keyHelpUrl: "https://aistudio.google.com/app/apikey",
    defaultModels: ["gemini-flash-latest", "gemini-flash-lite-latest"],
  },
};

interface CachedGeminiModels {
  models: string[];
  expiresAt: number;
}

const geminiModelsCache = new Map<string, CachedGeminiModels>();

/** Cadangan saat daftar model tidak bisa diambil (jaringan/key kosong). Alias *-latest tidak ikut deprecated. */
export const DEFAULT_GEMINI_MODELS: string[] = ["gemini-flash-latest", "gemini-flash-lite-latest"];

/** Urutan model cepat untuk tugas ringkas (GenMonev) tanpa menunggu round-trip list models. */
export const FAST_GEMINI_MODELS: string[] = [
  "gemini-2.5-flash",
  "gemini-flash-latest",
  "gemini-flash-lite-latest",
];

/**
 * Urutan prioritas: khusus keluarga Gemini Flash (flash -> flash-lite), versi tertinggi lebih dulu.
 * Model transcribe (limit 10k TPM) dan pro (limit 0 di Free Tier) dikecualikan agar tidak memicu 429.
 */
function scoreGeminiModel(name: string): number {
  const lower = name.toLowerCase();
  if (!lower.startsWith("gemini")) return 0;
  if (!lower.includes("flash")) return 0;
  if (/embedding|imagen|image|aqa|tts|transcribe|robotics|live|audio/.test(lower)) return 0;

  const family = lower.includes("flash-lite") ? 2000 : 3000;
  const version = parseFloat(lower.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1] ?? "0");
  const penalty = (/preview|exp/.test(lower) ? 5 : 0) + (lower.includes("customtools") ? 5 : 0);

  return family + version * 100 - penalty;
}

/**
 * Mengambil daftar model Gemini yang tersedia secara faktual pada API Key tersebut,
 * diurutkan mulai dari Flash paling latest hingga model fallback lain yang tidak sibuk.
 */
export async function resolveGeminiModels(apiKey: string): Promise<string[]> {
  const cleanKey = (apiKey || "").trim();
  if (!cleanKey) return [...DEFAULT_GEMINI_MODELS];

  const cached = geminiModelsCache.get(cleanKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.models;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${cleanKey}`,
      { signal: controller.signal }
    );
    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      const rawList = Array.isArray(data?.models) ? data.models : [];
      const validModels: { name: string; score: number }[] = [];

      for (const item of rawList) {
        const methods: string[] = item?.supportedGenerationMethods || [];
        if (!methods.includes("generateContent")) continue;

        const rawName: string = item?.name || "";
        const cleanName = rawName.replace(/^models\//, "");
        const score = scoreGeminiModel(cleanName);
        if (score > 0) {
          validModels.push({ name: cleanName, score });
        }
      }

      if (validModels.length > 0) {
        validModels.sort((a, b) => b.score - a.score);
        const resolved = validModels.map((m) => m.name);
        geminiModelsCache.set(cleanKey, {
          models: resolved,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return resolved;
      }
    }
  } catch (err: unknown) {
    console.warn("Gagal auto-discover model Gemini via API, menggunakan urutan default:", err);
  }

  return [...DEFAULT_GEMINI_MODELS];
}

export function detectProvider(apiKey: string, explicitProvider?: string): "openai" | "anthropic" | "xai" | "gemini" {
  if (explicitProvider && explicitProvider !== "auto" && AI_PROVIDERS[explicitProvider]) {
    return explicitProvider as "openai" | "anthropic" | "xai" | "gemini";
  }

  const cleanKey = (apiKey || "").trim();
  if (cleanKey.startsWith("sk-ant-")) return "anthropic";
  if (cleanKey.startsWith("xai-")) return "xai";
  if (cleanKey.startsWith("sk-")) return "openai";
  return "gemini";
}

async function callOpenAICompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  timeoutMs = 18000,
  useJsonFormat = true,
  images?: AIImagePart[]
): Promise<{ text?: string; error?: string; status?: number }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const userContent: any =
      images && images.length > 0
        ? [
            { type: "text", text: userPrompt },
            ...images.map((img) => ({
              type: "image_url",
              image_url: { url: `data:${img.mimeType};base64,${img.data}` },
            })),
          ]
        : userPrompt;

    const bodyPayload: any = {
      model,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: userContent },
      ],
      temperature: 0.3,
    };

    if (useJsonFormat) {
      bodyPayload.response_format = { type: "json_object" };
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const data = await res.json().catch(() => null);

    if (res.ok && data) {
      const text = data?.choices?.[0]?.message?.content;
      if (text) return { text };
    }

    const errMsg = data?.error?.message || `HTTP ${res.status}`;
    return { error: errMsg, status: res.status };
  } catch (err: any) {
    clearTimeout(timeoutId);
    return { error: err?.message || "Timeout", status: 500 };
  }
}

async function callAnthropic(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  timeoutMs = 18000,
  images?: AIImagePart[]
): Promise<{ text?: string; error?: string; status?: number }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const userContent: any =
      images && images.length > 0
        ? [
            ...images.map((img) => ({
              type: "image",
              source: {
                type: "base64",
                media_type: img.mimeType,
                data: img.data,
              },
            })),
            { type: "text", text: userPrompt },
          ]
        : userPrompt;

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        system: systemInstruction,
        messages: [{ role: "user", content: userContent }],
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const data = await res.json().catch(() => null);

    if (res.ok && data) {
      const text = data?.content?.[0]?.text;
      if (text) return { text };
    }

    const errMsg = data?.error?.message || `HTTP ${res.status}`;
    return { error: errMsg, status: res.status };
  } catch (err: any) {
    clearTimeout(timeoutId);
    return { error: err?.message || "Timeout", status: 500 };
  }
}

async function callGemini(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  timeoutMs = 45000,
  images?: AIImagePart[],
  options?: {
    maxOutputTokens?: number;
    disableThinking?: boolean;
    responseSchema?: Record<string, unknown>;
  }
): Promise<{ text?: string; error?: string; status?: number }> {
  const sendRequest = async (includeThinkingConfig: boolean) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const parts: any[] = [{ text: userPrompt }];
      if (images && images.length > 0) {
        for (const img of images) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.data,
            },
          });
        }
      }

      const generationConfig: Record<string, unknown> = {
        temperature: 0.2,
        topP: 0.9,
        maxOutputTokens: options?.maxOutputTokens ?? 8192,
        responseMimeType: "application/json",
      };

      if (options?.responseSchema) {
        generationConfig.responseSchema = options.responseSchema;
      }

      if (includeThinkingConfig) {
        const lowerModel = model.toLowerCase();
        if (lowerModel.includes("gemini-3")) {
          generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
        } else if (lowerModel.includes("2.5") || lowerModel.includes("flash-latest")) {
          generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: systemInstruction }],
          },
          contents: [
            {
              parts,
            },
          ],
          generationConfig,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const data = await res.json().catch(() => null);

      if (res.ok && data) {
        const candidateParts: any[] = data?.candidates?.[0]?.content?.parts || [];
        const text =
          candidateParts.find((p) => typeof p?.text === "string" && !p?.thought)?.text ||
          candidateParts[0]?.text;
        if (text) return { text };
      }

      const errMsg = data?.error?.message || `HTTP ${res.status}`;
      return { error: errMsg, status: res.status };
    } catch (err: any) {
      clearTimeout(timeoutId);
      return { error: err?.message || "Timeout", status: 500 };
    }
  };

  const firstAttempt = await sendRequest(Boolean(options?.disableThinking));
  if (
    options?.disableThinking &&
    firstAttempt.status === 400 &&
    firstAttempt.error?.toLowerCase().includes("thinking")
  ) {
    return sendRequest(false);
  }
  return firstAttempt;
}

export async function generateWithAI({
  apiKey,
  provider,
  systemInstruction,
  userPrompt,
  preferredModel,
  timeoutMs = 60000,
  images,
  fastMode = false,
  maxOutputTokens,
  responseSchema,
}: {
  apiKey: string;
  provider?: string;
  systemInstruction: string;
  userPrompt: string;
  preferredModel?: string;
  timeoutMs?: number;
  images?: AIImagePart[];
  fastMode?: boolean;
  maxOutputTokens?: number;
  responseSchema?: Record<string, unknown>;
}): Promise<{
  text: string;
  model: string;
  provider: "openai" | "anthropic" | "xai" | "gemini";
}> {
  const activeProvider = detectProvider(apiKey, provider);
  const providerMeta = AI_PROVIDERS[activeProvider];

  const baseModels =
    activeProvider === "gemini"
      ? fastMode
        ? FAST_GEMINI_MODELS
        : await resolveGeminiModels(apiKey)
      : providerMeta.defaultModels;

  const candidateModels = preferredModel
    ? [preferredModel, ...baseModels.filter((m) => m !== preferredModel)]
    : [...baseModels];

  let lastError = "";
  const attempted = new Set<string>();

  const runModelLoop = async (
    models: string[]
  ): Promise<{ text: string; model: string } | null> => {
    for (const model of models) {
      if (attempted.has(model)) continue;
      attempted.add(model);

      let result: { text?: string; error?: string; status?: number };

      if (activeProvider === "openai") {
        result = await callOpenAICompatible(
          "https://api.openai.com/v1/chat/completions",
          apiKey,
          model,
          systemInstruction,
          userPrompt,
          timeoutMs,
          true,
          images
        );
      } else if (activeProvider === "xai") {
        result = await callOpenAICompatible(
          "https://api.x.ai/v1/chat/completions",
          apiKey,
          model,
          systemInstruction,
          userPrompt,
          timeoutMs,
          false,
          images
        );
      } else if (activeProvider === "anthropic") {
        result = await callAnthropic(apiKey, model, systemInstruction, userPrompt, timeoutMs, images);
      } else {
        result = await callGemini(apiKey, model, systemInstruction, userPrompt, timeoutMs, images, {
          maxOutputTokens,
          disableThinking: fastMode,
          responseSchema,
        });
      }

      if (result.text) {
        return { text: result.text, model };
      }

      if (result.error) {
        lastError = `[${model}]: ${result.error}`;
        if (
          result.status === 401 ||
          (result.status === 400 && result.error.toLowerCase().includes("api key not valid"))
        ) {
          throw new Error(`API Key untuk ${providerMeta.name} tidak valid. Periksa kembali API Key Anda.`);
        }
      }
    }
    return null;
  };

  let chosen = await runModelLoop(candidateModels);

  if (!chosen && fastMode && activeProvider === "gemini") {
    const discovered = await resolveGeminiModels(apiKey);
    chosen = await runModelLoop(discovered);
  }

  if (!chosen) {
    const isQuotaError =
      lastError.includes("Quota") ||
      lastError.includes("RESOURCE_EXHAUSTED") ||
      lastError.includes("429");

    if (isQuotaError) {
      throw new Error(
        `Limit (kuota harian) pada API Key ${providerMeta.name} Anda telah habis (Rate Limit Exceeded). Buat API Key baru di ${providerMeta.keyHelpUrl}`
      );
    }

    throw new Error(
      `Gagal menghasilkan laporan AI (${lastError || "Semua model sibuk"}). Coba lagi beberapa saat lagi.`
    );
  }

  // Clean markdown json if wrapped
  let cleaned = chosen.text.trim();
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.replace(/^```json\s*/, "").replace(/\s*```$/, "");
  } else if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
  }

  return {
    text: cleaned,
    model: chosen.model,
    provider: activeProvider,
  };
}
