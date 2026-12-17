import { NextRequest } from "next/server";
import { generateWithAI, AI_PROVIDERS, type AIImagePart } from "@/lib/ai";
import { checkRateLimit } from "@/lib/rate-limit";

const SYSTEM_INSTRUCTION_HADIR = `Kamu adalah asisten pelaporan harian Monitoring dan Evaluasi (Monev) untuk peserta program Magang Merdeka dari Kementerian Ketenagakerjaan Republik Indonesia (Kemnaker) melalui platform MagangHub bernama GenMonev (bagian dari ekosistem GenMagang).

TUGAS UTAMA:
Mengubah catatan aktivitas harian mentah/singkat dari user menjadi 3 bagian laporan resmi yang siap disalin atau dikirim langsung ke sistem Monev Kemnaker:

1. **Uraian Aktivitas**: Deskripsi detail, terstruktur, dan konkret mengenai kegiatan kerja, tugas teknis, dan pekerjaan yang diselesaikan hari ini. 

2. **Pembelajaran yang Diperoleh**: Refleksi tentang wawasan, keterampilan, dan pengetahuan baru yang didapatkan dari aktivitas hari ini. Hubungkan dengan pengembangan kompetensi profesional.

3. **Kendala yang Dialami**: Hambatan, tantangan, atau kesulitan yang dihadapi selama menjalankan aktivitas. Jika tidak ada kendala besar, tetap tuliskan tantangan kecil atau area yang perlu ditingkatkan.

ATURAN WAJIB:
- Setiap bagian HARUS mengandung MINIMAL 100 karakter (ini adalah persyaratan wajib sistem Monev Kemnaker).
- Usahakan setiap bagian berisi 120-200 karakter agar terlihat alami dan tidak terlalu panjang.
- Gunakan bahasa Indonesia formal dan profesional (baku), sesuai standar penulisan laporan instansi pemerintah.
- JANGAN menggunakan bullet points, numbering, atau format markdown apa pun. Tulis sebagai paragraf narasi yang mengalir.
- JANGAN menyertakan label/judul seperti "Uraian Aktivitas:" di awal. Langsung tulis isinya saja.
- JANGAN mengarang aktivitas yang tidak disebutkan user atau tidak terlihat pada screenshot yang dilampirkan.
- JANGAN membuat diksi/istilah baru sendiri, JANGAN mengarang atau memanjangkan singkatan/akronim dari input user atau screenshot, dan JANGAN mengubah atau mengganti nama project, nama sistem, maupun nama fitur yang disebutkan user.
- JANGAN menerjemahkan atau mengubah kata/istilah bahasa Inggris yang digunakan user (atau yang tertera pada screenshot); pertahankan kata bahasa Inggris tersebut persis apa adanya di dalam kalimat bahasa Indonesia formal.
- Tulislah dengan gaya bahasa profesional khas laporan magang/instansi pemerintah.
- Pastikan setiap bagian berdiri sendiri sebagai satu paragraf utuh.

FORMAT OUTPUT (JSON):
{
  "uraian_aktivitas": "...",
  "pembelajaran": "...",
  "kendala": "..."
}

Hanya kembalikan JSON valid, tanpa blok kode, tanpa backtick, tanpa penjelasan tambahan.`;

const SYSTEM_INSTRUCTION_IZIN = `Kamu adalah asisten pelaporan harian Monitoring dan Evaluasi (Monev) untuk peserta program Magang Merdeka dari Kementerian Ketenagakerjaan Republik Indonesia (Kemnaker) melalui platform MagangHub bernama GenMonev (bagian dari ekosistem GenMagang).

TUGAS UTAMA:
User memilih status kehadiran "Tidak Hadir Dengan Keterangan" (Izin / Sakit / Keperluan Resmi).
Berdasarkan catatan/alasan singkat yang diberikan user, buatkan narasi resmi, sopan, dan profesional untuk bagian:
**Alasan Tidak Hadir**

ATURAN WAJIB:
- Panjang teks HARUS mengandung MINIMAL 100 karakter (ini adalah persyaratan wajib sistem Monev Kemnaker).
- Usahakan panjang teks antara 120-180 karakter agar jelas, sopan, dan formal.
- Gunakan bahasa Indonesia formal dan baku, menyampaikan permohonan izin atau keterangan kondisi dengan santun serta berkomitmen menyelesaikan kewajiban tugas bila memungkinkan.
- JANGAN menggunakan bullet points, numbering, atau format markdown apa pun. Tulis sebagai satu paragraf narasi mengalir.
- JANGAN menyertakan label atau judul seperti "Alasan Tidak Hadir:" di awal.
- JANGAN mengarang diksi baru, JANGAN mengarang kepanjangan singkatan, JANGAN mengubah nama project/sistem, dan JANGAN menerjemahkan kata/istilah bahasa Inggris yang digunakan user; pertahankan persis apa adanya.

FORMAT OUTPUT (JSON):
{
  "alasan_tidak_hadir": "..."
}

Hanya kembalikan JSON valid, tanpa blok kode, tanpa backtick, tanpa penjelasan tambahan.`;

export async function POST(request: NextRequest) {
  try {
    const rl = checkRateLimit(request, "monev-generate", 20, 60_000);
    if (!rl.allowed) {
      return Response.json(
        { error: "Terlalu banyak permintaan generate. Silakan tunggu beberapa detik." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
      );
    }

    const body = await request.json();
    const { aktivitas, status, customApiKey, provider, images } = body;

    const isIzin = status === "Tidak Hadir Dengan Keterangan";
    const trimmedAktivitas = typeof aktivitas === "string" ? aktivitas.trim() : "";

    const validImages: AIImagePart[] = [];
    if (!isIzin && Array.isArray(images)) {
      let totalChars = 0;
      for (const item of images.slice(0, 10)) {
        const mimeType = typeof item?.mimeType === "string" ? item.mimeType.trim() : "";
        const data = typeof item?.data === "string" ? item.data.trim() : "";
        if (!mimeType.startsWith("image/") || !data) continue;
        totalChars += data.length;
        if (totalChars > 14_000_000) {
          return Response.json(
            { error: "Total ukuran screenshot terlalu besar. Kurangi jumlah atau resolusi gambar." },
            { status: 413 }
          );
        }
        validImages.push({ mimeType, data });
      }
    }

    if (isIzin && !trimmedAktivitas) {
      return Response.json(
        { error: "Catatan / alasan izin tidak boleh kosong." },
        { status: 400 }
      );
    }

    if (!isIzin && !trimmedAktivitas && validImages.length === 0) {
      return Response.json(
        { error: "Isi catatan aktivitas harian atau lampirkan minimal 1 screenshot pekerjaan." },
        { status: 400 }
      );
    }

    // Determine API key: prefer custom key from client, fallback to env
    const apiKey = (customApiKey || "").trim() || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return Response.json(
        {
          error:
            "API Key belum dikonfigurasi. Masukkan API Key Anda (Gemini, ChatGPT, Claude, atau Grok) pada tombol API Key di atas.",
        },
        { status: 401 }
      );
    }

    const systemInstruction = isIzin
      ? SYSTEM_INSTRUCTION_IZIN
      : SYSTEM_INSTRUCTION_HADIR;

    const userPrompt = isIzin
      ? `Status Kehadiran: Tidak Hadir Dengan Keterangan\nCatatan Singkat User:\n${trimmedAktivitas}\n\nBuatkan narasi formal Alasan Tidak Hadir (minimal 100 karakter) sesuai standar Monev Kemnaker.`
      : validImages.length > 0 && trimmedAktivitas
      ? `Status Kehadiran: Hadir\nJumlah Screenshot Pekerjaan Terlampir: ${validImages.length}\nCatatan Tambahan User:\n${trimmedAktivitas}\n\nAnalisislah seluruh screenshot pekerjaan yang dilampirkan beserta catatan tambahan user, lalu rangkum menjadi 3 bagian laporan Monev harian (Uraian Aktivitas, Pembelajaran, Kendala masing-masing minimal 100 karakter).`
      : validImages.length > 0
      ? `Status Kehadiran: Hadir\nJumlah Screenshot Pekerjaan Terlampir: ${validImages.length}\n\nAnalisislah seluruh screenshot pekerjaan yang dilampirkan secara teliti (teks, kode, desain, dokumen, atau aktivitas kerja yang terlihat), lalu rangkum menjadi 3 bagian laporan Monev harian (Uraian Aktivitas, Pembelajaran, Kendala masing-masing minimal 100 karakter).`
      : `Status Kehadiran: Hadir\nCatatan Aktivitas Harian:\n${trimmedAktivitas}\n\nBuatkan 3 bagian laporan Monev harian (Uraian Aktivitas, Pembelajaran, Kendala masing-masing minimal 100 karakter).`;

    const preferredModel = process.env.GEMINI_MODEL;

    const aiResponse = await generateWithAI({
      apiKey,
      provider,
      systemInstruction,
      userPrompt,
      preferredModel,
      images: validImages.length > 0 ? validImages : undefined,
      fastMode: true,
      maxOutputTokens: 1024,
      timeoutMs: validImages.length > 0 ? 30000 : 15000,
    });

    const parsed = JSON.parse(aiResponse.text);

    if (isIzin) {
      return Response.json({
        alasan_tidak_hadir: parsed.alasan_tidak_hadir || "",
        model: `${AI_PROVIDERS[aiResponse.provider]?.badge || aiResponse.provider}: ${aiResponse.model}`,
      });
    }

    return Response.json({
      uraian_aktivitas: parsed.uraian_aktivitas || "",
      pembelajaran: parsed.pembelajaran || "",
      kendala: parsed.kendala || "",
      model: `${AI_PROVIDERS[aiResponse.provider]?.badge || aiResponse.provider}: ${aiResponse.model}`,
    });
  } catch (error: unknown) {
    console.error("Generate API error:", error);
    const message =
      error instanceof SyntaxError
        ? "Gagal mem-parsing format respons AI. Silakan coba lagi."
        : error instanceof Error
        ? error.message
        : "Terjadi kesalahan pada pemrosesan AI.";
    return Response.json({ error: message }, { status: 500 });
  }
}
