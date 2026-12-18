import { describe, expect, it } from "vitest";
import { notulenDocumentSchema } from "../notulen-schema";

describe("notulenDocumentSchema", () => {
  it("accepts a valid complete notulen document with pic and due", () => {
    const validDoc = {
      category: "Core",
      title: "Sinkronisasi Sprint Mingguan",
      date: "Kamis, 18 Desember 2026",
      time: "14.00 - 15.00 WIB",
      location: "Google Meet",
      leader: "Budi Santoso",
      attendees: "Budi, Sari, Andi",
      agendas: ["Review progres API", "Penjadwalan rilis"],
      decisions: [
        {
          topic: "Jadwal Rilis",
          bullets: ["Rilis staging dilakukan Jumat pagi."],
        },
      ],
      memos: [
        {
          header: "1. Progres Teknis",
          speakers: [
            {
              label: "Sari (Backend):",
              items: ["Endpoint notulen sudah siap diuji."],
            },
          ],
        },
      ],
      summary: ["Tim sepakat lanjut ke tahap QA staging."],
      actionItems: [
        {
          team: "Tim Pengembang",
          tasks: [
            {
              text: "Deploy build staging",
              pic: "Sari",
              due: "19 Desember 2026",
            },
          ],
        },
      ],
    };

    const result = notulenDocumentSchema.safeParse(validDoc);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.actionItems[0].tasks[0].pic).toBe("Sari");
    }
  });

  it("rejects a document missing required fields", () => {
    const invalidDoc = {
      category: "Umum",
      // title and date missing
      agendas: ["Agenda 1"],
      decisions: [],
      memos: [],
      summary: ["Ringkasan"],
      actionItems: [],
    };

    const result = notulenDocumentSchema.safeParse(invalidDoc);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path.join("."));
      expect(paths).toContain("title");
      expect(paths).toContain("date");
    }
  });

  it("accepts legacy saved notulen data without pic field", () => {
    const legacyDoc = {
      category: "Migrasi",
      title: "Rapat Arsip Lama",
      date: "Rabu, 21 Oktober 2026",
      time: "10.00 WIB",
      location: "Ruang Rapat",
      leader: "Coordinator",
      attendees: "Tim IT",
      agendas: ["Evaluasi migrasi"],
      decisions: [{ topic: "Migrasi", bullets: ["Lanjut fase 2."] }],
      memos: [],
      summary: ["Migrasi fase 1 selesai."],
      actionItems: [
        {
          team: "Tim QA",
          tasks: [
            {
              text: "Uji regresi modul lama",
              due: "Belum ditentukan",
            },
          ],
        },
      ],
    };

    const result = notulenDocumentSchema.safeParse(legacyDoc);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.actionItems[0].tasks[0].pic).toBeUndefined();
      expect(result.data.actionItems[0].tasks[0].due).toBe("Belum ditentukan");
    }
  });
});
