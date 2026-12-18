import { NextRequest } from "next/server";
import {
  generateWithAI,
  AI_PROVIDERS,
  detectProvider,
  resolveGeminiModels,
} from "@/lib/ai";
import {
  notulenDocumentSchema,
  NOTULEN_GEMINI_RESPONSE_SCHEMA,
  type NotulenDocument,
} from "@/lib/notulen-schema";
import { checkRateLimit } from "@/lib/rate-limit";

export const maxDuration = 120;

class SchemaValidationError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "SchemaValidationError";
    this.status = status;
  }
}

// Build the notulen JSON schema prompt
function buildNotulenPrompt(
  rawNotes: string,
  title: string,
  category: string,
  mediaContext: string
): string {
  return `${mediaContext ? mediaContext + "\n\n" : ""}${
    rawNotes
      ? "TRANSKRIP REKAMAN / CATATAN RAPAT (Gunakan seluruh teks dan fakta berikut secara akurat):\n---\n" + rawNotes + "\n---\n\n"
      : ""
  }Berdasarkan data rapat di atas, susun DOKUMEN NOTULEN RESMI yang merangkum poin-poin yang BENAR-BENAR DIBICARAKAN (jangan mengarang topik, pembicara, nama PIC, atau tanggal deadline yang tidak ada di transkrip) dengan STRUKTUR JSON KETAT SEBAGAI BERIKUT:
{
  "category": "${category || "Umum"}",
  "title": "${title ? title : "Judul meeting profesional berpoin (misal: a. ... \\n b. ...)"}",
  "date": "Hari, Tanggal (misal: Rabu, 21 Oktober 2026)",
  "time": "Jam meeting (misal: 14.00 - Selesai WIB)",
  "location": "Tempat meeting (misal: R. Meeting Utama / Google Meet / Teams)",
  "leader": "Pimpinan meeting",
  "attendees": "Daftar nama atau peran peserta meeting",
  "agendas": ["Daftar agenda 1...", "Daftar agenda 2..."],
  "decisions": [
    {
      "topic": "Topik Keputusan Resmi (misal: Keputusan Teknis Proyek):",
      "bullets": ["Poin keputusan 1 secara rinci...", "Poin keputusan 2..."]
    }
  ],
  "memos": [
    {
      "header": "1. Pembahasan Topik Bahasan Mendalam",
      "speakers": [
        {
          "label": "Tinjauan / Pernyataan (Nama Pembicara):",
          "items": ["Detail poin diskusi teknis 1...", "Detail poin diskusi teknis 2..."]
        }
      ]
    }
  ],
  "summary": ["Ringkasan eksekutif poin 1...", "Ringkasan eksekutif poin 2..."],
  "actionItems": [
    {
      "team": "Tim Pengembang / IT",
      "tasks": [
        { "text": "Deskripsi tugas konkret", "pic": "Nama PIC (opsional, hanya jika ada di transkrip)", "due": "Tanggal deadline atau 'Belum ditentukan'" }
      ]
    }
  ]
}

Catatan penting untuk actionItems:
- Field "pic" bersifat opsional; isi hanya jika penanggung jawabnya benar-benar disebut di transkrip, jika tidak ada cukup kosongkan atau jangan diisi.
- Field "due" boleh dikosongkan atau diisi "Belum ditentukan" jika tidak ada tanggal/tenggat di transkrip. Jangan mengarang tanggal atau nama.`;
}

// Clean markdown code blocks from AI response
function cleanJsonResponse(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.replace(/^```json\s*/, "").replace(/\s*```$/, "");
  } else if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
  }
  return cleaned;
}

function validateNotulenResponse(
  rawText: string
): { ok: true; data: NotulenDocument } | { ok: false; error: string } {
  const cleaned = cleanJsonResponse(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      error: `JSON tidak valid: ${err instanceof Error ? err.message : "SyntaxError"}`,
    };
  }

  const check = notulenDocumentSchema.safeParse(parsed);
  if (!check.success) {
    const details = check.error.issues
      .slice(0, 6)
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    return { ok: false, error: details };
  }

  return { ok: true, data: check.data };
}

// Call Gemini with inline base64 media (files ≤ 20MB)
async function callGeminiWithInlineMedia(
  apiKey: string,
  model: string,
  systemInstruction: string,
  textPrompt: string,
  mediaBase64: string,
  mediaMimeType: string,
  signal?: AbortSignal
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents: [
        {
          parts: [
            { inlineData: { mimeType: mediaMimeType, data: mediaBase64 } },
            { text: textPrompt },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        topP: 0.8,
        maxOutputTokens: 8192,
        responseMimeType: "application/json",
        responseSchema: NOTULEN_GEMINI_RESPONSE_SCHEMA,
      },
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini inline media error [${res.status}]: ${errText}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Respon Gemini kosong untuk media inline.");
  return cleanJsonResponse(text);
}

// Call Gemini with File API URI (files > 20MB, already uploaded)
async function callGeminiWithFileUri(
  apiKey: string,
  model: string,
  systemInstruction: string,
  textPrompt: string,
  fileUri: string,
  mediaMimeType: string,
  signal?: AbortSignal
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstruction }] },
      contents: [
        {
          parts: [
            { fileData: { mimeType: mediaMimeType, fileUri: fileUri } },
            { text: textPrompt },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        topP: 0.8,
        maxOutputTokens: 8192,
        responseMimeType: "application/json",
        responseSchema: NOTULEN_GEMINI_RESPONSE_SCHEMA,
      },
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini File API error [${res.status}]: ${errText}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Respon Gemini kosong untuk file URI.");
  return cleanJsonResponse(text);
}

export async function POST(request: NextRequest) {
  try {
    const rl = checkRateLimit(request, "notulen-generate", 15, 60_000);
    if (!rl.allowed) {
      return Response.json(
        { error: "Terlalu banyak permintaan. Silakan tunggu beberapa detik." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
      );
    }

    const body = await request.json();
    const {
      rawNotes,
      title,
      category,
      apiKey,
      provider,
      // Media options (mutually exclusive):
      mediaBase64, // inline base64 for small files (≤ 20MB)
      mediaMimeType, // required when using mediaBase64 or fileUri
      mediaFileUri, // Gemini File API URI for large files (> 20MB)
      mediaType, // "audio" | "video"
    } = body;

    const key = (apiKey || "").trim();

    if (!key) {
      return Response.json(
        {
          error:
            "API Key belum dikonfigurasi. Masukkan API Key Anda di menu Setelan.",
        },
        { status: 401 }
      );
    }

    const hasMedia = !!(mediaBase64 || mediaFileUri);
    const activeProvider = detectProvider(key, provider);
    const streamRequested = request.headers.get("x-stream-progress") === "1";

    const systemInstruction = `Anda adalah asisten profesional yang ahli dalam menyusun Notulen Meeting resmi untuk segala jenis perusahaan atau industri (korporasi swasta, startup teknologi, agensi kreatif, perbankan, BUMN, hingga instansi publik).
${
  hasMedia
    ? mediaType === "video"
      ? "File rekaman VIDEO online meeting terlampir. Dengarkan dan amati seluruh jalannya rapat secara seksama — transkripsi percakapan, identifikasi peserta, keputusan, dan tindak lanjut yang disebut."
      : "File rekaman AUDIO / voice note rapat terlampir. Dengarkan secara cermat seluruh percakapan — transkripsi, identifikasi pembicara, keputusan, dan action items yang disebutkan."
    : ""
}
Bahasa: Bahasa Indonesia formal korporat yang rapi, objektif, dan presisi.
Keluarkan output HANYA dalam format JSON valid sesuai skema yang diminta, tanpa markdown, tanpa teks pembuka/penutup.`;

    const mediaContext = hasMedia
      ? mediaType === "video"
        ? "INSTRUKSI: Transkripsi dan analisis rekaman video meeting di atas untuk menyusun notulen resmi berikut:"
        : "INSTRUKSI: Transkripsi dan analisis rekaman audio/voice note rapat di atas untuk menyusun notulen resmi berikut:"
      : "";

    const userPrompt = buildNotulenPrompt(
      rawNotes || "",
      title || "",
      category || "Umum",
      mediaContext
    );

    const executeNonStreamingAttempt = async (
      promptText: string
    ): Promise<{ text: string; model: string }> => {
      if (hasMedia && activeProvider === "gemini") {
        const geminiModels = await resolveGeminiModels(key);
        let mediaText: string | null = null;
        let mediaModel: string | null = null;

        for (const model of geminiModels) {
          try {
            if (mediaFileUri) {
              mediaText = await callGeminiWithFileUri(
                key,
                model,
                systemInstruction,
                promptText,
                mediaFileUri,
                mediaMimeType,
                request.signal
              );
            } else {
              mediaText = await callGeminiWithInlineMedia(
                key,
                model,
                systemInstruction,
                promptText,
                mediaBase64,
                mediaMimeType,
                request.signal
              );
            }
            mediaModel = model;
            break;
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`Gemini media [${model}] failed:`, msg);
            if (msg.includes("401") || msg.includes("API key not valid")) {
              throw new Error("API Key Gemini tidak valid. Periksa kembali di menu Setelan.");
            }
            if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
              continue;
            }
          }
        }

        if (!mediaText) {
          throw new Error(
            "Semua model Gemini gagal memproses media. Pastikan format file didukung (MP3, WAV, OGG, MP4, WebM, MOV)."
          );
        }

        return { text: mediaText, model: mediaModel || "Gemini" };
      }

      const aiResponse = await generateWithAI({
        apiKey: key,
        provider,
        systemInstruction,
        userPrompt: promptText,
        timeoutMs: 90000,
        responseSchema: activeProvider === "gemini" ? NOTULEN_GEMINI_RESPONSE_SCHEMA : undefined,
      });

      return {
        text: aiResponse.text,
        model: `${AI_PROVIDERS[aiResponse.provider]?.badge || aiResponse.provider}: ${aiResponse.model}`,
      };
    };

    const validateOrRetryOnce = async (
      initialText: string,
      initialModel: string
    ): Promise<{ data: NotulenDocument; model: string }> => {
      const firstCheck = validateNotulenResponse(initialText);
      if (firstCheck.ok) {
        return { data: firstCheck.data, model: initialModel };
      }

      const retryPrompt = `${userPrompt}\n\nPERINGATAN VALIDASI SKEMA (perbaiki output JSON sebelumnya):\n${firstCheck.error}\nPastikan seluruh field wajib terisi sesuai skema JSON yang diminta.`;
      const retryResult = await executeNonStreamingAttempt(retryPrompt);
      const secondCheck = validateNotulenResponse(retryResult.text);
      if (secondCheck.ok) {
        return { data: secondCheck.data, model: retryResult.model };
      }

      throw new SchemaValidationError(
        `Respons AI tidak memenuhi skema notulen setelah percobaan ulang (${secondCheck.error}).`,
        502
      );
    };

    // --- Streaming SSE path: Gemini text-only without media ---
    if (streamRequested && !hasMedia && activeProvider === "gemini") {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (payload: Record<string, unknown>) => {
            if (request.signal.aborted) return;
            controller.enqueue(encoder.encode(JSON.stringify(payload) + "\n"));
          };

          let upstreamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
          const onAbort = () => {
            upstreamReader?.cancel().catch(() => {});
          };
          request.signal.addEventListener("abort", onAbort, { once: true });

          try {
            send({ type: "progress", status: "Memilih model Gemini..." });
            const geminiModels = await resolveGeminiModels(key);

            let streamRes: Response | null = null;
            let activeModel: string | null = null;
            let lastErr = "";

            for (const model of geminiModels) {
              if (request.signal.aborted) break;

              const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${key}`;
              const candidateRes = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  system_instruction: { parts: [{ text: systemInstruction }] },
                  contents: [{ parts: [{ text: userPrompt }] }],
                  generationConfig: {
                    temperature: 0.2,
                    topP: 0.9,
                    maxOutputTokens: 8192,
                    responseMimeType: "application/json",
                    responseSchema: NOTULEN_GEMINI_RESPONSE_SCHEMA,
                  },
                }),
                signal: request.signal,
              });

              if (candidateRes.ok && candidateRes.body) {
                streamRes = candidateRes;
                activeModel = model;
                break;
              }

              const errBody = await candidateRes.text().catch(() => "");
              lastErr = `[${model}]: ${errBody || `HTTP ${candidateRes.status}`}`;

              if (
                candidateRes.status === 401 ||
                (candidateRes.status === 400 && errBody.toLowerCase().includes("api key not valid"))
              ) {
                throw new Error("API Key Gemini tidak valid. Periksa kembali di menu Setelan.");
              }
            }

            if (request.signal.aborted) {
              return;
            }

            if (!streamRes || !streamRes.body || !activeModel) {
              throw new Error(
                `Gagal streaming dari Gemini (${lastErr || "Semua model sibuk"}).`
              );
            }

            const modelLabel = `Gemini: ${activeModel}`;
            send({ type: "progress", status: `Menyusun notulen dengan ${modelLabel}...`, model: modelLabel });

            upstreamReader = streamRes.body.getReader();
            const decoder = new TextDecoder();
            let sseBuffer = "";
            let fullText = "";

            while (true) {
              if (request.signal.aborted) break;
              const { value, done } = await upstreamReader.read();
              if (done) break;

              sseBuffer += decoder.decode(value, { stream: true });
              const lines = sseBuffer.split(/\r?\n/);
              sseBuffer = lines.pop() ?? "";

              for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line.startsWith("data:")) continue;
                const jsonStr = line.slice(5).trim();
                if (!jsonStr || jsonStr === "[DONE]") continue;

                try {
                  const sseEvent = JSON.parse(jsonStr);
                  const parts: Array<{ text?: string; thought?: boolean }> =
                    sseEvent?.candidates?.[0]?.content?.parts || [];
                  for (const part of parts) {
                    if (typeof part?.text === "string" && !part?.thought) {
                      fullText += part.text;
                      send({ type: "chunk", text: part.text, model: modelLabel });
                    }
                  }
                } catch {
                  // Ignore partial/malformed SSE lines
                }
              }
            }

            if (request.signal.aborted) {
              return;
            }

            const firstCheck = validateNotulenResponse(fullText);
            if (firstCheck.ok) {
              send({
                type: "result",
                success: true,
                data: firstCheck.data,
                model: modelLabel,
              });
              return;
            }

            send({ type: "progress", status: "Memperbaiki format skema notulen..." });
            const validated = await validateOrRetryOnce(fullText, modelLabel);
            send({
              type: "result",
              success: true,
              data: validated.data,
              model: validated.model,
            });
          } catch (err: unknown) {
            if (request.signal.aborted) {
              return;
            }
            const status = err instanceof SchemaValidationError ? err.status : 500;
            send({
              type: "error",
              status,
              error: err instanceof Error ? err.message : "Terjadi kesalahan pada pemrosesan AI.",
            });
          } finally {
            request.signal.removeEventListener("abort", onAbort);
            try {
              controller.close();
            } catch {
              // Controller may already be closed on abort
            }
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // Provider non-Gemini dan jalur media tetap non-streaming karena memakai format SSE berbeda atau upload media tunggal.
    const initial = await executeNonStreamingAttempt(userPrompt);
    const validated = await validateOrRetryOnce(initial.text, initial.model);

    return Response.json({
      success: true,
      data: validated.data,
      model: validated.model || "Gemini",
    });
  } catch (error: unknown) {
    console.error("Notulen AI Generate error:", error);
    const status = error instanceof SchemaValidationError ? error.status : 500;
    const message =
      error instanceof SyntaxError
        ? "Gagal mem-parsing format respons AI. Silakan coba generate ulang."
        : error instanceof Error
        ? error.message
        : "Terjadi kesalahan pada pemrosesan AI.";
    return Response.json({ error: message }, { status });
  }
}
