import { z } from "zod";

export const notulenDecisionSchema = z.object({
  topic: z.string().min(1),
  bullets: z.array(z.string()),
});

export const notulenSpeakerMemoSchema = z.object({
  label: z.string().min(1),
  items: z.array(z.string()),
});

export const notulenMemoBlockSchema = z.object({
  header: z.string().min(1),
  speakers: z.array(notulenSpeakerMemoSchema),
});

export const notulenTaskSchema = z.object({
  text: z.string().min(1),
  pic: z.string().optional(),
  due: z.string().optional().default("Belum ditentukan"),
});

export const notulenActionItemGroupSchema = z.object({
  team: z.string().min(1),
  tasks: z.array(notulenTaskSchema),
});

export const notulenDocumentSchema = z.object({
  category: z.string().optional().default("Umum"),
  title: z.string().min(1),
  date: z.string().min(1),
  time: z.string().optional().default(""),
  location: z.string().optional().default(""),
  leader: z.string().optional().default(""),
  attendees: z.string().optional().default(""),
  agendas: z.array(z.string()),
  decisions: z.array(notulenDecisionSchema),
  memos: z.array(notulenMemoBlockSchema),
  summary: z.array(z.string()),
  actionItems: z.array(notulenActionItemGroupSchema),
});

export type NotulenDocument = z.infer<typeof notulenDocumentSchema>;

/**
 * Native Gemini `generationConfig.responseSchema` (OpenAPI 3.0 subset).
 * Field names match `notulenDocumentSchema` and existing UI expectations.
 */
export const NOTULEN_GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    category: { type: "STRING" },
    title: { type: "STRING" },
    date: { type: "STRING" },
    time: { type: "STRING" },
    location: { type: "STRING" },
    leader: { type: "STRING" },
    attendees: { type: "STRING" },
    agendas: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    decisions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          topic: { type: "STRING" },
          bullets: {
            type: "ARRAY",
            items: { type: "STRING" },
          },
        },
        required: ["topic", "bullets"],
      },
    },
    memos: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          header: { type: "STRING" },
          speakers: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                label: { type: "STRING" },
                items: {
                  type: "ARRAY",
                  items: { type: "STRING" },
                },
              },
              required: ["label", "items"],
            },
          },
        },
        required: ["header", "speakers"],
      },
    },
    summary: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    actionItems: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          team: { type: "STRING" },
          tasks: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                text: { type: "STRING" },
                pic: { type: "STRING" },
                due: { type: "STRING" },
              },
              required: ["text"],
            },
          },
        },
        required: ["team", "tasks"],
      },
    },
  },
  required: [
    "category",
    "title",
    "date",
    "time",
    "location",
    "leader",
    "attendees",
    "agendas",
    "decisions",
    "memos",
    "summary",
    "actionItems",
  ],
} as const;
