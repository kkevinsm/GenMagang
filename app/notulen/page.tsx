"use client";

import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import Link from "next/link";
import "../notulen.css";
import { extractAudioChunksInBrowser, type ClientAudioChunk } from "@/lib/client-audio";

// --- Types & Interfaces ---
export interface Task {
  id: string;
  text: string;
  pic?: string;
  due?: string;
  done: boolean;
}

export interface ActionItemGroup {
  team: string;
  tasks: Task[];
}

export interface DecisionItem {
  topic: string;
  bullets: string[];
}

export interface SpeakerMemo {
  label: string;
  items: string[];
}

export interface MemoBlock {
  header: string;
  speakers: SpeakerMemo[];
}

export interface Meeting {
  id: string;
  category: string;
  title: string;
  date: string;
  time: string;
  location: string;
  leader: string;
  attendees: string;
  agendas: string[];
  decisions: DecisionItem[];
  memos: MemoBlock[];
  summary: string[];
  actionItems: ActionItemGroup[];
}

export interface Folder {
  id: string;
  name: string;
  gradient: string;
}

interface MediaAttachment {
  type: "audio" | "video";
  mimeType: string;
  base64: string;
  fileName: string;
  fileSize: number;
}

// Threshold: files <= 20MB use inline base64; larger files use Gemini File API
const INLINE_MEDIA_LIMIT = 20 * 1024 * 1024;

// LocalStorage Keys (with backward compatibility)
const STORAGE_KEY_MEETINGS = "gennotulis_meetings_data";
const LEGACY_STORAGE_KEY_MEETINGS = "notugen_meetings_data";
const STORAGE_KEY_FOLDERS = "gennotulis_folders_data";
const LEGACY_STORAGE_KEY_FOLDERS = "notugen_folders_data";
const STORAGE_KEY_API_KEY = "gennotulis_gemini_api_key";
const LEGACY_STORAGE_KEY_API_KEY = "notugen_gemini_api_key";
const STORAGE_KEY_MODEL = "gennotulis_gemini_model";
const LEGACY_STORAGE_KEY_MODEL = "notugen_gemini_model";
const STORAGE_KEY_GENERATOR_DRAFT = "gennotulis_generator_draft";
const STORAGE_KEY_NEEDS_BACKUP = "gennotulis_needs_backup";
const STORAGE_KEY_LAST_BACKUP_AT = "gennotulis_last_backup_at";

function ModalDialog({
  open,
  onClose,
  labelledBy,
  ariaLabel,
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !dialog.isConnected) return;

    try {
      if (open) {
        if (!dialog.open) {
          dialog.showModal();
          const target = dialog.querySelector<HTMLElement>("[data-autofocus], [autofocus]");
          if (target) target.focus();
        }
      } else if (dialog.open) {
        dialog.close();
      }
    } catch {
      // Ignore InvalidStateError if dialog state changes during unmount
    }
  }, [open]);

  const isOutsideDialog = (e: React.PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      aria-labelledby={labelledBy}
      aria-label={ariaLabel}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={onClose}
      onPointerDown={(e) => {
        if ("closedBy" in HTMLDialogElement.prototype) return;
        const dialog = dialogRef.current;
        if (!dialog) return;
        pressedOutsideRef.current = isOutsideDialog(e, dialog);
      }}
      onPointerUp={(e) => {
        if ("closedBy" in HTMLDialogElement.prototype) return;
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (pressedOutsideRef.current && isOutsideDialog(e, dialog)) {
          dialog.close();
        }
        pressedOutsideRef.current = false;
      }}
    >
      {open ? children : null}
    </dialog>
  );
}

export default function NotulenPage() {
  // Navigation / Tabs
  const [activeTab, setActiveTab] = useState<"archive" | "actions" | "generator" | "settings" | "detail">("archive");
  
  // Data State (empty by default as requested)
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [currentMeetingId, setCurrentMeetingId] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState<string>("");
  const [selectedModel, setSelectedModel] = useState<string>("gemini-2.5-flash");
  
  // UI Filters
  const [activeFolderFilter, setActiveFolderFilter] = useState<string>("all");
  const [filterKeyword, setFilterKeyword] = useState<string>("");
  const [projectSelect, setProjectSelect] = useState<string>("all");
  
  // Action Items Tab Filters
  const [actionStatusFilter, setActionStatusFilter] = useState<"all" | "pending" | "done">("all");
  const [actionTeamFilter, setActionTeamFilter] = useState<string>("all");

  // ─── Corporate Identity & Logo State ───
  const STORAGE_KEY_CORP_LOGO = "gennotulis_corp_logo";
  const STORAGE_KEY_SHOW_CORP_LOGO = "gennotulis_show_corp_logo";
  const STORAGE_KEY_CORP_NAME = "gennotulis_corp_name";
  const STORAGE_KEY_CORP_TAGLINE = "gennotulis_corp_tagline";

  const [corpLogo, setCorpLogo] = useState<string | null>(null);
  const [showCorpLogo, setShowCorpLogo] = useState<boolean>(true);
  const [corpName, setCorpName] = useState<string>("");
  const [corpTagline, setCorpTagline] = useState<string>("Corporate Meeting Minutes");
  const [isLogoModalOpen, setIsLogoModalOpen] = useState(false);

  // Modals & Dialogs
  const [isFolderModalOpen, setIsFolderModalOpen] = useState(false);
  const [folderModalMode, setFolderModalMode] = useState<"add" | "edit">("add");
  const [folderEditId, setFolderEditId] = useState<string>("");
  const [folderNameInput, setFolderNameInput] = useState<string>("");
  const [folderGradientInput, setFolderGradientInput] = useState<string>("grad-sage");

  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    open: false,
    title: "",
    message: "",
    onConfirm: () => {}
  });

  const [isQuickSearchOpen, setIsQuickSearchOpen] = useState(false);
  const [quickSearchQuery, setQuickSearchQuery] = useState("");

  // Toast Notification
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const importJsonInputRef = useRef<HTMLInputElement>(null);
  const navLinksRef = useRef<HTMLDivElement>(null);
  const navItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [navPillStyle, setNavPillStyle] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });
  const modeTabsRef = useRef<HTMLDivElement>(null);
  const modeTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [modePillStyle, setModePillStyle] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    ready: boolean;
  }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    ready: false,
  });

  const showToast = useCallback((msg: string) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToastMessage(msg);
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 3200);
  }, []);

  // AI Generator Tab State
  const [generatorMode, setGeneratorMode] = useState<"transcript" | "voice" | "video">("transcript");
  const [rawNotesInput, setRawNotesInput] = useState("");
  const [genCustomTitle, setGenCustomTitle] = useState("");
  const [genCategory, setGenCategory] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationProgress, setGenerationProgress] = useState<string>("");
  const [streamingRawText, setStreamingRawText] = useState<string>("");
  const [streamingSectionLabel, setStreamingSectionLabel] = useState<string>("");
  const generateAbortControllerRef = useRef<AbortController | null>(null);
  const generatorDraftRestoredRef = useRef(false);
  const [needsBackup, setNeedsBackup] = useState(false);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  
  // Audio/Voice recording
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordIntervalRef = useRef<NodeJS.Timeout | null>(null);
  
  // Media attachments (Audio / Video)
  const [mediaAttachment, setMediaAttachment] = useState<MediaAttachment | null>(null);
  // Store raw File object for large-file upload to Gemini File API
  const mediaFileRef = useRef<File | null>(null);
  // Cached Gemini File URI to prevent duplicate uploads
  const uploadedFileUriRef = useRef<string | null>(null);

  // Transcription & Upload Progress State
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcriptionProgress, setTranscriptionProgress] = useState<string>("");
  const [uploadProgress, setUploadProgress] = useState<{
    percent: number;
    loadedMb: number;
    totalMb: number;
    phase?: "extracting" | "uploading" | "transcribing";
  } | null>(null);
  const [transcriptionResult, setTranscriptionResult] = useState<string>("");
  const [transcriptionModel, setTranscriptionModel] = useState<string>("");
  const [enhanceAudio, setEnhanceAudio] = useState<boolean>(true);

  const handleToggleEnhanceAudio = () => {
    setEnhanceAudio((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("notugen_enhance_audio", next ? "1" : "0");
      } catch {}
      return next;
    });
  };

  // Settings
  const [showApiKey, setShowApiKey] = useState(false);
  const [tempApiKey, setTempApiKey] = useState("");

  // --- INITIAL DATA LOADING ---
  useEffect(() => {
    try {
      const storedEnhance = localStorage.getItem("notugen_enhance_audio");
      if (storedEnhance === "0") {
        setEnhanceAudio(false);
      } else if (storedEnhance === "1") {
        setEnhanceAudio(true);
      }
    } catch {}

    // 1. Folders
    try {
      const storedFolders = localStorage.getItem(STORAGE_KEY_FOLDERS) || localStorage.getItem(LEGACY_STORAGE_KEY_FOLDERS);
      if (storedFolders) {
        const parsed = JSON.parse(storedFolders);
        if (Array.isArray(parsed)) {
          setFolders(parsed);
        }
      } else {
        setFolders([]);
      }
    } catch {
      setFolders([]);
    }

    // 2. Meetings
    try {
      const storedMeetings = localStorage.getItem(STORAGE_KEY_MEETINGS) || localStorage.getItem(LEGACY_STORAGE_KEY_MEETINGS);
      if (storedMeetings) {
        const parsed = JSON.parse(storedMeetings);
        if (Array.isArray(parsed)) {
          setMeetings(parsed);
        }
      } else {
        setMeetings([]);
      }
    } catch {
      setMeetings([]);
    }

    // 2b. Backup reminder status
    try {
      const savedLastBackup = localStorage.getItem(STORAGE_KEY_LAST_BACKUP_AT);
      if (savedLastBackup) setLastBackupAt(savedLastBackup);
      const needsFlag = localStorage.getItem(STORAGE_KEY_NEEDS_BACKUP);
      if (needsFlag === "1") {
        setNeedsBackup(true);
      } else if (needsFlag === null) {
        const hasAnyMeetings = Boolean(
          localStorage.getItem(STORAGE_KEY_MEETINGS) &&
            localStorage.getItem(STORAGE_KEY_MEETINGS) !== "[]"
        );
        if (hasAnyMeetings && !savedLastBackup) {
          setNeedsBackup(true);
        }
      }
    } catch {
      // ignore storage errors
    }

    // 3. API Key & Model
    const storedKey = localStorage.getItem(STORAGE_KEY_API_KEY) || localStorage.getItem("monev_api_key") || localStorage.getItem(LEGACY_STORAGE_KEY_API_KEY) || "";
    setApiKey(storedKey);
    setTempApiKey(storedKey);

    // 3b. Auto-saved AI Generator Draft
    try {
      const savedGenDraft = localStorage.getItem(STORAGE_KEY_GENERATOR_DRAFT);
      if (savedGenDraft) {
        const parsed = JSON.parse(savedGenDraft) as {
          rawNotesInput?: string;
          genCustomTitle?: string;
          genCategory?: string;
        };
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.rawNotesInput === "string" && parsed.rawNotesInput.trim()) {
            setRawNotesInput(parsed.rawNotesInput);
          }
          if (typeof parsed.genCustomTitle === "string" && parsed.genCustomTitle.trim()) {
            setGenCustomTitle(parsed.genCustomTitle);
          }
          if (typeof parsed.genCategory === "string" && parsed.genCategory.trim()) {
            setGenCategory(parsed.genCategory);
          }
        }
      }
    } catch {
      // ignore invalid draft JSON
    } finally {
      generatorDraftRestoredRef.current = true;
    }

    const storedModel = localStorage.getItem(STORAGE_KEY_MODEL) || localStorage.getItem(LEGACY_STORAGE_KEY_MODEL) || "gemini-2.5-flash";
    setSelectedModel(storedModel);

    // 4. Corporate Identity & Logo
    try {
      const storedLogo = localStorage.getItem(STORAGE_KEY_CORP_LOGO);
      if (storedLogo) setCorpLogo(storedLogo);

      const storedShowLogo = localStorage.getItem(STORAGE_KEY_SHOW_CORP_LOGO);
      if (storedShowLogo !== null) setShowCorpLogo(storedShowLogo === "true");

      const storedCorpName = localStorage.getItem(STORAGE_KEY_CORP_NAME);
      if (storedCorpName) setCorpName(storedCorpName);

      const storedTagline = localStorage.getItem(STORAGE_KEY_CORP_TAGLINE);
      if (storedTagline) setCorpTagline(storedTagline);
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Provider info helper
  const getProviderInfo = (key: string) => {
    const clean = (key || "").trim();
    if (clean.startsWith("sk-ant-")) {
      return { name: "Claude", full: "Anthropic Claude", model: "Claude 3.5 Sonnet / Haiku (Auto-Tier)", icon: "mdi-brain", color: "#d97706" };
    }
    if (clean.startsWith("xai-")) {
      return { name: "Grok", full: "xAI Grok", model: "Grok-2 / Grok-beta (Auto-Tier)", icon: "mdi-flash", color: "#9333ea" };
    }
    if (clean.startsWith("sk-")) {
      return { name: "ChatGPT", full: "OpenAI ChatGPT", model: "GPT-4o / GPT-4o Mini (Auto-Tier)", icon: "mdi-robot", color: "#059669" };
    }
    if (clean.startsWith("AIza") || clean.length > 5) {
      return { name: "Gemini", full: "Google Gemini", model: "Gemini 2.5 Flash / 1.5 Flash (Auto-Tier)", icon: "mdi-google", color: "#2563eb" };
    }
    return { name: "AI", full: "Multi-Provider AI", model: "Auto sesuai langganan akun", icon: "mdi-key-variant", color: "#64748b" };
  };

  // Save meetings helper
  const saveMeetings = useCallback((updated: Meeting[]) => {
    setMeetings(updated);
    localStorage.setItem(STORAGE_KEY_MEETINGS, JSON.stringify(updated));
    if (updated.length > 0) {
      setNeedsBackup(true);
      try {
        localStorage.setItem(STORAGE_KEY_NEEDS_BACKUP, "1");
      } catch {
        // ignore storage errors
      }
    }
  }, []);

  // Save folders helper
  const saveFolders = useCallback((updated: Folder[]) => {
    setFolders(updated);
    localStorage.setItem(STORAGE_KEY_FOLDERS, JSON.stringify(updated));
    if (updated.length > 0) {
      setNeedsBackup(true);
      try {
        localStorage.setItem(STORAGE_KEY_NEEDS_BACKUP, "1");
      } catch {
        // ignore storage errors
      }
    }
  }, []);

  // Corporate logo and identity handlers
  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      showToast("Format file harus berupa gambar (PNG, JPG, SVG, WebP)");
      return;
    }

    if (file.size > 2 * 1024 * 1024) {
      showToast("Ukuran logo maksimal 2MB");
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      if (base64) {
        setCorpLogo(base64);
        setShowCorpLogo(true);
        localStorage.setItem(STORAGE_KEY_CORP_LOGO, base64);
        localStorage.setItem(STORAGE_KEY_SHOW_CORP_LOGO, "true");
        showToast("Logo korporat berhasil diunggah!");
      }
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const handleRemoveLogo = () => {
    setCorpLogo(null);
    localStorage.removeItem(STORAGE_KEY_CORP_LOGO);
    showToast("Logo korporat dihapus");
  };

  const handleToggleShowLogo = (val: boolean) => {
    setShowCorpLogo(val);
    localStorage.setItem(STORAGE_KEY_SHOW_CORP_LOGO, String(val));
    showToast(val ? "Kop surat / logo diaktifkan" : "Mode tanpa logo aktif (dokumen polos)");
  };

  const handleSaveCorpDetails = (name: string, tagline: string) => {
    setCorpName(name);
    setCorpTagline(tagline);
    localStorage.setItem(STORAGE_KEY_CORP_NAME, name);
    localStorage.setItem(STORAGE_KEY_CORP_TAGLINE, tagline);
  };

  // Stats calculation
  const stats = useMemo(() => {
    let pending = 0;
    let completed = 0;
    meetings.forEach(m => {
      (m.actionItems || []).forEach(group => {
        (group.tasks || []).forEach(t => {
          if (t.done) completed++;
          else pending++;
        });
      });
    });
    return {
      totalMeetings: meetings.length,
      pendingCount: pending,
      completedCount: completed,
      totalActions: pending + completed
    };
  }, [meetings]);

  // Active meeting for detail view
  const activeMeeting = useMemo(() => {
    return meetings.find(m => m.id === currentMeetingId) || null;
  }, [meetings, currentMeetingId]);

  // Greeting text
  const greetingText = useMemo(() => {
    const hours = new Date().getHours();
    if (hours < 11) return "Selamat Pagi";
    if (hours < 15) return "Selamat Siang";
    if (hours < 19) return "Selamat Sore";
    return "Selamat Malam";
  }, []);

  // Keyboard shortcut listener (Cmd+K / Ctrl+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsQuickSearchOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Sliding navbar pill indicator position
  useEffect(() => {
    let rafId = 0;
    const updateNavPill = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const target = activeTab !== "detail" ? navItemRefs.current[activeTab] : null;
        if (!target) {
          setNavPillStyle((prev) => (prev.ready ? { ...prev, ready: false } : prev));
          return;
        }
        const nextLeft = target.offsetLeft;
        const nextWidth = target.offsetWidth;
        setNavPillStyle((prev) =>
          prev.ready && prev.left === nextLeft && prev.width === nextWidth
            ? prev
            : { left: nextLeft, width: nextWidth, ready: true }
        );
      });
    };

    updateNavPill();
    window.addEventListener("resize", updateNavPill);
    const observer = typeof ResizeObserver !== "undefined" && navLinksRef.current
      ? new ResizeObserver(updateNavPill)
      : null;
    if (observer && navLinksRef.current) {
      observer.observe(navLinksRef.current);
    }
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updateNavPill);
      observer?.disconnect();
    };
  }, [activeTab, stats.pendingCount]);

  // Sliding generator mode pill indicator position
  useEffect(() => {
    let rafId = 0;
    const updateModePill = () => {
      if (activeTab !== "generator") return;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const target = modeTabRefs.current[generatorMode];
        if (!target) {
          setModePillStyle((prev) => (prev.ready ? { ...prev, ready: false } : prev));
          return;
        }
        const nextLeft = target.offsetLeft;
        const nextTop = target.offsetTop;
        const nextWidth = target.offsetWidth;
        const nextHeight = target.offsetHeight;
        setModePillStyle((prev) =>
          prev.ready &&
          prev.left === nextLeft &&
          prev.top === nextTop &&
          prev.width === nextWidth &&
          prev.height === nextHeight
            ? prev
            : {
                left: nextLeft,
                top: nextTop,
                width: nextWidth,
                height: nextHeight,
                ready: true,
              }
        );
      });
    };

    updateModePill();
    window.addEventListener("resize", updateModePill);
    const observer = typeof ResizeObserver !== "undefined" && modeTabsRef.current
      ? new ResizeObserver(updateModePill)
      : null;
    if (observer && modeTabsRef.current) {
      observer.observe(modeTabsRef.current);
    }
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updateModePill);
      observer?.disconnect();
    };
  }, [activeTab, generatorMode]);

  // Debounced auto-save for AI Generator draft
  useEffect(() => {
    if (!generatorDraftRestoredRef.current) return;
    const timer = setTimeout(() => {
      try {
        if (!rawNotesInput.trim() && !genCustomTitle.trim()) {
          localStorage.removeItem(STORAGE_KEY_GENERATOR_DRAFT);
        } else {
          localStorage.setItem(
            STORAGE_KEY_GENERATOR_DRAFT,
            JSON.stringify({
              rawNotesInput,
              genCustomTitle,
              genCategory,
              updatedAt: Date.now(),
            })
          );
        }
      } catch {
        // ignore quota errors
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [rawNotesInput, genCustomTitle, genCategory]);

  // --- FOLDER ACTIONS ---
  const handleOpenAddFolder = () => {
    setFolderModalMode("add");
    setFolderEditId("");
    setFolderNameInput("");
    setFolderGradientInput("grad-sage");
    setIsFolderModalOpen(true);
  };

  const handleOpenEditFolder = (f: Folder) => {
    setFolderModalMode("edit");
    setFolderEditId(f.id);
    setFolderNameInput(f.name);
    setFolderGradientInput(f.gradient || "grad-sage");
    setIsFolderModalOpen(true);
  };

  const handleSaveFolder = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderNameInput.trim();
    if (!trimmed) {
      showToast("Nama folder tidak boleh kosong");
      return;
    }

    if (folderModalMode === "add") {
      if (folders.some(f => f.name.toLowerCase() === trimmed.toLowerCase())) {
        showToast("Folder dengan nama tersebut sudah ada");
        return;
      }
      const newFolder: Folder = {
        id: trimmed,
        name: trimmed,
        gradient: folderGradientInput
      };
      saveFolders([...folders, newFolder]);
      showToast(`Folder "${trimmed}" berhasil dibuat`);
    } else {
      // Edit
      const oldId = folderEditId;
      const updatedFolders = folders.map(f => {
        if (f.id === oldId) {
          return { ...f, id: trimmed, name: trimmed, gradient: folderGradientInput };
        }
        return f;
      });
      // Migrate meetings under this folder
      const updatedMeetings = meetings.map(m => {
        if (m.category === oldId) {
          return { ...m, category: trimmed };
        }
        return m;
      });
      if (activeFolderFilter === oldId) {
        setActiveFolderFilter(trimmed);
      }
      saveFolders(updatedFolders);
      saveMeetings(updatedMeetings);
      showToast(`Folder berhasil diubah menjadi "${trimmed}"`);
    }

    setIsFolderModalOpen(false);
  };

  const handleDeleteFolder = (folderId: string, folderName: string) => {
    setConfirmDialog({
      open: true,
      title: `Hapus Folder "${folderName}"?`,
      message: `Semua notulensi di dalam folder ini akan dipindahkan ke folder 'Umum'. Tindakan ini tidak dapat dibatalkan.`,
      onConfirm: () => {
        const updatedFolders = folders.filter(f => f.id !== folderId);
        const updatedMeetings = meetings.map(m => {
          if (m.category === folderId) {
            return { ...m, category: "Umum" };
          }
          return m;
        });
        if (activeFolderFilter === folderId) {
          setActiveFolderFilter("all");
        }
        saveFolders(updatedFolders);
        saveMeetings(updatedMeetings);
        showToast(`Folder "${folderName}" berhasil dihapus`);
        setConfirmDialog(prev => ({ ...prev, open: false }));
      }
    });
  };

  // --- MEETING ACTIONS ---
  const handleOpenMeetingDetail = (id: string) => {
    setCurrentMeetingId(id);
    setActiveTab("detail");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleDeleteMeeting = (meeting: Meeting) => {
    setConfirmDialog({
      open: true,
      title: `Hapus Notulen Rapat?`,
      message: `Anda yakin ingin menghapus notulen "${meeting.title.split('\n')[0]}"? Data tidak dapat dikembalikan.`,
      onConfirm: () => {
        const updated = meetings.filter(m => m.id !== meeting.id);
        saveMeetings(updated);
        showToast("Notulen rapat berhasil dihapus");
        setActiveTab("archive");
        setCurrentMeetingId(null);
        setConfirmDialog(prev => ({ ...prev, open: false }));
      }
    });
  };

  const handleToggleTask = (meetingId: string, taskId: string, nextStatus: boolean) => {
    const updated = meetings.map(m => {
      if (m.id !== meetingId) return m;
      return {
        ...m,
        actionItems: (m.actionItems || []).map(group => ({
          ...group,
          tasks: (group.tasks || []).map(t => {
            if (t.id === taskId) {
              return { ...t, done: nextStatus };
            }
            return t;
          })
        }))
      };
    });
    saveMeetings(updated);
  };

  const handleReassignFolder = (meetingId: string, newFolder: string) => {
    const updated = meetings.map(m => {
      if (m.id === meetingId) {
        return { ...m, category: newFolder };
      }
      return m;
    });
    saveMeetings(updated);
    showToast(`Dokumen dipindahkan ke folder "${newFolder}"`);
  };

  // --- EXPORT & COPY ---
  const handleCopyWhatsApp = (meeting: Meeting) => {
    let text = `*NOTULEN MEETING — ${meeting.category.toUpperCase()}*\n`;
    text += `*Judul:* ${meeting.title.replace(/\n/g, ' ')}\n`;
    text += `*Waktu:* ${meeting.date} (${meeting.time})\n`;
    text += `*Tempat:* ${meeting.location}\n`;
    text += `*Pimpinan:* ${meeting.leader}\n`;
    text += `*Peserta:* ${meeting.attendees}\n\n`;

    if (meeting.agendas && meeting.agendas.length > 0) {
      text += `*AGENDA:*\n`;
      meeting.agendas.forEach((a, i) => {
        text += `${i + 1}. ${a}\n`;
      });
      text += `\n`;
    }

    if (meeting.decisions && meeting.decisions.length > 0) {
      text += `*KEPUTUSAN UTAMA:*\n`;
      meeting.decisions.forEach(d => {
        text += `• *${d.topic}*\n`;
        d.bullets.forEach(b => {
          text += `  - ${b}\n`;
        });
      });
      text += `\n`;
    }

    if (meeting.actionItems && meeting.actionItems.length > 0) {
      text += `*ACTION ITEMS / TINDAK LANJUT:*\n`;
      meeting.actionItems.forEach(group => {
        text += `• *${group.team}:*\n`;
        group.tasks.forEach(t => {
          const status = t.done ? '✅ [SELESAI]' : '⏳ [PROSES]';
          const due = t.due ? ` (Target: ${t.due})` : '';
          text += `  - ${status} ${t.text}${due}\n`;
        });
      });
      text += `\n`;
    }

    if (meeting.summary && meeting.summary.length > 0) {
      text += `*KESIMPULAN:*\n`;
      meeting.summary.forEach((s, i) => {
        text += `${i + 1}. ${s}\n`;
      });
    }

    navigator.clipboard.writeText(text).then(() => {
      showToast("Format notulen disalin ke clipboard!");
    }).catch(() => {
      showToast("Gagal menyalin ke clipboard");
    });
  };

  const buildMeetingMarkdown = (meeting: Meeting): string => {
    const cleanTitle = meeting.title.replace(/\n+/g, " ").trim();
    const lines: string[] = [
      `# ${cleanTitle}`,
      "",
      `| Keterangan | Detail |`,
      `| :--- | :--- |`,
      `| **Folder / Proyek** | ${meeting.category || "Umum"} |`,
      `| **Hari / Tanggal** | ${meeting.date || "-"} |`,
      `| **Jam** | ${meeting.time || "-"} |`,
      `| **Tempat** | ${meeting.location || "-"} |`,
      `| **Pimpinan Rapat** | ${meeting.leader || "-"} |`,
      `| **Peserta** | ${meeting.attendees || "-"} |`,
      "",
    ];

    if (meeting.agendas && meeting.agendas.length > 0) {
      lines.push("## Agenda Rapat", "");
      meeting.agendas.forEach((a, i) => lines.push(`${i + 1}. ${a}`));
      lines.push("");
    }

    if (meeting.decisions && meeting.decisions.length > 0) {
      lines.push("## Keputusan Resmi", "");
      meeting.decisions.forEach((d) => {
        lines.push(`### ${d.topic}`, "");
        d.bullets.forEach((b) => lines.push(`- ${b}`));
        lines.push("");
      });
    }

    if (meeting.memos && meeting.memos.length > 0) {
      lines.push("## Memo Pembahasan", "");
      meeting.memos.forEach((memo) => {
        lines.push(`### ${memo.header}`, "");
        memo.speakers.forEach((spk) => {
          lines.push(`**${spk.label}**`);
          spk.items.forEach((item) => lines.push(`- ${item}`));
          lines.push("");
        });
      });
    }

    if (meeting.summary && meeting.summary.length > 0) {
      lines.push("## Ringkasan Eksekutif", "");
      meeting.summary.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
      lines.push("");
    }

    if (meeting.actionItems && meeting.actionItems.length > 0) {
      lines.push("## Action Items", "");
      meeting.actionItems.forEach((group) => {
        lines.push(`### ${group.team}`, "");
        group.tasks.forEach((t) => {
          const check = t.done ? "x" : " ";
          const due = t.due ? ` *(Target: ${t.due})*` : "";
          lines.push(`- [${check}] ${t.text}${due}`);
        });
        lines.push("");
      });
    }

    return lines.join("\n").trim() + "\n";
  };

  const handleCopyMarkdown = (meeting: Meeting) => {
    const md = buildMeetingMarkdown(meeting);
    navigator.clipboard.writeText(md).then(() => {
      showToast("Format Markdown disalin! Siap ditempel ke Notion / Docs.");
    }).catch(() => {
      showToast("Gagal menyalin Markdown ke clipboard");
    });
  };

  const handleDownloadMarkdown = (meeting: Meeting) => {
    const md = buildMeetingMarkdown(meeting);
    const slug = meeting.title
      .split("\n")[0]
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50) || "notulen-rapat";
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("File Markdown (.md) berhasil diunduh");
  };

  const handlePrintPdf = () => {
    window.print();
  };

  const handleExportAllJson = () => {
    const nowIso = new Date().toISOString();
    const data = {
      exportDate: nowIso,
      app: "GenNotulis — GenMagang Suite",
      folders: folders,
      meetings: meetings
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `GenNotulis-Backup-${nowIso.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNeedsBackup(false);
    setLastBackupAt(nowIso);
    try {
      localStorage.setItem(STORAGE_KEY_NEEDS_BACKUP, "0");
      localStorage.setItem(STORAGE_KEY_LAST_BACKUP_AT, nowIso);
    } catch {
      // ignore storage errors
    }
    showToast("Cadangan file JSON berhasil diunduh");
  };

  const handleTriggerImportJson = () => {
    importJsonInputRef.current?.click();
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        folders?: unknown;
        meetings?: unknown;
      };

      if (!parsed || typeof parsed !== "object" || (!Array.isArray(parsed.folders) && !Array.isArray(parsed.meetings))) {
        showToast("Format file JSON tidak valid. Gunakan file cadangan GenNotulis.");
        return;
      }

      const importedFolders: Folder[] = Array.isArray(parsed.folders)
        ? parsed.folders
            .filter((f): f is Folder => Boolean(f && typeof f === "object" && typeof (f as Folder).id === "string" && typeof (f as Folder).name === "string"))
            .map((f) => ({
              id: f.id,
              name: f.name,
              gradient: typeof f.gradient === "string" && f.gradient ? f.gradient : "grad-sage",
            }))
        : [];

      const importedMeetings: Meeting[] = Array.isArray(parsed.meetings)
        ? parsed.meetings.filter((m): m is Meeting => Boolean(m && typeof m === "object" && typeof (m as Meeting).id === "string" && typeof (m as Meeting).title === "string"))
        : [];

      if (importedFolders.length === 0 && importedMeetings.length === 0) {
        showToast("File JSON tidak berisi data folder atau notulensi yang valid.");
        return;
      }

      const applyImport = () => {
        const folderMap = new Map<string, Folder>();
        for (const f of folders) folderMap.set(f.id, f);
        for (const f of importedFolders) folderMap.set(f.id, f);

        const meetingMap = new Map<string, Meeting>();
        for (const m of meetings) meetingMap.set(m.id, m);
        for (const m of importedMeetings) meetingMap.set(m.id, m);

        saveFolders(Array.from(folderMap.values()));
        saveMeetings(Array.from(meetingMap.values()));
        showToast(`Berhasil mengimpor ${importedMeetings.length} notulensi & ${importedFolders.length} folder`);
      };

      if (meetings.length === 0 && folders.length === 0) {
        applyImport();
      } else {
        setConfirmDialog({
          open: true,
          title: "Impor Cadangan JSON?",
          message: `File berisi ${importedMeetings.length} notulensi dan ${importedFolders.length} folder. Data baru akan digabungkan ke sesi saat ini (data dengan ID yang sama akan diperbarui).`,
          onConfirm: () => {
            applyImport();
            setConfirmDialog((prev) => ({ ...prev, open: false }));
          },
        });
      }
    } catch {
      showToast("Gagal membaca file JSON. Pastikan file tidak rusak.");
    }
  };

  // --- AUDIO / VOICE NOTE RECORDING & LIVE SPEECH-TO-TEXT ---
  const speechRecognitionRef = useRef<any>(null);
  const liveSpeechTranscriptRef = useRef<string>("");

  // Core transcription runner (supports automatic trigger on upload & manual re-run)
  const runMediaTranscription = async (targetAttachment?: MediaAttachment | null, targetFile?: File | null) => {
    const attachment = targetAttachment || mediaAttachment;
    const rawFile = targetFile || mediaFileRef.current;

    if (!attachment && !rawFile) {
      showToast("Pilih atau rekam file video/audio terlebih dahulu");
      return;
    }

    const totalBytes = rawFile?.size || attachment?.fileSize || 0;
    const totalMb = totalBytes / (1024 * 1024);
    const resolvedKey = (
      apiKey ||
      (typeof window !== "undefined"
        ? localStorage.getItem(STORAGE_KEY_API_KEY) ||
          localStorage.getItem("monev_api_key") ||
          localStorage.getItem(LEGACY_STORAGE_KEY_API_KEY) ||
          ""
        : "")
    ).trim();

    if (!resolvedKey) {
      showToast("⚠️ Masukkan API Key Gemini di menu Setelan terlebih dahulu.");
      setActiveTab("settings");
      return;
    }

    const providerInfo = getProviderInfo(resolvedKey);

    setIsTranscribing(true);
    let currentPct = 5;
    const isVideoFileInit =
      attachment?.type === "video" || (rawFile ? rawFile.type.startsWith("video/") : false);
    const willExtractLocally =
      Boolean(rawFile) && (totalBytes > 3.5 * 1024 * 1024 || isVideoFileInit || enhanceAudio);
    setUploadProgress({
      percent: currentPct,
      loadedMb: (totalMb * currentPct) / 100,
      totalMb: Math.max(0.01, totalMb),
      phase: willExtractLocally ? "extracting" : "uploading",
    });
    setTranscriptionProgress(
      willExtractLocally
        ? enhanceAudio
          ? `Menyiapkan audio enhancement di browser (${totalMb.toFixed(1)} MB)...`
          : `Menyiapkan ekstraksi audio di browser (${totalMb.toFixed(1)} MB)...`
        : `Mempersiapkan berkas media (${totalMb.toFixed(1)} MB)...`
    );

    let tickerInterval: any = null;

    try {
      interface TranscribeResponse {
        type?: string;
        percent?: number;
        message?: string;
        partialTranscript?: string;
        transcript?: string;
        model?: string;
        usedModel?: string;
        error?: string;
        warning?: string;
      }

      const VERCEL_SAFE_UPLOAD_BYTES = 3.5 * 1024 * 1024;
      const isVideoFile =
        attachment?.type === "video" || (rawFile ? rawFile.type.startsWith("video/") : false);
      const needsClientSplit =
        Boolean(rawFile) && (totalBytes > VERCEL_SAFE_UPLOAD_BYTES || isVideoFile || enhanceAudio);

      if (needsClientSplit && rawFile) {
        let clientChunks: ClientAudioChunk[] | null = null;
        try {
          const extracted = await extractAudioChunksInBrowser(
            rawFile,
            (pct, msg) => {
              currentPct = Math.max(currentPct, pct);
              setUploadProgress({
                percent: currentPct,
                loadedMb: (totalMb * currentPct) / 100,
                totalMb: Math.max(0.01, totalMb),
                phase: "extracting",
              });
              setTranscriptionProgress(msg);
            },
            { enhanceAudio }
          );
          if (extracted.chunks.length > 0 && extracted.chunks.every((c) => c.blob.size <= 4 * 1024 * 1024)) {
            clientChunks = extracted.chunks;
          }
        } catch (extractErr: unknown) {
          console.warn("Ekstraksi audio di browser gagal:", extractErr);
          if (totalBytes > VERCEL_SAFE_UPLOAD_BYTES) {
            const reason = extractErr instanceof Error ? extractErr.message : String(extractErr);
            throw new Error(
              `Browser gagal mengekstrak audio dari berkas (${totalMb.toFixed(1)} MB): ${reason}. Coba konversi ke MP3 atau gunakan MP4/WebM standar.`
            );
          }
        }

        if (clientChunks) {
          const baseName = (attachment?.fileName || rawFile.name || "rekaman").replace(/\.[^/.]+$/, "");
          const parts: string[] = [];
          const failedRanges: string[] = [];
          let priorTail = "";
          let stickyModel = "";
          let lastModelLabel = providerInfo.name;
          let lastErrorMsg = "";
          const initialContext = transcriptionResult ? "" : rawNotesInput.trim();

          for (let i = 0; i < clientChunks.length; i++) {
            const chunk = clientChunks[i];
            const s0 = Math.round(chunk.startSec);
            const s1 = Math.round(chunk.startSec + chunk.durationSec);
            const startLabel = `${String(Math.floor(s0 / 60)).padStart(2, "0")}:${String(s0 % 60).padStart(2, "0")}`;
            const endLabel = `${String(Math.floor(s1 / 60)).padStart(2, "0")}:${String(s1 % 60).padStart(2, "0")}`;
            const range = `${startLabel}-${endLabel}`;
            const chunkMb = (chunk.blob.size / (1024 * 1024)).toFixed(1);

            const startPct = Math.max(currentPct, Math.round(25 + (i / clientChunks.length) * 70));
            currentPct = startPct;
            setUploadProgress({ percent: startPct, loadedMb: totalMb, totalMb: Math.max(0.01, totalMb), phase: "transcribing" });
            setTranscriptionProgress(
              `Mengunggah & mentranskripsi Bagian ${i + 1}/${clientChunks.length} (menit ${range} • ${chunkMb} MB)...`
            );

            const formData = new FormData();
            formData.append("file", chunk.blob, `${baseName}-part${i + 1}.mp3`);
            formData.append("apiKey", resolvedKey);
            formData.append("mediaType", "audio");
            formData.append("mediaMimeType", "audio/mp3");
            formData.append("fileName", `${baseName}-part${i + 1}.mp3`);
            formData.append("contextNotes", initialContext);
            formData.append("chunkIndex", String(i));
            formData.append("chunkTotal", String(clientChunks.length));
            formData.append("chunkStartSec", String(chunk.startSec));
            formData.append("chunkDurationSec", String(chunk.durationSec));
            if (stickyModel) formData.append("preferredModel", stickyModel);
            if (priorTail) formData.append("priorTail", priorTail);

            const res = await fetch("/api/notulen/transcribe", {
              method: "POST",
              body: formData,
            });
            const parsed = (await res.json().catch(() => ({}))) as TranscribeResponse;

            if (!res.ok || parsed.error) {
              const errText = parsed.error || `Gagal mentranskripsi bagian ${range} [${res.status}]`;
              if (errText.includes("API Key") || res.status === 401) {
                throw new Error(errText);
              }
              lastErrorMsg = errText;
              failedRanges.push(range);
              parts.push(`[${startLabel}] (BAGIAN ${range} GAGAL DITRANSKRIPSI: ${errText})`);
              continue;
            }

            if (parsed.usedModel) stickyModel = parsed.usedModel;
            if (parsed.model) lastModelLabel = parsed.model;
            if (parsed.transcript && parsed.transcript.trim()) {
              parts.push(parsed.transcript);
              priorTail = parsed.transcript.slice(-400);
              const liveJoined = parts.join("\n\n");
              setTranscriptionResult(liveJoined);
              setRawNotesInput(liveJoined);
            }

            const donePct = Math.round(25 + ((i + 1) / clientChunks.length) * 75);
            currentPct = donePct;
            setUploadProgress({ percent: donePct, loadedMb: totalMb, totalMb: Math.max(0.01, totalMb), phase: "transcribing" });
          }

          if (failedRanges.length === clientChunks.length) {
            throw new Error(lastErrorMsg || "Seluruh bagian media gagal ditranskripsi.");
          }

          const finalTranscript = parts.join("\n\n");
          setTranscriptionResult(finalTranscript);
          setTranscriptionModel(lastModelLabel);
          setRawNotesInput(finalTranscript);
          showToast(
            failedRanges.length > 0
              ? `Transkrip belum lengkap: bagian menit ${failedRanges.join(", ")} gagal diproses.`
              : "Transkripsi kata demi kata selesai! Silakan tinjau di panel kanan."
          );
          return;
        }
      }

      let resData: TranscribeResponse | null = null;
      const { promise, resolve, reject } = Promise.withResolvers<TranscribeResponse>();
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/notulen/transcribe");
      xhr.setRequestHeader("x-stream-progress", "1");

      let processedLines = 0;

      // Tahap 1: Pengiriman berkas dari browser ke server (5% - 25%)
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable) {
          const rawPct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
          const scaled = Math.round(5 + (rawPct * 20) / 100);
          currentPct = Math.max(currentPct, scaled);
          const loadedMb = (totalMb * rawPct) / 100;
          setUploadProgress({ percent: currentPct, loadedMb, totalMb: Math.max(0.01, totalMb) });
          setTranscriptionProgress(
            `Mengunggah berkas media: ${rawPct}% (${loadedMb.toFixed(1)} / ${totalMb.toFixed(1)} MB)...`
          );
        }
      };

      xhr.upload.onload = () => {
        currentPct = Math.max(currentPct, 28);
        setUploadProgress({ percent: currentPct, loadedMb: totalMb, totalMb: Math.max(0.01, totalMb) });
        setTranscriptionProgress(
          `Berkas diterima server. Mengekstrak audio & memulai transkripsi Gemini Flash...`
        );
        tickerInterval = setInterval(() => {
          if (currentPct < 97) {
            currentPct += 1;
            setUploadProgress({ percent: currentPct, loadedMb: totalMb, totalMb: Math.max(0.01, totalMb) });
          }
        }, 3500);
      };

      // Tahap 2: Streaming progres per bagian dari server (30% - 97%)
      xhr.onprogress = () => {
        const lines = (xhr.responseText || "").split("\n");
        // Baris terakhir mungkin belum lengkap sampai diakhiri newline
        const completeCount = lines.length - 1;
        for (let i = processedLines; i < completeCount; i++) {
          const line = lines[i].trim();
          if (!line) continue;
          try {
            const evt = JSON.parse(line) as TranscribeResponse;
            if (evt.type === "progress") {
              if (typeof evt.percent === "number") {
                currentPct = Math.max(currentPct, evt.percent);
                setUploadProgress({ percent: currentPct, loadedMb: totalMb, totalMb: Math.max(0.01, totalMb) });
              }
              if (evt.message) {
                setTranscriptionProgress(evt.message);
              }
              if (evt.partialTranscript) {
                setTranscriptionResult(evt.partialTranscript);
                setRawNotesInput(evt.partialTranscript);
              }
            }
          } catch {
            // Abaikan potongan baris yang belum utuh
          }
        }
        processedLines = Math.max(processedLines, completeCount);
      };

      xhr.onload = () => {
        clearInterval(tickerInterval);
        try {
          const lines = (xhr.responseText || "")
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);
          const lastLine = lines[lines.length - 1] || "{}";
          const parsed = JSON.parse(lastLine) as TranscribeResponse;
          if (xhr.status >= 200 && xhr.status < 300 && parsed.transcript && parsed.type !== "error") {
            setUploadProgress({ percent: 100, loadedMb: totalMb, totalMb: Math.max(0.01, totalMb) });
            setTranscriptionProgress("Transkripsi berhasil diselesaikan!");
            resolve(parsed);
          } else {
            reject(new Error(parsed.error || `Gagal mentranskripsi berkas [${xhr.status}]`));
          }
        } catch {
          reject(new Error("Gagal membaca respon server transkripsi."));
        }
      };

      xhr.onerror = () => {
        clearInterval(tickerInterval);
        reject(new Error("Terjadi gangguan jaringan saat mengunggah berkas ke server transkripsi."));
      };

      if (rawFile) {
        const formData = new FormData();
        formData.append("file", rawFile);
        formData.append("apiKey", resolvedKey);
        formData.append("mediaType", attachment?.type || (rawFile.type.startsWith("audio/") ? "audio" : "video"));
        formData.append("mediaMimeType", attachment?.mimeType || rawFile.type || "video/mp4");
        formData.append("fileName", attachment?.fileName || rawFile.name || "recording.mp4");
        formData.append("contextNotes", transcriptionResult ? "" : rawNotesInput.trim());
        formData.append("enhanceAudio", enhanceAudio ? "true" : "false");
        xhr.send(formData);
      } else {
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.send(
          JSON.stringify({
            apiKey: resolvedKey,
            mediaType: attachment?.type || "video",
            mediaMimeType: attachment?.mimeType || "video/mp4",
            mediaBase64: attachment?.base64 || "",
            fileName: attachment?.fileName || "recording.mp4",
            contextNotes: transcriptionResult ? "" : rawNotesInput.trim(),
            enhanceAudio,
          })
        );
      }
      resData = await promise;

        if (resData?.transcript) {
        setTranscriptionResult(resData.transcript);
        setTranscriptionModel(resData.model || providerInfo.name);
        setRawNotesInput(resData.transcript);
        showToast(resData.warning || "Transkripsi kata demi kata selesai! Silakan tinjau di panel kanan.");
      }
    } catch (err: unknown) {
      console.error("Transcribe error:", err);
      const errMsg = err instanceof Error ? err.message : "Gagal mentranskripsi berkas media.";
      showToast(errMsg);
      if (errMsg.includes("API Key")) {
        setActiveTab("settings");
      }
    } finally {
      clearInterval(tickerInterval);
      setIsTranscribing(false);
      setTranscriptionProgress("");
      setUploadProgress(null);
    }
  };

  const startRecording = async () => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast("Browser tidak mendukung perekaman mikrofon langsung");
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunksRef.current = [];
      liveSpeechTranscriptRef.current = "";
      const mr = new MediaRecorder(stream);
      mediaRecorderRef.current = mr;

      // Optional browser Web Speech API for real-time Indonesian voice transcription
      const SpeechRecognitionAPI =
        typeof window !== "undefined"
          ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
          : null;

      if (SpeechRecognitionAPI) {
        try {
          const recognition = new SpeechRecognitionAPI();
          recognition.lang = "id-ID";
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.onresult = (event: any) => {
            let finalSegment = "";
            let interimSegment = "";
            for (let i = 0; i < event.results.length; i++) {
              const transcriptPiece = event.results[i][0].transcript;
              if (event.results[i].isFinal) {
                finalSegment += transcriptPiece + " ";
              } else {
                interimSegment += transcriptPiece;
              }
            }
            const combined = (finalSegment + interimSegment).trim();
            if (combined) {
              liveSpeechTranscriptRef.current = combined;
              setTranscriptionResult(combined);
              setTranscriptionModel("Live Speech-to-Text (id-ID)");
              setRawNotesInput(combined);
            }
          };
          recognition.start();
          speechRecognitionRef.current = recognition;
        } catch {
          // Ignore if browser blocks SpeechRecognition
        }
      }

      mr.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      mr.onstop = () => {
        if (speechRecognitionRef.current) {
          try {
            speechRecognitionRef.current.stop();
          } catch {
            // Ignore
          }
          speechRecognitionRef.current = null;
        }

        const mimeType = mr.mimeType || "audio/webm";
        const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
        const fileName = `Voice-Note-${new Date().toISOString().slice(0, 10)}.webm`;
        const rawFile = new File([audioBlob], fileName, { type: mimeType });
        mediaFileRef.current = rawFile;
        uploadedFileUriRef.current = null;
        setUploadProgress(null);

        const reader = new FileReader();
        reader.onloadend = () => {
          const base64 = (reader.result as string).split(",")[1];
          const newAttachment: MediaAttachment = {
            type: "audio",
            mimeType,
            base64: base64,
            fileName: fileName,
            fileSize: audioBlob.size,
          };
          setMediaAttachment(newAttachment);

          // Automatically transcribe with AI if no live speech was captured
          if (!liveSpeechTranscriptRef.current.trim()) {
            runMediaTranscription(newAttachment, rawFile);
          }
        };
        reader.readAsDataURL(audioBlob);
        stream.getTracks().forEach(t => t.stop());
      };

      mr.start();
      setIsRecording(true);
      setRecordSeconds(0);
      recordIntervalRef.current = setInterval(() => {
        setRecordSeconds(prev => prev + 1);
      }, 1000);
      showToast("Merekam suara rapat... Mulai bicara");
    } catch (err: any) {
      console.error(err);
      showToast("Akses mikrofon ditolak atau tidak tersedia");
    }
  };

  const stopRecording = () => {
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.stop();
      } catch {
        // Ignore
      }
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
      mediaRecorderRef.current.stop();
    }
    if (recordIntervalRef.current) clearInterval(recordIntervalRef.current);
    setIsRecording(false);
    showToast("Rekaman suara selesai disimpan — memproses transkripsi...");
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>, type: "audio" | "video") => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2000 * 1024 * 1024) {
      showToast("File terlalu besar! Maksimal ukuran file adalah 2GB");
      return;
    }

    const resolvedKey = (
      apiKey ||
      (typeof window !== "undefined"
        ? localStorage.getItem(STORAGE_KEY_API_KEY) ||
          localStorage.getItem("monev_api_key") ||
          localStorage.getItem(LEGACY_STORAGE_KEY_API_KEY) ||
          ""
        : "")
    ).trim();

    if (!resolvedKey) {
      showToast("⚠️ Masukkan API Key Gemini di menu Setelan terlebih dahulu.");
      setActiveTab("settings");
      e.target.value = "";
      return;
    }

    const mimeType = file.type || (type === "audio" ? "audio/mpeg" : "video/mp4");
    mediaFileRef.current = file;
    uploadedFileUriRef.current = null;
    setTranscriptionResult("");

    const newAttachment: MediaAttachment = {
      type: type,
      mimeType,
      base64: "",
      fileName: file.name,
      fileSize: file.size,
    };
    setMediaAttachment(newAttachment);

    showToast(`Memproses transkripsi otomatis untuk "${file.name}"...`);
    runMediaTranscription(newAttachment, file);
    e.target.value = "";
  };

  // --- AI GENERATION WITH MEDIA TRANSCRIPTION (Voice / Video -> Notulen) ---


  // --- STEP 1: TRANSCRIBE VIDEO / AUDIO TO TEXT ---
  const handleTranscribeMedia = async () => {
    await runMediaTranscription(mediaAttachment, mediaFileRef.current);
  };

  // --- STEP 2: GENERATE OFFICIAL NOTULEN DOCUMENT ---
  const detectCurrentNotulenSection = (raw: string): string => {
    if (raw.includes('"actionItems"')) return "Menyusun Action Items (Tim, PIC, Deadline)...";
    if (raw.includes('"summary"')) return "Menyusun Ringkasan Eksekutif...";
    if (raw.includes('"memos"')) return "Menulis Memo Pembahasan...";
    if (raw.includes('"decisions"')) return "Mencatat Keputusan Rapat...";
    if (raw.includes('"agendas"')) return "Menyusun Daftar Agenda...";
    return "Menyusun Header & Metadata Rapat...";
  };

  const handleCancelGenerate = () => {
    if (generateAbortControllerRef.current) {
      generateAbortControllerRef.current.abort();
      generateAbortControllerRef.current = null;
    }
  };

  const handleGenerateMeeting = async () => {
    if (isTranscribing) {
      showToast("⏳ Transkripsi media sedang berlangsung... Mohon tunggu hingga transkrip teks selesai.");
      return;
    }

    const finalNotes = (rawNotesInput || transcriptionResult || "").trim();
    if (!finalNotes) {
      if (mediaAttachment) {
        showToast("⏳ Berkas media belum selesai ditranskripsi. Silakan tunggu hingga transkrip selesai.");
      } else {
        showToast("⚠️ Silakan masukkan transkrip atau catatan kasar rapat terlebih dahulu.");
      }
      return;
    }

    setIsGenerating(true);
    setGenerationProgress("Mempersiapkan data rapat...");
    setStreamingRawText("");
    setStreamingSectionLabel("");

    const categoryTarget = genCategory || (folders[0] ? folders[0].id : "Umum");
    const titleTarget = genCustomTitle.trim();
    const key = (
      apiKey ||
      (typeof window !== "undefined"
        ? localStorage.getItem(STORAGE_KEY_API_KEY) || localStorage.getItem("monev_api_key") || ""
        : "")
    ).trim();

    const abortController = new AbortController();
    generateAbortControllerRef.current = abortController;

    try {
      let generatedData: any = null;

      if (key) {
        try {
          const providerInfo = getProviderInfo(key);

          // HANYA kirim teks transkrip percakapan ke AI generator — ZERO re-upload file media!
          const requestBody = {
            rawNotes: finalNotes,
            title: titleTarget,
            category: categoryTarget,
            apiKey: key,
          };

          setGenerationProgress(`Menyusun format notulen resmi dari transkrip dengan ${providerInfo.full}...`);

          const res = await fetch("/api/notulen/generate", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-stream-progress": "1",
            },
            body: JSON.stringify(requestBody),
            signal: abortController.signal,
          });

          const contentType = res.headers.get("content-type") || "";

          if (contentType.includes("application/x-ndjson") && res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let accumulatedRaw = "";

            while (true) {
              const { value, done } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split(/\r?\n/);
              buffer = lines.pop() ?? "";

              for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line) continue;

                let event: any;
                try {
                  event = JSON.parse(line);
                } catch {
                  continue;
                }

                if (event.type === "progress" && event.status) {
                  setGenerationProgress(event.status);
                } else if (event.type === "chunk" && typeof event.text === "string") {
                  accumulatedRaw += event.text;
                  setStreamingRawText(accumulatedRaw);
                  setStreamingSectionLabel(detectCurrentNotulenSection(accumulatedRaw));
                } else if (event.type === "result" && event.data) {
                  generatedData = event.data;
                  if (event.model) {
                    showToast(`Diformulasikan oleh ${event.model}`);
                  }
                } else if (event.type === "error") {
                  const err = new Error(event.error || "Gagal memproses via AI") as Error & {
                    status?: number;
                  };
                  err.status = event.status;
                  throw err;
                }
              }
            }

            if (!generatedData) {
              throw new Error("Stream selesai tanpa data notulen yang valid.");
            }
          } else {
            const resData = await res.json();
            if (res.ok && resData.data) {
              generatedData = resData.data;
              if (resData.model) {
                showToast(`Diformulasikan oleh ${resData.model}`);
              }
            } else {
              const err = new Error(resData.error || "Gagal memproses via AI") as Error & {
                status?: number;
              };
              err.status = res.status;
              throw err;
            }
          }
        } catch (apiErr: any) {
          if (apiErr?.name === "AbortError" || abortController.signal.aborted) {
            showToast("Proses penyusunan notulen dibatalkan.");
            return;
          }
          if (apiErr?.status === 502) {
            showToast(apiErr.message || "Validasi skema notulen gagal (502).");
            return;
          }
          console.warn("API Error, beralih ke engine cadangan:", apiErr);
          showToast(apiErr.message || "Beralih ke pemroses cadangan...");
          generatedData = generateLocalCorporateNotulen(rawNotesInput || transcriptionResult, titleTarget, categoryTarget, mediaAttachment);
        }
      } else {
        // Fallback local instant generation
        setGenerationProgress("Menyusun format standar notulen resmi...");
        await new Promise(r => setTimeout(r, 600));
        generatedData = generateLocalCorporateNotulen(rawNotesInput || transcriptionResult, titleTarget, categoryTarget, mediaAttachment);
      }

      // Format action items IDs
      let taskCounter = 1;
      const formattedActionItems = (generatedData.actionItems || []).map((group: any) => ({
        team: group.team || "Tim Pelaksana",
        tasks: (group.tasks || []).map((t: any) => ({
          id: `task-${Date.now()}-${taskCounter++}`,
          text: t.text || "Tugas tindak lanjut",
          pic: typeof t.pic === "string" && t.pic.trim() ? t.pic.trim() : undefined,
          due: t.due || "Belum ditentukan",
          done: false
        }))
      }));

      const newMeeting: Meeting = {
        id: `meet-${Date.now()}`,
        category: categoryTarget,
        title: generatedData.title || titleTarget || "Notulen Rapat Koordinasi Teknis",
        date: generatedData.date || "Rabu, 21 Oktober 2026",
        time: generatedData.time || "14.00 - Selesai WIB",
        location: generatedData.location || "Ruang Rapat & Ms. Teams",
        leader: generatedData.leader || "Project Coordinator",
        attendees: generatedData.attendees || "Tim Pengembang, QA, & Stakeholders Terkait",
        agendas: generatedData.agendas || ["Koordinasi teknis progres proyek"],
        decisions: generatedData.decisions || [{ topic: "Keputusan Rapat:", bullets: ["Target milestone disepakati bersama."] }],
        memos: generatedData.memos || [],
        summary: generatedData.summary || ["Seluruh tim menyepakati target penyelesaian."],
        actionItems: formattedActionItems
      };

      saveMeetings([newMeeting, ...meetings]);
      showToast("Notulen resmi berhasil dibuat dan disimpan!");
      
      // Reset form
      setRawNotesInput("");
      setGenCustomTitle("");
      try {
        localStorage.removeItem(STORAGE_KEY_GENERATOR_DRAFT);
      } catch {
        // ignore storage errors
      }
      setMediaAttachment(null);
      mediaFileRef.current = null;
      uploadedFileUriRef.current = null;
      setTranscriptionResult("");
      setUploadProgress(null);
      
      // Open the new meeting directly
      setCurrentMeetingId(newMeeting.id);
      setActiveTab("detail");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err: any) {
      console.error(err);
      showToast("Terjadi kendala saat memproses: " + (err.message || "Coba ulangi"));
    } finally {
      generateAbortControllerRef.current = null;
      setIsGenerating(false);
      setGenerationProgress("");
      setStreamingRawText("");
      setStreamingSectionLabel("");
      setUploadProgress(null);
    }
  };

  // Helper Gemini Direct Request
  async function executeGeminiRequest(key: string, model: string, rawNotes: string, customTitle: string, category: string, media: MediaAttachment | null) {
    let mediaInstruction = "";
    if (media) {
      mediaInstruction = media.type === "video" 
        ? "File rekaman video online meeting terlampir. Dengarkan dan amati jalannya rapat secara cermat untuk mengekstrak notulen meeting resmi."
        : "File audio rekaman voice note rapat terlampir. Dengarkan secara cermat seluruh poin percakapan untuk mengekstrak notulen meeting resmi.";
    }

    const prompt = `
Anda adalah asisten profesional yang ahli dalam menyusun Notulen Meeting resmi untuk segala jenis perusahaan atau industri tempat magang (korporasi swasta, startup teknologi, agensi kreatif, perbankan, BUMN, hingga instansi publik).
${mediaInstruction}
${rawNotes ? 'Catatan tambahan / transkrip rapat:\n---\n' + rawNotes + '\n---' : ''}

SUSUN DOKUMEN NOTULEN RESMI DENGAN STRUKTUR JSON KETAT SEBAGAI BERIKUT:
{
  "category": "${category || 'Umum'}",
  "title": "${customTitle ? customTitle : 'Judul meeting profesional berpoin (misal: a. ... \\n b. ...)'}",
  "date": "Hari, Tanggal (misal: Rabu, 21 Oktober 2026)",
  "time": "Jam meeting (misal: 14.00 - Selesai WIB)",
  "location": "Tempat meeting (misal: R. Meeting Lt. 12 & Ms. Teams)",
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
        { "text": "Deskripsi tugas konkret", "due": "Tanggal deadline" }
      ]
    },
    {
      "team": "Tim Pengujian / QA",
      "tasks": [
        { "text": "Deskripsi tugas pengujian", "due": "Tanggal deadline" }
      ]
    },
    {
      "team": "Tim Bisnis & Operasional",
      "tasks": [
        { "text": "Deskripsi tugas bisnis/persyaratan", "due": "Tanggal deadline" }
      ]
    }
  ]
}

PENTING:
- Kembalikan HANYA JSON murni yang valid tanpa awalan \`\`\`json atau teks pembuka/penutup.
- Bahasa: Bahasa Indonesia formal korporat yang rapi, objektif, dan presisi.
`;

    const parts: any[] = [];
    if (media && media.base64 && media.mimeType) {
      parts.push({
        inlineData: {
          mimeType: media.mimeType,
          data: media.base64
        }
      });
    }
    parts.push({ text: prompt });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: parts }],
        generationConfig: {
          temperature: 0.2,
          topP: 0.8,
          maxOutputTokens: 8192
        }
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini Error [${res.status}]: ${errText}`);
    }

    const data = await res.json();
    const candidateText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!candidateText) throw new Error("Respon Gemini kosong");

    let cleaned = candidateText.trim();
    if (cleaned.startsWith("```json")) {
      cleaned = cleaned.replace(/^```json\s*/, "").replace(/\s*```$/, "");
    } else if (cleaned.startsWith("```")) {
      cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
    }

    return JSON.parse(cleaned);
  }

  // Fallback template builder (dinamis mengekstrak baris transkrip asli tanpa teks dummy)
  function generateLocalCorporateNotulen(rawNotes: string, customTitle: string, category: string, media: MediaAttachment | null) {
    const today = new Intl.DateTimeFormat("id-ID", { dateStyle: "full" }).format(new Date());
    const cleanNotes = (rawNotes || "").trim();
    const rawLines = cleanNotes
      .split("\n")
      .map(l => l.trim())
      .filter(l => l.length > 0 && !l.startsWith("---") && !l.startsWith("==="));

    let defaultTitle = "Notulen Rapat Koordinasi";
    if (customTitle.trim()) {
      defaultTitle = customTitle.trim();
    } else if (media) {
      defaultTitle = media.fileName
        ? `Notulen Pembahasan ${media.fileName.replace(/\.[^/.]+$/, "")}`
        : "Notulen Rekaman Rapat";
    } else if (rawLines[0]) {
      defaultTitle = rawLines[0].replace(/^\[.*?\]\s*/, "").slice(0, 80);
    }

    const title = defaultTitle;

    // Filter baris teks transkrip nyata yang memiliki konten substansial
    const contentLines = rawLines.filter(l => l.length > 12);

    const agendas = contentLines.slice(0, 3).map((l, i) => `${i + 1}. ${l.replace(/^\[.*?\]\s*/, "")}`);
    if (agendas.length === 0) agendas.push(`1. Pembahasan materi ${title}`);

    const decisionsBullets = contentLines.slice(1, 4).map(l => l.replace(/^\[.*?\]\s*/, ""));
    if (decisionsBullets.length === 0) decisionsBullets.push(`Seluruh poin kesepakatan pada rekaman rapat telah disetujui bersama.`);

    const memoItems = contentLines.slice(0, 5).map(l => l.replace(/^\[.*?\]\s*/, ""));
    if (memoItems.length === 0) memoItems.push(`Diskusi dan pembahasan topik ${title}.`);

    const summaryItems = contentLines.slice(2, 5).map(l => l.replace(/^\[.*?\]\s*/, ""));
    if (summaryItems.length === 0) summaryItems.push(`Rapat koordinasi telah meninjau jalannya pembahasan secara menyeluruh.`);

    const actionTasks = contentLines.slice(0, 3).map((l, idx) => ({
      text: l.replace(/^\[.*?\]\s*/, "").slice(0, 110),
      due: idx === 0 ? "Segera" : "Sesuai timeline"
    }));
    if (actionTasks.length === 0) {
      actionTasks.push({ text: `Tindak lanjut hasil pembahasan ${title}`, due: "Segera" });
    }

    return {
      category: category || "Umum",
      title: title,
      date: today,
      time: "14.00 - Selesai WIB",
      location: media ? (media.type === "video" ? "Online Video Meeting" : "Rekaman Audio Rapat") : "Ruang Rapat Koordinasi",
      leader: "Pimpinan / Pembicara Rapat",
      attendees: "Seluruh Peserta & Stakeholders Terkait",
      agendas: agendas,
      decisions: [
        {
          topic: `Poin Kesepakatan Terkait ${title.split('\n')[0]}:`,
          bullets: decisionsBullets
        }
      ],
      memos: [
        {
          header: "1. Catatan Pembahasan & Dinamika Rapat",
          speakers: [
            {
              label: "Poin Bahasan Peserta Rapat:",
              items: memoItems
            }
          ]
        }
      ],
      summary: summaryItems,
      actionItems: [
        {
          team: "Tim Pelaksana / PIC Terkait",
          tasks: actionTasks
        }
      ]
    };
  }

  // --- FILTERED MEETINGS IN ARCHIVE ---
  const filteredMeetings = useMemo(() => {
    return meetings.filter(m => {
      if (activeFolderFilter !== "all" && m.category !== activeFolderFilter) {
        return false;
      }
      if (projectSelect !== "all" && m.category !== projectSelect) {
        return false;
      }
      if (filterKeyword.trim()) {
        const kw = filterKeyword.toLowerCase().trim();
        const titleMatch = m.title.toLowerCase().includes(kw);
        const dateMatch = m.date.toLowerCase().includes(kw);
        const attendeesMatch = (m.attendees || "").toLowerCase().includes(kw);
        const agendaMatch = (m.agendas || []).some(a => a.toLowerCase().includes(kw));
        const decisionsMatch = (m.decisions || []).some(d =>
          d.topic.toLowerCase().includes(kw) || d.bullets.some(b => b.toLowerCase().includes(kw))
        );
        return titleMatch || dateMatch || attendeesMatch || agendaMatch || decisionsMatch;
      }
      return true;
    });
  }, [meetings, activeFolderFilter, projectSelect, filterKeyword]);

  // Folder counts for shelf
  const folderCounts = useMemo(() => {
    const counts: Record<string, number> = { all: meetings.length };
    folders.forEach(f => {
      counts[f.id] = 0;
    });
    meetings.forEach(m => {
      if (counts[m.category] !== undefined) {
        counts[m.category]++;
      }
    });
    return counts;
  }, [folders, meetings]);

  // All action items for Tracker Tab
  const allActionItemsList = useMemo(() => {
    const list: Array<{
      meetingId: string;
      meetingTitle: string;
      meetingCategory: string;
      meetingDate: string;
      team: string;
      task: Task;
    }> = [];

    meetings.forEach(m => {
      (m.actionItems || []).forEach(group => {
        (group.tasks || []).forEach(t => {
          list.push({
            meetingId: m.id,
            meetingTitle: m.title.split("\n")[0],
            meetingCategory: m.category,
            meetingDate: m.date,
            team: group.team,
            task: t
          });
        });
      });
    });

    return list.filter(item => {
      if (actionStatusFilter === "pending" && item.task.done) return false;
      if (actionStatusFilter === "done" && !item.task.done) return false;
      if (actionTeamFilter !== "all" && item.team !== actionTeamFilter) return false;
      return true;
    });
  }, [meetings, actionStatusFilter, actionTeamFilter]);

  // Quick search results
  const quickSearchResults = useMemo(() => {
    if (!quickSearchQuery.trim()) return [];
    const q = quickSearchQuery.toLowerCase().trim();
    return meetings.filter(m => {
      return (
        m.title.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q) ||
        (m.agendas || []).some(a => a.toLowerCase().includes(q)) ||
        (m.decisions || []).some(d => d.topic.toLowerCase().includes(q) || d.bullets.some(b => b.toLowerCase().includes(q)))
      );
    });
  }, [meetings, quickSearchQuery]);

  return (
    <div className="theme-notulis relative min-h-screen w-full overflow-x-hidden">
      {/* Ambient Atmosphere & Dot Grid Canvas matching GenMagang */}
      <div className="ambient-glow-lavender" aria-hidden="true" />
      <div className="ambient-glow-yellow" aria-hidden="true" />
      <div className="ambient-glow-center" aria-hidden="true" />
      <div className="waypilot-canvas" aria-hidden="true" />

      <div className="app-container">
        {/* Fixed Floating Top Navigation Pill */}
        <header className="top-nav-container">
          <nav className="top-nav-pill" aria-label="Navigasi Utama">
            <Link href="/" className="brand-link" title="Kembali ke Beranda GenMagang">
              <div style={{ width: 30, height: 30, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg, #2563eb, #1d4ed8)", color: "#fff", flexShrink: 0, boxShadow: "0 2px 6px rgba(37, 99, 235, 0.3)" }}>
                <i className="mdi mdi-school text-base" />
              </div>
              <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <span style={{ fontWeight: 800, fontSize: "0.95rem", letterSpacing: "-0.02em", color: "#0f172a" }}>Gen<span style={{ color: "#2563eb" }}>Magang</span></span>
                  <span style={{ color: "#cbd5e1" }}>/</span>
                  <span style={{ fontWeight: 800, fontSize: "0.95rem", letterSpacing: "-0.02em", color: "#059669" }}>GenNotulis</span>
                </div>
                <span style={{ fontSize: "0.58rem", color: "#64748b", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }} className="brand-text-sub">
                  Notulen Rapat Korporat
                </span>
              </div>
            </Link>

            <div className="nav-links" ref={navLinksRef}>
              <span
                className="nav-active-pill"
                aria-hidden="true"
                style={{
                  width: navPillStyle.width,
                  transform: `translateX(${navPillStyle.left}px)`,
                  opacity: navPillStyle.ready ? 1 : 0,
                }}
              />
              <button
                ref={(el) => { navItemRefs.current.archive = el; }}
                className={`nav-item ${activeTab === "archive" ? "active" : ""}`}
                onClick={() => { setActiveTab("archive"); setCurrentMeetingId(null); }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
                <span>Arsip Rapat</span>
              </button>

              <button
                ref={(el) => { navItemRefs.current.actions = el; }}
                className={`nav-item ${activeTab === "actions" ? "active" : ""}`}
                onClick={() => { setActiveTab("actions"); setCurrentMeetingId(null); }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
                <span>Action Items</span>
                <span className="badge-count">{stats.pendingCount}</span>
              </button>

              <button
                ref={(el) => { navItemRefs.current.generator = el; }}
                className={`nav-item ${activeTab === "generator" ? "active" : ""}`}
                onClick={() => { setActiveTab("generator"); setCurrentMeetingId(null); }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
                <span>AI Generator</span>
              </button>

              <button
                ref={(el) => { navItemRefs.current.settings = el; }}
                className={`nav-item ${activeTab === "settings" ? "active" : ""}`}
                onClick={() => { setActiveTab("settings"); setCurrentMeetingId(null); }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
                <span>Setelan</span>
              </button>
            </div>

            <div className="nav-actions">
              <button
                className="quick-search-trigger"
                onClick={() => setIsQuickSearchOpen(true)}
                title="Cari Cepat (⌘K)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <span className="search-label">Cari notulen...</span>
                <kbd className="kbd-pill">⌘K</kbd>
              </button>

              <button
                className="btn-primary btn-pill"
                onClick={() => {
                  setActiveTab("generator");
                  setCurrentMeetingId(null);
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>Notulen Baru</span>
              </button>
            </div>
          </nav>
        </header>

        {/* Hero Headline (Only on Archive Tab) */}
        {activeTab === "archive" && (
          <section className="hero-section">
            <div className="hero-badge">
              <span className="badge-dot" />
              <span>Corporate Meeting Intelligence</span>
            </div>
            <h1 className="hero-title">
              Simpan notulensi.<br />
              <em>Temukan keputusannya</em> dalam hitungan detik.
            </h1>
            <p className="hero-subtitle">
              GenNotulis mengarsipkan risalah rapat, melacak tindak lanjut per tim, dan mengubah catatan mentah menjadi dokumen resmi standar korporat dengan bantuan Gemini AI.
            </p>

            <div className="hero-quick-stats">
              <div className="stat-pill">
                <strong>{stats.totalMeetings}</strong> Rapat Tersimpan
              </div>
              <div className="stat-pill">
                <strong>{stats.pendingCount}</strong> Tindak Lanjut Menunggu
              </div>
              <div className="stat-pill">
                <strong>{stats.completedCount}</strong> Tugas Selesai
              </div>
            </div>
          </section>
        )}

        {/* Main macOS App Window */}
        <main className="macos-window">
          {/* Window Title Bar */}
          <div className="window-header">
            <div className="traffic-lights" aria-hidden="true">
              <span className="light red" />
              <span className="light yellow" />
              <span className="light green" />
            </div>
            <div className="window-title-tab">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
              <span>GenNotulis — Workspace Rapat</span>
            </div>
            <div className="window-actions" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <input
                ref={importJsonInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportJsonFile}
                style={{ display: 'none' }}
              />
              <button className="btn-ghost-sm" onClick={handleTriggerImportJson} title="Pulihkan / Impor Data dari File JSON">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                <span>Impor JSON</span>
              </button>
              <button className="btn-ghost-sm" onClick={handleExportAllJson} title="Backup Semua Data ke File JSON">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span>Cadangkan JSON</span>
                {needsBackup && meetings.length > 0 && (
                  <span
                    style={{
                      padding: "1px 7px",
                      borderRadius: "9999px",
                      fontSize: "0.66rem",
                      fontWeight: 700,
                      background: "#fef3c7",
                      color: "#b45309",
                      border: "1px solid #fde68a",
                      whiteSpace: "nowrap",
                    }}
                  >
                    Belum dicadangkan
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="window-body">
            {/* VIEW 1: ARSIP NOTULEN */}
            {activeTab === "archive" && (
              <section className="view-panel active">
                <div className="panel-header-bar">
                  <div className="greeting-box">
                    <span className="greeting-time">{greetingText}</span>
                    <h2 className="panel-title">Riwayat Notulen Rapat</h2>
                  </div>

                  <div className="filter-controls">
                    <div className="search-input-wrap">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="11" cy="11" r="8" />
                        <line x1="21" y1="21" x2="16.65" y2="16.65" />
                      </svg>
                      <input
                        type="text"
                        value={filterKeyword}
                        onChange={(e) => setFilterKeyword(e.target.value)}
                        placeholder="Cari agenda, keputusan, atau nama..."
                      />
                      {filterKeyword && (
                        <button className="btn-clear-search" onClick={() => setFilterKeyword("")}>×</button>
                      )}
                    </div>

                    <select
                      value={projectSelect}
                      onChange={(e) => setProjectSelect(e.target.value)}
                      className="custom-select"
                      aria-label="Filter berdasarkan Proyek"
                    >
                      <option value="all">Semua Proyek / Modul</option>
                      {folders.map(f => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Folder Shelf */}
                <div className="folder-shelf">
                  <button
                    type="button"
                    className={`folder-chip ${activeFolderFilter === "all" ? "active" : ""}`}
                    onClick={() => setActiveFolderFilter("all")}
                  >
                    <div className="folder-tab-gradient grad-brand" />
                    <div className="folder-chip-body">
                      <span className="folder-name">Semua Dokumen</span>
                      <span className="folder-count">{folderCounts.all || 0} rapat</span>
                    </div>
                  </button>

                  {folders.map(f => {
                    const count = folderCounts[f.id] || 0;
                    return (
                      <div
                        key={f.id}
                        className={`folder-chip ${activeFolderFilter === f.id ? "active" : ""}`}
                        onClick={() => setActiveFolderFilter(f.id)}
                        role="button"
                        tabIndex={0}
                      >
                        <div className={`folder-tab-gradient ${f.gradient || 'grad-sage'}`} />
                        <div className="folder-chip-body">
                          <div className="folder-chip-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                            <span className="folder-name" title={f.name}>{f.name}</span>
                            <div className="folder-chip-actions" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <button
                                type="button"
                                className="folder-action-btn edit"
                                onClick={(e) => { e.stopPropagation(); handleOpenEditFolder(f); }}
                                title={`Ganti nama folder ${f.name}`}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M12 20h9" />
                                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                className="folder-action-btn delete"
                                onClick={(e) => { e.stopPropagation(); handleDeleteFolder(f.id, f.name); }}
                                title={`Hapus folder ${f.name}`}
                              >
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                  <line x1="18" y1="6" x2="6" y2="18" />
                                  <line x1="6" y1="6" x2="18" y2="18" />
                                </svg>
                              </button>
                            </div>
                          </div>
                          <span className="folder-count">{count} rapat</span>
                        </div>
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    className="folder-chip-add"
                    onClick={handleOpenAddFolder}
                    title="Tambah Folder Proyek Baru"
                  >
                    <div className="folder-chip-add-text">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <line x1="12" y1="5" x2="12" y2="19" />
                        <line x1="5" y1="12" x2="19" y2="12" />
                      </svg>
                      <span>Tambah Folder</span>
                    </div>
                  </button>
                </div>

                {/* Meetings Grid */}
                {filteredMeetings.length > 0 ? (
                  <div className="meetings-grid">
                    {filteredMeetings.map(m => {
                      let totalTasks = 0;
                      let doneTasks = 0;
                      (m.actionItems || []).forEach(grp => {
                        (grp.tasks || []).forEach(t => {
                          totalTasks++;
                          if (t.done) doneTasks++;
                        });
                      });
                      const progressPercent = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 100;

                      let badgeClass = "badge-default";
                      if (m.category === "Core") badgeClass = "badge-core";
                      else if (m.category === "Migrasi") badgeClass = "badge-migrasi";
                      else if (m.category === "Bisnis") badgeClass = "badge-bisnis";

                      const snippet = (m.agendas && m.agendas[0]) || (m.summary && m.summary[0]) || "Klik untuk melihat detail risalah rapat...";

                      return (
                        <article
                          key={m.id}
                          className="meeting-card"
                          onClick={() => handleOpenMeetingDetail(m.id)}
                          role="button"
                          tabIndex={0}
                        >
                          <div className="meeting-card-top">
                            <div className="meeting-card-meta-row">
                              <span className={`badge-tag ${badgeClass}`}>{m.category || 'Rapat'}</span>
                              <span className="meeting-date-badge">{m.date}</span>
                            </div>

                            <h3 className="meeting-card-title">
                              {m.title.split('\n').map((line, idx) => (
                                <React.Fragment key={idx}>
                                  {line}
                                  {idx < m.title.split('\n').length - 1 && <br />}
                                </React.Fragment>
                              ))}
                            </h3>

                            <div className="meeting-card-location">
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                                <circle cx="12" cy="10" r="3" />
                              </svg>
                              <span>{m.location || 'Online'}</span>
                            </div>

                            <p className="meeting-card-snippet">{snippet}</p>
                          </div>

                          <div className="meeting-card-footer">
                            <div className="progress-track-wrap">
                              <div className="progress-labels">
                                <span>Action Items: {doneTasks}/{totalTasks}</span>
                                <span>{progressPercent}%</span>
                              </div>
                              <div className="progress-bar-bg">
                                <div className="progress-bar-fill" style={{ width: `${progressPercent}%` }} />
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <div className="empty-state">
                    <div className="empty-icon">
                      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <circle cx="11" cy="14" r="3" />
                        <line x1="13.5" y1="16.5" x2="16" y2="19" />
                      </svg>
                    </div>
                    {meetings.length === 0 ? (
                      <>
                        <h3>Belum Ada Notulensi Rapat</h3>
                        <p>Mulai unggah transkrip rapat atau rekam suara menggunakan AI Generator untuk membuat dokumen notulensi resmi.</p>
                        <button
                          className="btn-primary btn-sm"
                          onClick={() => setActiveTab("generator")}
                          style={{ marginTop: "12px" }}
                        >
                          Buka AI Generator
                        </button>
                      </>
                    ) : (
                      <>
                        <h3>Tidak ada notulensi yang cocok</h3>
                        <p>Coba sesuaikan kata kunci pencarian atau reset filter kategori.</p>
                        <button
                          className="btn-secondary btn-sm"
                          onClick={() => { setFilterKeyword(""); setProjectSelect("all"); setActiveFolderFilter("all"); }}
                          style={{ marginTop: "12px" }}
                        >
                          Reset Pencarian
                        </button>
                      </>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* VIEW 2: DETAIL NOTULEN RESMI */}
            {activeTab === "detail" && activeMeeting && (
              <section className="view-panel active">
                <div className="detail-toolbar">
                  <div className="toolbar-left">
                    <button className="btn-ghost-sm" onClick={() => setActiveTab("archive")}>
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <line x1="19" y1="12" x2="5" y2="12" />
                        <polyline points="12 19 5 12 12 5" />
                      </svg>
                      <span>Kembali ke Arsip</span>
                    </button>
                    <div className="breadcrumb-divider">/</div>
                    <span className="current-doc-title">{activeMeeting.title.split('\n')[0]}</span>
                  </div>

                  {/* FOLDER SWITCHER */}
                  <div className="toolbar-center">
                    <div className="folder-reassign-pill" title="Pindahkan dokumen ini ke folder proyek lain">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                      <span className="folder-reassign-title">Pindahkan Folder:</span>
                      <select
                        className="custom-select custom-select-reassign"
                        value={activeMeeting.category}
                        onChange={(e) => handleReassignFolder(activeMeeting.id, e.target.value)}
                      >
                        {folders.length === 0 ? (
                          <option value={activeMeeting.category || "Umum"}>{activeMeeting.category || "Umum"}</option>
                        ) : (
                          folders.map(f => (
                            <option key={f.id} value={f.id}>{f.name}</option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>

                  <div className="toolbar-right">
                    <button className="btn-secondary btn-sm" onClick={() => handleCopyWhatsApp(activeMeeting)} title="Salin format ringkas untuk WhatsApp / Slack">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                      </svg>
                      <span>Salin untuk WA / Teams</span>
                    </button>

                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => setIsLogoModalOpen(true)}
                      title="Atur Logo & Kop Surat Dokumen"
                    >
                      <i className="mdi mdi-image-outline text-sm" />
                      <span>{showCorpLogo && corpLogo ? "Logo Terpasang" : showCorpLogo ? "Atur Logo" : "Tanpa Logo"}</span>
                    </button>

                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => handleCopyMarkdown(activeMeeting)}
                      title="Salin format Markdown (siap tempel ke Notion / Docs)"
                    >
                      <i className="mdi mdi-language-markdown-outline text-sm" />
                      <span>Salin Notion / Docs</span>
                    </button>

                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => handleDownloadMarkdown(activeMeeting)}
                      title="Unduh file Markdown (.md)"
                    >
                      <i className="mdi mdi-download-outline text-sm" />
                      <span>Unduh .md</span>
                    </button>

                    <button className="btn-secondary btn-sm" onClick={handlePrintPdf} title="Cetak atau Simpan PDF Dokumen Resmi">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="6 9 6 2 18 2 18 9" />
                        <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                        <rect x="6" y="14" width="12" height="8" />
                      </svg>
                      <span>Cetak / Ekspor PDF</span>
                    </button>

                    <button className="btn-danger-ghost btn-sm" onClick={() => handleDeleteMeeting(activeMeeting)} title="Hapus Notulen Ini">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                      </svg>
                      <span>Hapus</span>
                    </button>
                  </div>
                </div>

                {/* OFFICIAL CORPORATE PAPER */}
                <div className="official-paper-wrapper">
                  <article className="official-document" id="printableOfficialDoc">
                    {/* Running Header */}
                    <div className="doc-running-header">
                      <div
                        className="corporate-brand-mark"
                        style={{ minHeight: "44px", display: "flex", flexDirection: "column", justifyContent: "center", cursor: "pointer" }}
                        onClick={() => setIsLogoModalOpen(true)}
                        title="Klik untuk mengubah logo atau mengatur kop surat"
                      >
                        {showCorpLogo ? (
                          corpLogo ? (
                            <img
                              src={corpLogo}
                              alt={corpName || "Logo Korporat"}
                              className="corp-logo-img"
                              style={{ maxHeight: "44px", maxWidth: "180px", objectFit: "contain", marginBottom: "4px" }}
                            />
                          ) : (
                            <span className="corp-logo-text" style={{ color: "#0f172a", fontSize: "20px", fontWeight: 800 }}>
                              {corpName || "NAMA PERUSAHAAN / INSTANSI"}
                            </span>
                          )
                        ) : null}

                        {showCorpLogo && (
                          <span className="corp-tagline" style={{ color: "#0284c7" }}>
                            {corpTagline || "Corporate Meeting Minutes"}
                          </span>
                        )}

                        {!showCorpLogo && (
                          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                            <span style={{ fontSize: "11px", fontWeight: 700, color: "#64748b", letterSpacing: "0.06em", textTransform: "uppercase" }}>
                              Notulen Resmi &middot; Format Eksekutif
                            </span>
                          </div>
                        )}
                      </div>
                      <div className="doc-header-right">
                        <span className="doc-sublabel">Notulen – Agenda</span>
                      </div>
                    </div>

                    {/* Main Title */}
                    <div className="doc-title-block">
                      <h2 className="doc-main-title">NOTULEN MEETING</h2>
                    </div>

                    {/* Metadata Table */}
                    <div className="doc-table-container">
                      <table className="corporate-metadata-table">
                        <tbody>
                          <tr>
                            <th className="col-meta-label">Judul Meeting</th>
                            <td className="col-meta-colon">:</td>
                            <td className="col-meta-value">
                              {activeMeeting.title.split('\n').map((l, i) => (
                                <React.Fragment key={i}>{l}{i < activeMeeting.title.split('\n').length - 1 && <br />}</React.Fragment>
                              ))}
                            </td>
                          </tr>
                          <tr>
                            <th className="col-meta-label">Folder / Proyek</th>
                            <td className="col-meta-colon">:</td>
                            <td className="col-meta-value">
                              <div className="doc-meta-category-inline">
                                <span className="badge-tag badge-project">{activeMeeting.category}</span>
                                <span>{activeMeeting.category}</span>
                              </div>
                            </td>
                          </tr>
                          <tr>
                            <th className="col-meta-label">Hari, Tanggal</th>
                            <td className="col-meta-colon">:</td>
                            <td className="col-meta-value">{activeMeeting.date || "-"}</td>
                          </tr>
                          <tr>
                            <th className="col-meta-label">Jam Meeting</th>
                            <td className="col-meta-colon">:</td>
                            <td className="col-meta-value">{activeMeeting.time || "-"}</td>
                          </tr>
                          <tr>
                            <th className="col-meta-label">Tempat</th>
                            <td className="col-meta-colon">:</td>
                            <td className="col-meta-value">{activeMeeting.location || "-"}</td>
                          </tr>
                          <tr>
                            <th className="col-meta-label">Pimpinan Meeting</th>
                            <td className="col-meta-colon">:</td>
                            <td className="col-meta-value">{activeMeeting.leader || "-"}</td>
                          </tr>
                          <tr>
                            <th className="col-meta-label">Peserta Meeting</th>
                            <td className="col-meta-colon">:</td>
                            <td className="col-meta-value">{activeMeeting.attendees || "-"}</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {/* Section 1: Agenda */}
                    <section className="doc-section">
                      <div className="doc-section-header">
                        <h3>Agenda Meeting:</h3>
                      </div>
                      <div className="doc-section-body">
                        {activeMeeting.agendas && activeMeeting.agendas.length > 0 ? (
                          <ol>
                            {activeMeeting.agendas.map((ag, idx) => (
                              <li key={idx}>{ag}</li>
                            ))}
                          </ol>
                        ) : (
                          <p className="text-faint"><em>Tidak ada agenda spesifik yang dicatat.</em></p>
                        )}
                      </div>
                    </section>

                    {/* Section 2: Keputusan Meeting */}
                    <section className="doc-section">
                      <div className="doc-section-header">
                        <h3>Keputusan Meeting:</h3>
                      </div>
                      <div className="doc-section-body">
                        {activeMeeting.decisions && activeMeeting.decisions.length > 0 ? (
                          activeMeeting.decisions.map((dec, idx) => (
                            <div key={idx} className="decision-topic-block">
                              <div className="decision-topic-title">{dec.topic}</div>
                              <ul className="decision-bullet-list">
                                {(dec.bullets || []).map((b, bIdx) => (
                                  <li key={bIdx}>{b}</li>
                                ))}
                              </ul>
                            </div>
                          ))
                        ) : (
                          <p className="text-faint"><em>Tidak ada keputusan resmi yang dicatat.</em></p>
                        )}
                      </div>
                    </section>

                    {/* Section 3: Memo Meeting */}
                    <section className="doc-section">
                      <div className="doc-section-header">
                        <h3>Memo Meeting:</h3>
                      </div>
                      <div className="doc-section-body">
                        {activeMeeting.memos && activeMeeting.memos.length > 0 ? (
                          activeMeeting.memos.map((memo, idx) => (
                            <div key={idx} className="memo-topic-block">
                              <div className="memo-topic-title">{memo.header}</div>
                              {(memo.speakers || []).map((spk, sIdx) => (
                                <div key={sIdx} className="memo-speaker-block">
                                  <div className="memo-speaker-label">{spk.label}</div>
                                  <ul className="memo-sub-bullet-list">
                                    {(spk.items || []).map((item, iIdx) => (
                                      <li key={iIdx}>{item}</li>
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </div>
                          ))
                        ) : (
                          <p className="text-faint"><em>Tidak ada memo diskusi teknis yang dicatat.</em></p>
                        )}
                      </div>
                    </section>

                    {/* Section 4: Kesimpulan */}
                    <section className="doc-section">
                      <div className="doc-section-header">
                        <h3>Kesimpulan Meeting:</h3>
                      </div>
                      <div className="doc-section-body">
                        {activeMeeting.summary && activeMeeting.summary.length > 0 ? (
                          <ol>
                            {activeMeeting.summary.map((s, idx) => (
                              <li key={idx}>{s}</li>
                            ))}
                          </ol>
                        ) : (
                          <p className="text-faint"><em>Tidak ada kesimpulan khusus.</em></p>
                        )}
                      </div>
                    </section>

                    {/* Section 5: Action Items */}
                    <section className="doc-section">
                      <div className="doc-section-header">
                        <h3>Action Items Tindak Lanjut:</h3>
                        <span className="section-hint">(Klik kotak centang untuk memperbarui progres status)</span>
                      </div>
                      <div className="doc-section-body">
                        {activeMeeting.actionItems && activeMeeting.actionItems.length > 0 ? (
                          <div style={{ overflowX: "auto" }}>
                            <table
                              style={{
                                width: "100%",
                                borderCollapse: "collapse",
                                fontSize: "0.88rem",
                                textAlign: "left",
                              }}
                            >
                              <thead>
                                <tr style={{ borderBottom: "2px solid rgba(19, 79, 92, 0.16)", color: "#134f5c" }}>
                                  <th style={{ padding: "8px 10px", width: "36px" }} aria-label="Status" />
                                  <th style={{ padding: "8px 10px", fontWeight: 700, whiteSpace: "nowrap" }}>Tim</th>
                                  <th style={{ padding: "8px 10px", fontWeight: 700 }}>Tugas</th>
                                  <th style={{ padding: "8px 10px", fontWeight: 700, whiteSpace: "nowrap" }}>PIC</th>
                                  <th style={{ padding: "8px 10px", fontWeight: 700, whiteSpace: "nowrap" }}>Deadline</th>
                                </tr>
                              </thead>
                              <tbody>
                                {activeMeeting.actionItems.flatMap((group, gIdx) =>
                                  (group.tasks || []).map((t) => (
                                    <tr
                                      key={t.id || `${gIdx}-${t.text}`}
                                      style={{
                                        borderBottom: "1px solid rgba(28, 25, 23, 0.08)",
                                        color: t.done ? "#a8a29e" : "#1c1917",
                                      }}
                                    >
                                      <td style={{ padding: "9px 10px", verticalAlign: "top" }}>
                                        <input
                                          type="checkbox"
                                          className="action-checkbox"
                                          checked={t.done}
                                          onChange={(e) => handleToggleTask(activeMeeting.id, t.id, e.target.checked)}
                                          aria-label="Tandai selesai"
                                        />
                                      </td>
                                      <td style={{ padding: "9px 10px", fontWeight: 600, color: "#134f5c", verticalAlign: "top", whiteSpace: "nowrap" }}>
                                        {group.team}
                                      </td>
                                      <td
                                        style={{
                                          padding: "9px 10px",
                                          verticalAlign: "top",
                                          textDecoration: t.done ? "line-through" : "none",
                                        }}
                                      >
                                        {t.text}
                                      </td>
                                      <td style={{ padding: "9px 10px", verticalAlign: "top", whiteSpace: "nowrap" }}>
                                        {t.pic?.trim() || "-"}
                                      </td>
                                      <td style={{ padding: "9px 10px", verticalAlign: "top", whiteSpace: "nowrap" }}>
                                        {t.due?.trim() || "-"}
                                      </td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="text-faint"><em>Tidak ada action items tindak lanjut.</em></p>
                        )}
                      </div>
                    </section>
                  </article>
                </div>
              </section>
            )}

            {/* VIEW 3: ACTION ITEMS TRACKER */}
            {activeTab === "actions" && (
              <section className="view-panel active">
                <div className="panel-header-bar">
                  <div>
                    <span className="greeting-time">Pelacak Tindak Lanjut Terpadu</span>
                    <h2 className="panel-title">Semua Action Items Lintas Rapat</h2>
                  </div>

                  <div className="action-filters">
                    <div className="status-tab-group">
                      <button
                        className={`status-pill ${actionStatusFilter === "all" ? "active" : ""}`}
                        onClick={() => setActionStatusFilter("all")}
                      >
                        Semua ({stats.totalActions})
                      </button>
                      <button
                        className={`status-pill ${actionStatusFilter === "pending" ? "active" : ""}`}
                        onClick={() => setActionStatusFilter("pending")}
                      >
                        Menunggu ({stats.pendingCount})
                      </button>
                      <button
                        className={`status-pill ${actionStatusFilter === "done" ? "active" : ""}`}
                        onClick={() => setActionStatusFilter("done")}
                      >
                        Selesai ({stats.completedCount})
                      </button>
                    </div>

                    <select
                      value={actionTeamFilter}
                      onChange={(e) => setActionTeamFilter(e.target.value)}
                      className="custom-select"
                      aria-label="Filter berdasarkan Tim / Role"
                    >
                      <option value="all">Semua Tim / Divisi</option>
                      <option value="Tim Pengembang (WDL)">Tim Pengembang (WDL)</option>
                      <option value="Tim QA / Tester (TSA)">Tim QA / Tester (TSA)</option>
                      <option value="Tim Bisnis (WDC)">Tim Bisnis (WDC)</option>
                      <option value="Tim Core Banking / ADV">Tim Core Banking / ADV</option>
                      <option value="Tim Project Management (STA)">Tim Project Management (STA)</option>
                    </select>
                  </div>
                </div>

                <div className="action-cards-container">
                  {allActionItemsList.length > 0 ? (
                    <div
                      style={{
                        overflowX: "auto",
                        background: "#fff",
                        borderRadius: "12px",
                        border: "1px solid rgba(28, 25, 23, 0.08)",
                        boxShadow: "0 1px 3px rgba(28, 25, 23, 0.04)",
                      }}
                    >
                      <table
                        style={{
                          width: "100%",
                          borderCollapse: "collapse",
                          fontSize: "0.88rem",
                          textAlign: "left",
                        }}
                      >
                        <thead>
                          <tr style={{ borderBottom: "1px solid rgba(28, 25, 23, 0.1)", background: "#fafaf9", color: "#134f5c" }}>
                            <th style={{ padding: "11px 12px", width: "38px" }} aria-label="Status" />
                            <th style={{ padding: "11px 12px", fontWeight: 700, whiteSpace: "nowrap" }}>Tim</th>
                            <th style={{ padding: "11px 12px", fontWeight: 700 }}>Tugas</th>
                            <th style={{ padding: "11px 12px", fontWeight: 700, whiteSpace: "nowrap" }}>PIC</th>
                            <th style={{ padding: "11px 12px", fontWeight: 700, whiteSpace: "nowrap" }}>Deadline</th>
                          </tr>
                        </thead>
                        <tbody>
                          {allActionItemsList.map((item) => (
                            <tr
                              key={item.task.id}
                              style={{
                                borderBottom: "1px solid rgba(28, 25, 23, 0.06)",
                                color: item.task.done ? "#a8a29e" : "#1c1917",
                              }}
                            >
                              <td style={{ padding: "12px", verticalAlign: "top" }}>
                                <input
                                  type="checkbox"
                                  className="action-checkbox"
                                  checked={item.task.done}
                                  onChange={(e) => handleToggleTask(item.meetingId, item.task.id, e.target.checked)}
                                  aria-label="Tandai selesai"
                                />
                              </td>
                              <td style={{ padding: "12px", verticalAlign: "top", whiteSpace: "nowrap" }}>
                                <div style={{ fontWeight: 600, color: "#134f5c" }}>{item.team}</div>
                                <div style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "4px" }}>
                                  <span className="badge-tag badge-project" style={{ fontSize: "0.66rem", padding: "1px 7px" }}>
                                    {item.meetingCategory}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenMeetingDetail(item.meetingId)}
                                    style={{ background: "none", border: "none", color: "#134f5c", cursor: "pointer", textDecoration: "underline", padding: 0, fontSize: "0.75rem" }}
                                  >
                                    {item.meetingTitle}
                                  </button>
                                </div>
                              </td>
                              <td
                                style={{
                                  padding: "12px",
                                  verticalAlign: "top",
                                  textDecoration: item.task.done ? "line-through" : "none",
                                }}
                              >
                                {item.task.text}
                              </td>
                              <td style={{ padding: "12px", verticalAlign: "top", whiteSpace: "nowrap" }}>
                                {item.task.pic?.trim() || "-"}
                              </td>
                              <td style={{ padding: "12px", verticalAlign: "top", whiteSpace: "nowrap" }}>
                                <strong>{item.task.due?.trim() || "-"}</strong>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="empty-state">
                      <div className="empty-icon">
                        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                          <polyline points="9 11 12 14 22 4" />
                          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                        </svg>
                      </div>
                      <h3>Tidak Ada Action Items</h3>
                      <p>Semua tindak lanjut telah selesai atau belum ada tugas yang dicatat dalam notulensi.</p>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* VIEW 4: AI MEETING GENERATOR */}
            {activeTab === "generator" && (
              <section className="view-panel active">
                <div className="panel-header-bar">
                  <div>
                    <span className="greeting-time">AI Meeting Processor</span>
                    <h2 className="panel-title">Transformasi Catatan Kasar Menjadi Notulen Resmi</h2>
                  </div>
                </div>

                <div className="generator-layout">
                  {/* Left Column: Input Form */}
                  <div className="generator-input-pane">
                    {/* Multimodal Tab Selector */}
                    <div className="input-mode-tabs" ref={modeTabsRef}>
                      <span
                        className="mode-tab-active-pill"
                        aria-hidden="true"
                        style={{
                          width: modePillStyle.width,
                          height: modePillStyle.height,
                          transform: `translate3d(${modePillStyle.left}px, ${modePillStyle.top}px, 0)`,
                          opacity: modePillStyle.ready ? 1 : 0,
                        }}
                      />
                      <button
                        ref={(el) => { modeTabRefs.current.transcript = el; }}
                        type="button"
                        className={`mode-tab-btn ${generatorMode === "transcript" ? "active" : ""}`}
                        onClick={() => setGeneratorMode("transcript")}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                          <line x1="16" y1="13" x2="8" y2="13" />
                          <line x1="16" y1="17" x2="8" y2="17" />
                        </svg>
                        <span>Transkrip Teks</span>
                      </button>

                      <button
                        ref={(el) => { modeTabRefs.current.voice = el; }}
                        type="button"
                        className={`mode-tab-btn ${generatorMode === "voice" ? "active" : ""}`}
                        onClick={() => setGeneratorMode("voice")}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                          <line x1="12" y1="19" x2="12" y2="23" />
                          <line x1="8" y1="23" x2="16" y2="23" />
                        </svg>
                        <span>Voice Note / Audio</span>
                      </button>

                      <button
                        ref={(el) => { modeTabRefs.current.video = el; }}
                        type="button"
                        className={`mode-tab-btn ${generatorMode === "video" ? "active" : ""}`}
                        onClick={() => setGeneratorMode("video")}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polygon points="23 7 16 12 23 17 23 7" />
                          <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                        </svg>
                        <span>Video Rekaman</span>
                      </button>
                    </div>

                    {/* Mode 1: Transcript */}
                    {generatorMode === "transcript" && (
                      <div className="input-card mode-panel">
                        <div className="input-card-header">
                          <label htmlFor="rawMeetingNotesInput"><strong>Masukkan Transkrip / Catatan Kasar Rapat</strong></label>
                          <span className="input-subhint">Mendukung teks kasar percakapan, transkrip video Teams/Zoom, atau catatan coret-coret</span>
                        </div>
                        <textarea
                          id="rawMeetingNotesInput"
                          rows={11}
                          value={rawNotesInput}
                          onChange={(e) => setRawNotesInput(e.target.value)}
                          placeholder="Tempelkan transkrip rapat atau catatan mentah di sini...&#10;&#10;Contoh:&#10;Rapat koordinasi mingguan tim produk dan teknologi via Google Meet / Ruang Rapat Utama. Membahas progress peluncuran fitur baru Q4, hasil pengujian QA, dan alokasi resource sprint depan..."
                        />
                      </div>
                    )}

                    {/* Mode 2: Voice Note */}
                    {generatorMode === "voice" && (
                      <div className="input-card mode-panel">
                        <div className="input-card-header">
                          <label><strong>Rekam atau Unggah Voice Note / Audio Rapat</strong></label>
                          <span className="input-subhint">Gemini AI akan mendengarkan rekaman audio dan mengekstrak poin notulen secara otomatis</span>
                        </div>

                        <div className="voice-tools-grid">
                          {/* Option A: Direct Mic Recording */}
                          <div className="voice-card-mic">
                            <div className="mic-status-row">
                              <div className={`mic-pulse-indicator ${isRecording ? 'recording' : ''}`} />
                              <span className="mic-timer-text">
                                {String(Math.floor(recordSeconds / 60)).padStart(2, '0')}:{String(recordSeconds % 60).padStart(2, '0')}
                              </span>
                              <span className="mic-label-text">
                                {isRecording ? "Merekam suara..." : "Mikrofon Siap"}
                              </span>
                            </div>
                            <button
                              type="button"
                              className={`btn-secondary btn-sm btn-mic-action ${isRecording ? 'recording' : ''}`}
                              onClick={isRecording ? stopRecording : startRecording}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                                <circle cx="12" cy="12" r="6" fill="#DC2626" stroke="#DC2626" />
                              </svg>
                              <span>{isRecording ? "Hentikan Rekaman (Selesai)" : "Mulai Rekam Voice Note"}</span>
                            </button>
                          </div>

                          {/* Option B: Upload File */}
                          <div className="voice-card-upload">
                            <label htmlFor="audioFileInput" className="media-dropzone">
                              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                <polyline points="17 8 12 3 7 8" />
                                <line x1="12" y1="3" x2="12" y2="15" />
                              </svg>
                              <span className="dropzone-title">Pilih / Seret File Audio Rapat</span>
                              <span className="dropzone-hint">Format MP3, M4A, WAV, AAC, OGG, WebM</span>
                            </label>
                            <input
                              type="file"
                              id="audioFileInput"
                              className="hidden"
                              accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg,.webm"
                              onChange={(e) => handleFileUpload(e, "audio")}
                            />
                          </div>
                        </div>

                        {mediaAttachment && mediaAttachment.type === "audio" && (
                          <div className="media-preview-box" style={{ marginTop: '12px' }}>
                            <div className="preview-media-info">
                              <span className="preview-icon">🎵</span>
                              <div className="preview-text-col">
                                <strong className="preview-filename">{mediaAttachment.fileName}</strong>
                                <span className="preview-filesize">{(mediaAttachment.fileSize / 1024).toFixed(1)} KB</span>
                              </div>
                              <button type="button" className="btn-ghost-sm" onClick={() => { setMediaAttachment(null); setTranscriptionResult(""); setUploadProgress(null); }}>✕ Hapus</button>
                            </div>

                            {/* Upload Progress Bar for Audio */}
                            {isTranscribing && (
                              <div style={{ marginTop: '10px', padding: '10px 12px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#166534' }}>
                                    {uploadProgress
                                      ? uploadProgress.phase === "extracting"
                                        ? `Memproses Audio di Browser (${uploadProgress.percent}%)`
                                        : uploadProgress.percent <= 26 && uploadProgress.phase === "uploading"
                                        ? `Mengunggah Audio (${uploadProgress.percent}%)`
                                        : `Mengunggah & Transkripsi AI (${uploadProgress.percent}%)`
                                      : 'AI Sedang Mentranskripsi...'}
                                  </span>
                                  {uploadProgress && (
                                    <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#15803d' }}>
                                      {uploadProgress.phase === "extracting"
                                        ? 'Ekstraksi Lokal'
                                        : uploadProgress.percent <= 26 && uploadProgress.phase === "uploading"
                                        ? `${uploadProgress.loadedMb.toFixed(1)} / ${uploadProgress.totalMb.toFixed(1)} MB`
                                        : `${uploadProgress.percent}% selesai`}
                                    </span>
                                  )}
                                </div>
                                <div style={{ width: '100%', height: '7px', background: '#e2e8f0', borderRadius: '9999px', overflow: 'hidden' }}>
                                  <div
                                    style={{
                                      width: `${uploadProgress ? uploadProgress.percent : 100}%`,
                                      height: '100%',
                                      background: 'linear-gradient(90deg, #10b981, #059669)',
                                      transition: 'width 200ms ease',
                                      borderRadius: '9999px'
                                    }}
                                  />
                                </div>
                                <span style={{ fontSize: '0.7rem', color: '#15803d', display: 'block', marginTop: '4px' }}>
                                  {transcriptionProgress || 'Menganalisis percakapan audio rapat...'}
                                </span>
                              </div>
                            )}

                            {/* Audio Enhancement Toggle */}
                            {!isTranscribing && (
                              <div
                                style={{
                                  marginTop: '10px',
                                  padding: '8px 12px',
                                  background: enhanceAudio ? '#f0fdf4' : '#f8fafc',
                                  border: `1px solid ${enhanceAudio ? '#bbf7d0' : '#e2e8f0'}`,
                                  borderRadius: '10px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: '10px',
                                }}
                              >
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0f172a' }}>
                                    Audio Enhancement
                                  </span>
                                  <span style={{ fontSize: '0.7rem', color: '#475569' }}>
                                    Kurangi noise ruangan & perjelas suara pembicara sebelum transkrip
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={enhanceAudio}
                                  aria-label="Aktifkan Audio Enhancement"
                                  onClick={handleToggleEnhanceAudio}
                                  style={{
                                    position: 'relative',
                                    width: '40px',
                                    height: '22px',
                                    flexShrink: 0,
                                    borderRadius: '9999px',
                                    border: 'none',
                                    cursor: 'pointer',
                                    background: enhanceAudio ? '#10b981' : '#cbd5e1',
                                    transition: 'background 180ms ease',
                                    padding: 0,
                                  }}
                                >
                                  <span
                                    style={{
                                      position: 'absolute',
                                      top: '2px',
                                      left: enhanceAudio ? '20px' : '2px',
                                      width: '18px',
                                      height: '18px',
                                      borderRadius: '9999px',
                                      background: '#ffffff',
                                      boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                                      transition: 'left 180ms ease',
                                    }}
                                  />
                                </button>
                              </div>
                            )}

                            {/* Transcribe Button for Audio */}
                            {!isTranscribing && !transcriptionResult && (
                              <button
                                type="button"
                                className="btn-secondary"
                                onClick={handleTranscribeMedia}
                                disabled={isTranscribing || isGenerating}
                                style={{
                                  width: '100%',
                                  padding: '8px 14px',
                                  borderRadius: '10px',
                                  fontWeight: 700,
                                  fontSize: '0.82rem',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '6px',
                                  marginTop: '8px',
                                  background: '#ffffff',
                                  border: '1.5px solid #2563eb',
                                  color: '#2563eb'
                                }}
                              >
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                </svg>
                                <span>Mulai Transkripsi Audio ke Teks</span>
                              </button>
                            )}
                          </div>
                        )}

                            {/* Success Badge for Audio */}
                            {transcriptionResult && !isTranscribing && (
                              <div style={{ marginTop: '10px', padding: '10px 12px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <i className="mdi mdi-check-circle text-emerald-600 text-base" />
                                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#065f46' }}>
                                    Transkripsi Selesai • Lihat Hasil di Panel Kanan ➔
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className="btn-ghost-sm"
                                  style={{ fontSize: '0.72rem', padding: '2px 8px', color: '#d97706' }}
                                  onClick={handleTranscribeMedia}
                                  title="Transkripsi ulang audio"
                                >
                                  Ulangi
                                </button>
                              </div>
                            )}

                        <div className="media-context-input" style={{ marginTop: '12px' }}>
                          <label><strong>Catatan Tambahan untuk Audio (Opsional):</strong></label>
                          <input
                            type="text"
                            value={rawNotesInput && transcriptionResult ? "" : rawNotesInput}
                            onChange={(e) => {
                              if (!transcriptionResult) setRawNotesInput(e.target.value);
                            }}
                            placeholder="Misal: Agenda pembahasan migrasi database dan rilis 3"
                            disabled={!!transcriptionResult}
                          />
                        </div>
                      </div>
                    )}

                    {/* Mode 3: Video */}
                    {generatorMode === "video" && (
                      <div className="input-card mode-panel">
                        <div className="input-card-header">
                          <label><strong>Unggah File Video Rekaman Rapat</strong></label>
                          <span className="input-subhint">Mendukung rekaman dari Microsoft Teams, Zoom, Google Meet, Webex (.mp4, .webm, .mov)</span>
                        </div>

                        <label htmlFor="videoFileInput" className="media-dropzone video-dropzone">
                          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polygon points="23 7 16 12 23 17 23 7" />
                            <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                          </svg>
                          <span className="dropzone-title">Klik atau Seret Rekaman Video Meeting ke Sini</span>
                          <span className="dropzone-hint">Format MP4, WebM, MOV (Maks. 2GB via Gemini Cloud)</span>
                        </label>
                        <input
                          type="file"
                          id="videoFileInput"
                          className="hidden"
                          accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
                          onChange={(e) => handleFileUpload(e, "video")}
                        />

                        {mediaAttachment && mediaAttachment.type === "video" && (
                          <div className="media-preview-box" style={{ marginTop: '12px' }}>
                            <div className="preview-media-info">
                              <span className="preview-icon">🎬</span>
                              <div className="preview-text-col">
                                <strong className="preview-filename">{mediaAttachment.fileName}</strong>
                                <span className="preview-filesize">{(mediaAttachment.fileSize / (1024 * 1024)).toFixed(2)} MB</span>
                              </div>
                              <button type="button" className="btn-ghost-sm" onClick={() => { setMediaAttachment(null); setTranscriptionResult(""); setUploadProgress(null); }}>✕ Hapus</button>
                            </div>

                            {/* Real-time Progress Bar Upload ke Gemini */}
                            {isTranscribing && (
                              <div style={{ marginTop: '12px', padding: '12px 14px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '12px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    <div className="spinner-circle" style={{ width: '14px', height: '14px', borderWidth: '2px' }} />
                                    <strong style={{ fontSize: '0.8rem', color: '#1e40af' }}>
                                      {uploadProgress
                                        ? uploadProgress.phase === "extracting"
                                          ? `Mengekstrak Audio di Browser (${uploadProgress.percent}%)`
                                          : uploadProgress.percent <= 26 && uploadProgress.phase === "uploading"
                                          ? `Mengunggah Video (${uploadProgress.percent}%)`
                                          : `Mengunggah & Transkripsi AI (${uploadProgress.percent}%)`
                                        : 'AI Sedang Mentranskripsi Video...'}
                                    </strong>
                                  </div>
                                  {uploadProgress && (
                                    <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#2563eb' }}>
                                      {uploadProgress.phase === "extracting"
                                        ? 'Ekstraksi Lokal'
                                        : uploadProgress.percent <= 26 && uploadProgress.phase === "uploading"
                                        ? `${uploadProgress.loadedMb.toFixed(1)} / ${uploadProgress.totalMb.toFixed(1)} MB`
                                        : `${uploadProgress.percent}% selesai`}
                                    </span>
                                  )}
                                </div>
                                {/* Animated Progress Bar Track */}
                                <div style={{ width: '100%', height: '8px', background: '#dbeafe', borderRadius: '9999px', overflow: 'hidden' }}>
                                  <div
                                    style={{
                                      width: `${uploadProgress ? uploadProgress.percent : 100}%`,
                                      height: '100%',
                                      background: 'linear-gradient(90deg, #2563eb, #06b6d4, #10b981)',
                                      transition: 'width 250ms ease',
                                      borderRadius: '9999px'
                                    }}
                                  />
                                </div>
                                <span style={{ fontSize: '0.72rem', color: '#1e40af', display: 'block', marginTop: '6px' }}>
                                  {transcriptionProgress || 'Mentranskripsi percakapan audio & visual video rapat...'}
                                </span>
                              </div>
                            )}

                            {/* Audio Enhancement Toggle for Video */}
                            {!isTranscribing && (
                              <div
                                style={{
                                  marginTop: '10px',
                                  padding: '8px 12px',
                                  background: enhanceAudio ? '#f0fdf4' : '#f8fafc',
                                  border: `1px solid ${enhanceAudio ? '#bbf7d0' : '#e2e8f0'}`,
                                  borderRadius: '10px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: '10px',
                                }}
                              >
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0f172a' }}>
                                    Audio Enhancement
                                  </span>
                                  <span style={{ fontSize: '0.7rem', color: '#475569' }}>
                                    Kurangi noise ruangan & perjelas suara pembicara sebelum transkrip
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={enhanceAudio}
                                  aria-label="Aktifkan Audio Enhancement"
                                  onClick={handleToggleEnhanceAudio}
                                  style={{
                                    position: 'relative',
                                    width: '40px',
                                    height: '22px',
                                    flexShrink: 0,
                                    borderRadius: '9999px',
                                    border: 'none',
                                    cursor: 'pointer',
                                    background: enhanceAudio ? '#10b981' : '#cbd5e1',
                                    transition: 'background 180ms ease',
                                    padding: 0,
                                  }}
                                >
                                  <span
                                    style={{
                                      position: 'absolute',
                                      top: '2px',
                                      left: enhanceAudio ? '20px' : '2px',
                                      width: '18px',
                                      height: '18px',
                                      borderRadius: '9999px',
                                      background: '#ffffff',
                                      boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                                      transition: 'left 180ms ease',
                                    }}
                                  />
                                </button>
                              </div>
                            )}

                            {/* Transcribe Button for Video */}
                            {!isTranscribing && !transcriptionResult && (
                              <button
                                type="button"
                                className="btn-primary"
                                onClick={handleTranscribeMedia}
                                disabled={isTranscribing || isGenerating}
                                style={{
                                  width: '100%',
                                  padding: '10px 16px',
                                  borderRadius: '10px',
                                  fontWeight: 700,
                                  fontSize: '0.84rem',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '8px',
                                  marginTop: '10px',
                                  background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                                  boxShadow: '0 2px 8px rgba(37, 99, 235, 0.25)'
                                }}
                              >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                </svg>
                                <span>Mulai Transkripsi Video ke Teks</span>
                              </button>
                            )}
                          </div>
                        )}

                            {/* Success Badge for Video */}
                            {transcriptionResult && !isTranscribing && (
                              <div style={{ marginTop: '12px', padding: '10px 12px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <i className="mdi mdi-check-circle text-emerald-600 text-base" />
                                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#065f46' }}>
                                    Transkripsi Selesai • Tampil di Panel Kanan ➔
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className="btn-ghost-sm"
                                  style={{ fontSize: '0.72rem', padding: '2px 8px', color: '#d97706' }}
                                  onClick={handleTranscribeMedia}
                                  title="Transkripsi ulang video"
                                >
                                  Ulangi
                                </button>
                              </div>
                            )}

                        <div className="media-context-input" style={{ marginTop: '12px' }}>
                          <label><strong>Catatan Tambahan untuk Video (Opsional):</strong></label>
                          <input
                            type="text"
                            value={rawNotesInput && transcriptionResult ? "" : rawNotesInput}
                            onChange={(e) => {
                              if (!transcriptionResult) setRawNotesInput(e.target.value);
                            }}
                            placeholder="Misal: Rapat evaluasi sprint mingguan tim Core Banking"
                            disabled={!!transcriptionResult}
                          />
                        </div>
                      </div>
                    )}

                    {/* Metadata Options */}
                    <div className="generator-settings-row" style={{ marginTop: '16px' }}>
                      <div className="setting-col">
                        <label htmlFor="genMeetingTitle"><strong>Judul Pertemuan (Opsional)</strong></label>
                        <input
                          type="text"
                          id="genMeetingTitle"
                          value={genCustomTitle}
                          onChange={(e) => setGenCustomTitle(e.target.value)}
                          placeholder="Misal: Rapat Koordinasi Peluncuran Fitur Baru Q4 atau Evaluasi Sprint"
                        />
                      </div>
                      <div className="setting-col">
                        <label htmlFor="genMeetingCategory"><strong>Pilih Folder Proyek Tujuan:</strong></label>
                        <select
                          id="genMeetingCategory"
                          className="custom-select custom-select-lg"
                          value={genCategory}
                          onChange={(e) => setGenCategory(e.target.value)}
                        >
                          {folders.length === 0 ? (
                            <option value="Umum">Umum</option>
                          ) : (
                            folders.map(f => (
                              <option key={f.id} value={f.id}>{f.name}</option>
                            ))
                          )}
                        </select>
                      </div>
                    </div>

                    <div className="generator-action-box" style={{ marginTop: '18px' }}>
                      <div className="api-key-status-indicator">
                        <span className={`status-dot ${apiKey ? 'green' : 'yellow'}`} />
                        <span>{apiKey ? 'Gemini API Siap Digunakan' : 'Mode Offline / Template Aktif (Tambahkan API key di Setelan)'}</span>
                      </div>

                      <button
                        className="btn-primary btn-generate"
                        onClick={handleGenerateMeeting}
                        disabled={isGenerating || isTranscribing}
                        style={transcriptionResult ? {
                          background: 'linear-gradient(135deg, #059669, #10b981)',
                          boxShadow: '0 4px 14px rgba(16, 185, 129, 0.3)'
                        } : {}}
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                        <span>
                          {isGenerating
                            ? "Menyusun Dokumen Notulen..."
                            : isTranscribing
                            ? "Sedang Mentranskripsi Media..."
                            : transcriptionResult
                            ? "✨ Langkah 2: Buat Notulen Resmi yang Disarankan"
                            : "Format Menjadi Dokumen Notulen Resmi"}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Right Column: Live Transcription Results & Format Action */}
                  <div className="generator-preview-pane" style={{ display: 'flex', flexDirection: 'column' }}>
                    {/* Header Card */}
                    <div className="preview-card-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ width: '32px', height: '32px', borderRadius: '8px', background: transcriptionResult ? '#ecfdf5' : '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: transcriptionResult ? '#059669' : '#2563eb' }}>
                          <i className={`mdi ${transcriptionResult ? 'mdi-file-document-check-outline' : isTranscribing ? 'mdi-loading mdi-spin' : 'mdi-text-box-search-outline'} text-lg`} />
                        </div>
                        <div>
                          <h3 style={{ fontSize: '0.98rem', fontWeight: 800, color: '#0f172a', margin: 0, lineHeight: 1.2 }}>
                            {transcriptionResult ? "Hasil Transkripsi Percakapan" : isTranscribing ? "Mentranskripsikan Media..." : "Hasil Transkrip Rapat"}
                          </h3>
                          <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                            {transcriptionResult ? "Teks dialog percakapan berhasil diekstrak" : "Transkrip video & suara akan muncul di sini"}
                          </span>
                        </div>
                      </div>

                      {transcriptionResult ? (
                        <span className="badge-format" style={{ background: '#dcfce7', color: '#166534', border: '1px solid #86efac', fontWeight: 700, fontSize: '0.7rem' }}>
                          {transcriptionModel || "Gemini AI"}
                        </span>
                      ) : (
                        <span className="badge-format">Transkrip Otomatis</span>
                      )}
                    </div>

                    {/* STATE A: Menunggu Hasil Transkripsi (Loading bar hanya di card kiri unggah file) */}
                    {isTranscribing && (
                      <div style={{ padding: '28px 18px', background: '#f8fafc', border: '1.5px dashed #cbd5e1', borderRadius: '14px', textAlign: 'center', minHeight: '340px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                        <div className="spinner-circle" style={{ width: '36px', height: '36px', borderWidth: '3px', marginBottom: '14px' }} />
                        <h4 style={{ fontWeight: 800, fontSize: '0.94rem', color: '#1e293b', margin: '0 0 6px 0' }}>
                          AI Sedang Memproses Transkrip...
                        </h4>
                        <p style={{ fontSize: '0.78rem', color: '#64748b', maxWidth: '340px', margin: 0, lineHeight: 1.5 }}>
                          Pantau progres pada kartu di sebelah kiri. Teks dialog percakapan akan otomatis muncul di panel ini setelah selesai.
                        </p>

                        {transcriptionResult && (
                          <div style={{ width: '100%', marginTop: '16px', textAlign: 'left', background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '10px 12px', maxHeight: '180px', overflowY: 'auto', fontSize: '0.76rem', color: '#334155', whiteSpace: 'pre-wrap' }}>
                            <div style={{ fontWeight: 700, color: '#059669', marginBottom: '4px', fontSize: '0.72rem' }}>
                              ✓ Pratinjau Bagian yang Sudah Selesai:
                            </div>
                            {transcriptionResult.slice(-600)}
                          </div>
                        )}
                      </div>
                    )}

                    {/* STATE B: Hasil Transkripsi Muncul di Card Ini */}
                    {!isTranscribing && transcriptionResult && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        {/* Toolbar Aksi Transkrip */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: '#f8fafc', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                          <span style={{ fontSize: '0.75rem', color: '#475569', fontWeight: 600 }}>
                            📊 Estimasi: ~{rawNotesInput.split(/\s+/).filter(Boolean).length} kata
                          </span>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="btn-ghost-sm"
                              onClick={() => {
                                navigator.clipboard.writeText(rawNotesInput);
                                showToast("Transkrip berhasil disalin ke clipboard!");
                              }}
                              style={{ fontSize: '0.72rem', padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                            >
                              <i className="mdi mdi-content-copy text-xs" />
                              <span>Salin Teks</span>
                            </button>
                            <button
                              type="button"
                              className="btn-ghost-sm"
                              onClick={handleTranscribeMedia}
                              style={{ fontSize: '0.72rem', padding: '4px 10px', color: '#d97706', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              title="Transkripsi ulang media"
                            >
                              <i className="mdi mdi-refresh text-xs" />
                              <span>Ulangi</span>
                            </button>
                          </div>
                        </div>

                        {/* Editable Transcript Text Area */}
                        <textarea
                          rows={15}
                          value={rawNotesInput}
                          onChange={(e) => setRawNotesInput(e.target.value)}
                          placeholder="Hasil transkripsi percakapan..."
                          style={{
                            width: '100%',
                            padding: '14px 16px',
                            borderRadius: '12px',
                            border: '1.5px solid #cbd5e1',
                            fontSize: '0.84rem',
                            lineHeight: '1.6',
                            fontFamily: 'inherit',
                            background: '#ffffff',
                            color: '#0f172a',
                            resize: 'vertical',
                            minHeight: '320px',
                            maxHeight: '520px',
                            boxShadow: 'inset 0 1px 3px rgba(0,0,0,0.02)'
                          }}
                        />

                        {/* Step 2 CTA Banner */}
                        <div style={{ padding: '14px 16px', background: 'linear-gradient(135deg, #f0fdf4, #ecfdf5)', border: '1.5px solid #a7f3d0', borderRadius: '12px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                            <i className="mdi mdi-check-decagram text-emerald-600 text-lg" />
                            <strong style={{ fontSize: '0.84rem', color: '#065f46' }}>Transkripsi Siap Diformulasikan</strong>
                          </div>
                          <p style={{ fontSize: '0.74rem', color: '#047857', margin: '0 0 10px 0', lineHeight: 1.4 }}>
                            Tinjau teks percakapan di atas. Klik tombol di bawah untuk menyusun dokumen notulen rapat resmi korporat lengkap (Agenda, Keputusan, Memo PIC, &amp; Action Items).
                          </p>
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={handleGenerateMeeting}
                            disabled={isGenerating}
                            style={{
                              width: '100%',
                              padding: '10px 16px',
                              borderRadius: '10px',
                              fontWeight: 800,
                              fontSize: '0.86rem',
                              background: 'linear-gradient(135deg, #059669, #10b981)',
                              boxShadow: '0 3px 10px rgba(16, 185, 129, 0.3)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '8px'
                            }}
                          >
                            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                            </svg>
                            <span>{isGenerating ? "Menyusun Notulen Resmi..." : "✨ Buat Notulen Resmi yang Disarankan"}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* STATE C: Belum Ada Transkripsi (Idle State) */}
                    {!isTranscribing && !transcriptionResult && (
                      <div>
                        <div style={{ padding: '26px 18px', background: '#f8fafc', border: '1.5px dashed #cbd5e1', borderRadius: '14px', textAlign: 'center', marginBottom: '18px' }}>
                          <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: '#e0e7ff', color: '#3730a3', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px auto' }}>
                            <i className="mdi mdi-text-box-search-outline text-2xl" />
                          </div>
                          <h4 style={{ fontWeight: 800, fontSize: '0.92rem', color: '#1e293b', margin: '0 0 6px 0' }}>
                            Transkrip Percakapan Akan Muncul di Sini
                          </h4>
                          <p style={{ fontSize: '0.78rem', color: '#64748b', margin: 0, lineHeight: 1.4, maxWidth: '320px', marginLeft: 'auto', marginRight: 'auto' }}>
                            Unggah video rapat atau voice note di kolom kiri, lalu klik <strong>&quot;Mulai Transkripsi&quot;</strong> untuk melihat seluruh transkrip percakapan di card ini.
                          </p>
                        </div>

                        <div className="preview-card-header" style={{ marginBottom: '10px' }}>
                          <h4 style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', margin: 0 }}>Notulen yang Dihasilkan Meliputi:</h4>
                        </div>

                        <div className="format-checklist" style={{ opacity: 0.85 }}>
                          <div className="check-item">
                            <span className="check-icon">✓</span>
                            <div>
                              <strong>Tabel Identitas Rapat Lengkap</strong>
                              <p>Judul, Folder Proyek, Hari/Tanggal, Jam, Tempat, Pimpinan, &amp; Peserta.</p>
                            </div>
                          </div>
                          <div className="check-item">
                            <span className="check-icon">✓</span>
                            <div>
                              <strong>Agenda &amp; Keputusan Rapat</strong>
                              <p>Poin bahasan utama dan kesepakatan target (SLA).</p>
                            </div>
                          </div>
                          <div className="check-item">
                            <span className="check-icon">✓</span>
                            <div>
                              <strong>Memo Dinamika &amp; Action Items</strong>
                              <p>Daftar tugas terstruktur per unit kerja lengkap dengan target tenggat waktu.</p>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Overlay saat generate notulen */}
                    {isGenerating && (
                      <div className="gen-loading-overlay" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '24px', textAlign: 'center' }}>
                        <div className="spinner-circle" />
                        <p className="loading-status-text" style={{ marginTop: '14px', marginBottom: '4px' }}>
                          {generationProgress || "Gemini sedang menyusun notulen resmi..."}
                        </p>
                        <span className="loading-subtext" style={{ marginTop: '4px' }}>
                          {streamingSectionLabel || "Mengekstrak keputusan teknis dan daftar action items ber-deadline"}
                        </span>
                        {streamingRawText && (
                          <pre
                            style={{
                              marginTop: '12px',
                              width: '100%',
                              maxWidth: '520px',
                              maxHeight: '140px',
                              overflowY: 'auto',
                              textAlign: 'left',
                              fontSize: '0.72rem',
                              lineHeight: 1.45,
                              background: 'rgba(15, 23, 42, 0.05)',
                              border: '1px solid rgba(15, 23, 42, 0.1)',
                              borderRadius: '8px',
                              padding: '10px 12px',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              color: '#334155',
                            }}
                          >
                            {streamingRawText.slice(-700)}
                          </pre>
                        )}
                        <button
                          type="button"
                          onClick={handleCancelGenerate}
                          style={{
                            marginTop: '14px',
                            padding: '6px 16px',
                            borderRadius: '999px',
                            border: '1px solid rgba(220, 38, 38, 0.35)',
                            background: '#fff',
                            color: '#b91c1c',
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Batal
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* VIEW 5: SETELAN & MANAJEMEN DATA */}
            {activeTab === "settings" && (
              <section className="view-panel active">
                <div className="panel-header-bar">
                  <div>
                    <span className="greeting-time">Konfigurasi</span>
                    <h2 className="panel-title">Setelan Aplikasi & Privasi</h2>
                  </div>
                </div>

                <div className="settings-grid">
                  {/* Multi-Provider AI Key (ChatGPT, Claude, Grok, Gemini) */}
                  <div className="settings-card">
                    <div className="settings-card-icon">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                      </svg>
                    </div>
                    <div className="settings-card-content">
                      <h3>AI Provider &amp; API Key</h3>
                      <p>Mendukung <strong>OpenAI (ChatGPT), Anthropic (Claude), xAI (Grok), dan Google (Gemini)</strong>. Sistem otomatis mendeteksi provider dan menggunakan model terbaik sesuai tier langganan akun Anda.</p>

                      {/* Provider Badges Showcase */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(110px, 100%), 1fr))', gap: '8px', margin: '12px 0' }}>
                        <div style={{ padding: '8px 10px', borderRadius: '12px', border: tempApiKey.startsWith('sk-') && !tempApiKey.startsWith('sk-ant-') ? '1.5px solid #10b981' : '1px solid #e2e8f0', background: tempApiKey.startsWith('sk-') && !tempApiKey.startsWith('sk-ant-') ? '#f0fdf4' : '#ffffff', textAlign: 'center' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.8rem', color: '#0f172a' }}>ChatGPT</div>
                          <span style={{ fontSize: '0.68rem', color: '#94a3b8' }}>sk-...</span>
                        </div>
                        <div style={{ padding: '8px 10px', borderRadius: '12px', border: tempApiKey.startsWith('sk-ant-') ? '1.5px solid #f59e0b' : '1px solid #e2e8f0', background: tempApiKey.startsWith('sk-ant-') ? '#fffbeb' : '#ffffff', textAlign: 'center' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.8rem', color: '#0f172a' }}>Claude</div>
                          <span style={{ fontSize: '0.68rem', color: '#94a3b8' }}>sk-ant-...</span>
                        </div>
                        <div style={{ padding: '8px 10px', borderRadius: '12px', border: tempApiKey.startsWith('xai-') ? '1.5px solid #a855f7' : '1px solid #e2e8f0', background: tempApiKey.startsWith('xai-') ? '#faf5ff' : '#ffffff', textAlign: 'center' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.8rem', color: '#0f172a' }}>xAI Grok</div>
                          <span style={{ fontSize: '0.68rem', color: '#94a3b8' }}>xai-...</span>
                        </div>
                        <div style={{ padding: '8px 10px', borderRadius: '12px', border: tempApiKey.startsWith('AIza') || (!tempApiKey.startsWith('sk-') && !tempApiKey.startsWith('xai-') && tempApiKey.length > 5) ? '1.5px solid #3b82f6' : '1px solid #e2e8f0', background: tempApiKey.startsWith('AIza') || (!tempApiKey.startsWith('sk-') && !tempApiKey.startsWith('xai-') && tempApiKey.length > 5) ? '#eff6ff' : '#ffffff', textAlign: 'center' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.8rem', color: '#0f172a' }}>Gemini</div>
                          <span style={{ fontSize: '0.68rem', color: '#94a3b8' }}>AIzaSy...</span>
                        </div>
                      </div>

                      <div className="api-key-input-group">
                        <input
                          type={showApiKey ? "text" : "password"}
                          value={tempApiKey}
                          onChange={(e) => setTempApiKey(e.target.value)}
                          placeholder="Tempel API Key (sk-..., sk-ant-..., xai-..., atau AIzaSy...)"
                        />
                        <button
                          className="btn-secondary btn-sm"
                          onClick={() => setShowApiKey(!showApiKey)}
                        >
                          {showApiKey ? "Sembunyikan" : "Tampilkan"}
                        </button>
                        <button
                          className="btn-primary btn-sm"
                          onClick={() => {
                            const trimmed = tempApiKey.trim();
                            setApiKey(trimmed);
                            localStorage.setItem(STORAGE_KEY_API_KEY, trimmed);
                            localStorage.setItem("monev_api_key", trimmed);
                            showToast(`API Key ${getProviderInfo(trimmed).full} berhasil disimpan!`);
                          }}
                        >
                          Simpan Key
                        </button>
                      </div>

                      {tempApiKey.trim() && (
                        <div style={{ marginTop: '10px', padding: '8px 12px', background: 'rgba(255, 255, 255, 0.8)', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.78rem', color: '#334155' }}>
                          Terdeteksi: <strong>{getProviderInfo(tempApiKey).full}</strong> &middot; Model Otomatis: <strong>{getProviderInfo(tempApiKey).model}</strong>
                        </div>
                      )}

                      <div className="key-hint" style={{ marginTop: '8px', fontSize: '0.75rem', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        <span style={{ color: '#64748b' }}>Dapatkan key di:</span>
                        <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer" style={{ color: '#059669', fontWeight: 600 }}>OpenAI ↗</a>
                        <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer" style={{ color: '#d97706', fontWeight: 600 }}>Claude ↗</a>
                        <a href="https://console.x.ai/" target="_blank" rel="noopener noreferrer" style={{ color: '#9333ea', fontWeight: 600 }}>Grok ↗</a>
                        <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer" style={{ color: '#2563eb', fontWeight: 600 }}>Gemini ↗</a>
                      </div>
                    </div>
                  </div>

                  {/* Auto-Tier Model Info (No manual select needed) */}
                  <div className="settings-card">
                    <div className="settings-card-icon">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="10" />
                        <polygon points="10 8 16 12 10 16 10 8" />
                      </svg>
                    </div>
                    <div className="settings-card-content">
                      <h3>Model AI Otomatis (Auto-Tier)</h3>
                      <p>Anda <strong>tidak perlu memilih opsi model secara manual</strong>. GenNotulis secara cerdas memilih model terbaik sesuai dengan paket langganan dan kuota akun Anda:</p>
                      
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: '8px', marginTop: '10px' }}>
                        <div style={{ padding: '10px 12px', background: 'rgba(255, 255, 255, 0.7)', borderRadius: '12px', border: '1px solid #e2e8f0', fontSize: '0.78rem' }}>
                          <strong style={{ color: '#059669', display: 'block' }}>OpenAI ChatGPT</strong>
                          <span style={{ color: '#64748b' }}>GPT-4o &rarr; fallback GPT-4o Mini</span>
                        </div>
                        <div style={{ padding: '10px 12px', background: 'rgba(255, 255, 255, 0.7)', borderRadius: '12px', border: '1px solid #e2e8f0', fontSize: '0.78rem' }}>
                          <strong style={{ color: '#d97706', display: 'block' }}>Anthropic Claude</strong>
                          <span style={{ color: '#64748b' }}>Claude 3.5 Sonnet &rarr; fallback Haiku</span>
                        </div>
                        <div style={{ padding: '10px 12px', background: 'rgba(255, 255, 255, 0.7)', borderRadius: '12px', border: '1px solid #e2e8f0', fontSize: '0.78rem' }}>
                          <strong style={{ color: '#9333ea', display: 'block' }}>xAI Grok</strong>
                          <span style={{ color: '#64748b' }}>Grok-2 &rarr; fallback Grok-beta</span>
                        </div>
                        <div style={{ padding: '10px 12px', background: 'rgba(255, 255, 255, 0.7)', borderRadius: '12px', border: '1px solid #e2e8f0', fontSize: '0.78rem' }}>
                          <strong style={{ color: '#2563eb', display: 'block' }}>Google Gemini</strong>
                          <span style={{ color: '#64748b' }}>Gemini 2.5 Flash &rarr; fallback 1.5 Flash</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Corporate Branding & Logo Settings */}
                  <div className="settings-card">
                    <div className="settings-card-icon">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="2" y="7" width="20" height="14" rx="2" ry="2" />
                        <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
                      </svg>
                    </div>
                    <div className="settings-card-content">
                      <h3>Identitas Kop Surat &amp; Logo Korporat</h3>
                      <p>Kustomisasi logo dan nama perusahaan untuk format resmi Notulen Rapat Anda. Mendukung semua jenis industri tempat magang—baik korporasi swasta, startup teknologi, agensi kreatif, perbankan, BUMN, instansi publik, atau opsi dokumen polos tanpa logo.</p>

                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', marginTop: '12px' }}>
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          onClick={() => setIsLogoModalOpen(true)}
                        >
                          <i className="mdi mdi-image-edit-outline" />
                          <span>{corpLogo ? "Kelola Logo Terpasang" : "Atur Logo & Kop Surat"}</span>
                        </button>

                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => handleToggleShowLogo(!showCorpLogo)}
                        >
                          {showCorpLogo ? "Ganti ke Mode Tanpa Logo" : "Aktifkan Logo / Kop Surat"}
                        </button>
                      </div>

                      <div style={{ marginTop: '12px', padding: '10px 14px', background: 'rgba(255, 255, 255, 0.7)', borderRadius: '12px', border: '1px solid rgba(226, 232, 240, 0.8)', fontSize: '0.8rem', color: '#475569', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px' }}>
                        <span style={{ fontWeight: 700, color: '#0f172a' }}>Status Kop Surat:</span>
                        {showCorpLogo ? (
                          corpLogo ? (
                            <span style={{ color: '#059669', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              ✓ Logo Gambar Terpasang ({corpName || "Nama Default"})
                            </span>
                          ) : (
                            <span style={{ color: '#2563eb', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              Teks Kop: &quot;{corpName || "NAMA PERUSAHAAN / INSTANSI"}&quot;
                            </span>
                          )
                        ) : (
                          <span style={{ color: '#64748b' }}>
                            Format Polos Tanpa Logo
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Backup & Clear Data */}
                  <div className="settings-card">
                    <div className="settings-card-icon">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                        <polyline points="17 21 17 13 7 13 7 21" />
                        <polyline points="7 3 7 8 15 8" />
                      </svg>
                    </div>
                    <div className="settings-card-content">
                      <h3>Cadangkan &amp; Reset Data</h3>
                      <p>Seluruh notulensi, folder proyek, dan status action items tersimpan di browser Anda. Anda dapat mengunduh cadangan JSON atau mengimpornya kembali untuk melanjutkan sesi sebelumnya.</p>

                      {needsBackup && meetings.length > 0 ? (
                        <div style={{ marginTop: '8px', padding: '8px 12px', borderRadius: '10px', background: '#fffbeb', border: '1px solid #fde68a', fontSize: '0.78rem', color: '#b45309', fontWeight: 600 }}>
                          ⚠️ Ada perubahan notulen baru yang belum dicadangkan ke file JSON.
                        </div>
                      ) : lastBackupAt ? (
                        <div style={{ marginTop: '8px', fontSize: '0.75rem', color: '#059669', fontWeight: 600 }}>
                          ✓ Terakhir dicadangkan: {new Date(lastBackupAt).toLocaleString("id-ID")}
                        </div>
                      ) : null}

                      <div className="backup-action-row" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '12px' }}>
                        <button className="btn-secondary btn-sm" onClick={handleExportAllJson}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                          </svg>
                          <span>Unduh Cadangan JSON</span>
                        </button>

                        <button className="btn-secondary btn-sm" onClick={handleTriggerImportJson}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="17 8 12 3 7 8" />
                            <line x1="12" y1="3" x2="12" y2="15" />
                          </svg>
                          <span>Impor Cadangan JSON</span>
                        </button>

                        <button
                          className="btn-danger-ghost btn-sm"
                          onClick={() => {
                            setConfirmDialog({
                              open: true,
                              title: "Reset Semua Data GenNotulis?",
                              message: "Seluruh data rapat dan folder akan dihapus dari LocalStorage browser. Tindakan ini tidak dapat dibatalkan.",
                              onConfirm: () => {
                                saveMeetings([]);
                                saveFolders([]);
                                setCurrentMeetingId(null);
                                showToast("Data berhasil direset menjadi kosongan");
                                setConfirmDialog(prev => ({ ...prev, open: false }));
                              }
                            });
                          }}
                        >
                          Reset Semua Data
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            )}
          </div>
        </main>
      </div>

      {/* Minimalist Floating Footer matching GenMagang */}
      {/* Minimalist Floating Footer matching GenMagang */}
      <footer className="relative z-10 print:hidden border-t border-slate-200/60 bg-white/85 md:bg-white/55 md:backdrop-blur-md py-4 sm:py-5 text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-4 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1">
            <div className="w-5 h-5 rounded-md bg-blue-600 text-white flex items-center justify-center font-bold text-[10px] shrink-0">
              <i className="mdi mdi-school" />
            </div>
            <span className="font-semibold text-slate-700">GenNotulis</span>
            <span className="text-slate-300" aria-hidden="true">&middot;</span>
            <span className="text-slate-400">Ekosistem GenMagang</span>
          </div>
          <div className="flex flex-wrap items-center justify-center sm:justify-end gap-x-4 gap-y-1.5 text-slate-600 font-medium">
            <Link href="/" className="hover:text-blue-600 transition-colors">Beranda</Link>
            <Link href="/monev" className="hover:text-blue-600 transition-colors">GenMonev</Link>
            <a
              href="https://maganghub.kemnaker.go.id"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-blue-600 transition-colors inline-flex items-center gap-0.5"
            >
              <span>MagangHub</span>
              <i className="mdi mdi-arrow-top-right text-xs" />
            </a>
          </div>
        </div>
      </footer>

      {/* --- MODAL 1: TAMBAH / EDIT FOLDER --- */}
      <ModalDialog
        open={isFolderModalOpen}
        onClose={() => setIsFolderModalOpen(false)}
        labelledBy="folderModalTitle"
      >
        <div className="modal-folder-box">
          <div className="modal-folder-header">
            <h3 id="folderModalTitle">{folderModalMode === "add" ? "Tambah Folder Proyek Baru" : "Ganti Nama Folder"}</h3>
            <button
              type="button"
              className="btn-ghost-sm"
              aria-label="Tutup dialog"
              onClick={() => setIsFolderModalOpen(false)}
            >
              ✕
            </button>
          </div>

          <form onSubmit={handleSaveFolder} className="modal-folder-form">
            <div className="form-group">
              <label htmlFor="folderNameInput">Nama Folder / Modul Proyek:</label>
              <input
                id="folderNameInput"
                type="text"
                value={folderNameInput}
                onChange={(e) => setFolderNameInput(e.target.value)}
                placeholder="Misal: Mobile Banking, Enterprise Data, Security"
                required
                autoFocus
                data-autofocus
              />
            </div>

            <div className="form-group">
              <label>Pilih Warna Tab Folder:</label>
              <div className="color-picker-grid">
                {[
                  { val: "grad-sage", title: "Sage Green" },
                  { val: "grad-purple", title: "Lavender Purple" },
                  { val: "grad-amber", title: "Warm Amber" },
                  { val: "grad-clay", title: "Rose Clay" },
                  { val: "grad-blue", title: "Sky Blue" },
                  { val: "grad-teal", title: "Mint Teal" },
                  { val: "grad-coral", title: "Warm Coral" },
                ].map(c => (
                  <label key={c.val} className="color-option">
                    <input
                      type="radio"
                      name="folderGradient"
                      value={c.val}
                      checked={folderGradientInput === c.val}
                      onChange={(e) => setFolderGradientInput(e.target.value)}
                    />
                    <span className={`color-preview ${c.val}`} title={c.title} />
                  </label>
                ))}
              </div>
            </div>

            <div className="modal-folder-actions">
              <button type="button" className="btn-secondary btn-sm" onClick={() => setIsFolderModalOpen(false)}>Batal</button>
              <button type="submit" className="btn-primary btn-sm">Simpan Folder</button>
            </div>
          </form>
        </div>
      </ModalDialog>

      {/* --- MODAL 2: KONFIRMASI HAPUS MODERN --- */}
      <ModalDialog
        open={confirmDialog.open}
        onClose={() => setConfirmDialog(prev => ({ ...prev, open: false }))}
        labelledBy="confirmDialogTitle"
      >
        <div className="modal-confirm-box">
          <div className="confirm-icon-wrap">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <line x1="10" y1="11" x2="10" y2="17" />
              <line x1="14" y1="11" x2="14" y2="17" />
            </svg>
          </div>
          <div className="confirm-body">
            <h3 id="confirmDialogTitle">{confirmDialog.title}</h3>
            <p>{confirmDialog.message}</p>
          </div>
          <div className="confirm-actions">
            <button
              type="button"
              className="btn-secondary btn-sm"
              autoFocus
              data-autofocus
              onClick={() => setConfirmDialog(prev => ({ ...prev, open: false }))}
            >
              Batal
            </button>
            <button type="button" className="btn-danger btn-sm" onClick={confirmDialog.onConfirm}>Ya, Lanjutkan</button>
          </div>
        </div>
      </ModalDialog>

      {/* --- MODAL 3: QUICK SEARCH (COMMAND + K) --- */}
      <ModalDialog
        open={isQuickSearchOpen}
        onClose={() => setIsQuickSearchOpen(false)}
        ariaLabel="Cari notulensi rapat"
      >
        <div className="modal-search-box">
          <div className="modal-input-row">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              value={quickSearchQuery}
              onChange={(e) => setQuickSearchQuery(e.target.value)}
              placeholder="Cari apa saja di semua notulensi rapat..."
              autoFocus
              data-autofocus
            />
            <kbd className="kbd-pill-sm">ESC</kbd>
            <button
              type="button"
              className="btn-ghost-sm"
              aria-label="Tutup pencarian"
              onClick={() => setIsQuickSearchOpen(false)}
            >
              ✕
            </button>
          </div>

          <div className="modal-results-list">
            {quickSearchQuery.trim() ? (
              quickSearchResults.length > 0 ? (
                quickSearchResults.map(m => (
                  <div
                    key={m.id}
                    className="search-hit-item"
                    onClick={() => {
                      handleOpenMeetingDetail(m.id);
                      setIsQuickSearchOpen(false);
                    }}
                    style={{ padding: '10px 14px', borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span className="badge-tag badge-project" style={{ fontSize: '0.65rem' }}>{m.category}</span>
                      <strong style={{ fontSize: '0.88rem' }}>{m.title.split('\n')[0]}</strong>
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>
                      {m.date} • {m.location}
                    </div>
                  </div>
                ))
              ) : (
                <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', fontSize: '0.88rem' }}>
                  Tidak ditemukan notulensi yang cocok dengan kata kunci &quot;{quickSearchQuery}&quot;
                </div>
              )
            ) : (
              <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', fontSize: '0.88rem' }}>
                Ketik kata kunci untuk mencari notulensi rapat berdasarkan judul, agenda, atau keputusan...
              </div>
            )}
          </div>
        </div>
      </ModalDialog>

      {/* --- MODAL 4: KOP SURAT & LOGO KORPORAT --- */}
      <ModalDialog
        open={isLogoModalOpen}
        onClose={() => setIsLogoModalOpen(false)}
        labelledBy="logoModalTitle"
      >
        <div className="modal-folder-box">
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', marginBottom: '16px', paddingBottom: '12px', borderBottom: '1px solid #f1f5f9' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
              <div style={{ width: '36px', height: '36px', flexShrink: 0, borderRadius: '10px', background: '#eff6ff', color: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <i className="mdi mdi-domain text-xl" />
              </div>
              <div style={{ minWidth: 0 }}>
                <h3 id="logoModalTitle" style={{ fontSize: '1.05rem', fontWeight: 800, color: '#0f172a', margin: 0 }}>Identitas &amp; Logo Korporat</h3>
                <p style={{ fontSize: '0.75rem', color: '#64748b', margin: 0 }}>Atur kop surat notulen untuk segala jenis perusahaan atau industri tempat magang Anda</p>
              </div>
            </div>
            <button
              type="button"
              className="btn-ghost-sm"
              aria-label="Tutup dialog"
              onClick={() => setIsLogoModalOpen(false)}
              style={{ cursor: 'pointer', border: 'none', background: 'transparent', fontSize: '1.2rem', color: '#94a3b8', flexShrink: 0 }}
            >
              ✕
            </button>
          </div>

          {/* Mode: Tampilkan Logo vs Tanpa Logo */}
          <div style={{ marginBottom: '18px', padding: '12px', background: '#f8fafc', borderRadius: '16px', border: '1px solid #e2e8f0' }}>
            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', cursor: 'pointer' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                <i className={`mdi ${showCorpLogo ? "mdi-eye-check-outline text-emerald-600" : "mdi-eye-off-outline text-slate-400"} text-xl`} />
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: '0.85rem', color: '#0f172a', display: 'block' }}>
                    {showCorpLogo ? "Tampilkan Logo / Kop Surat" : "Mode Tanpa Logo (Dokumen Polos)"}
                  </strong>
                  <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                    {showCorpLogo ? "Kop surat akan dicetak di bagian atas notulen resmi" : "Dokumen bersih tanpa gambar logo atau kop perusahaan"}
                  </span>
                </div>
              </div>
              <input
                type="checkbox"
                checked={showCorpLogo}
                onChange={(e) => handleToggleShowLogo(e.target.checked)}
                style={{ width: '18px', height: '18px', cursor: 'pointer', flexShrink: 0 }}
              />
            </label>
          </div>

          {showCorpLogo && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Logo Upload & Preview Box */}
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: '6px' }}>
                  Logo Perusahaan / Instansi:
                </label>

                {corpLogo ? (
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '14px', padding: '12px', background: '#ffffff', border: '1.5px dashed #cbd5e1', borderRadius: '14px' }}>
                    <div style={{ padding: '6px', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0', minWidth: '90px', height: '50px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <img src={corpLogo} alt="Logo" style={{ maxHeight: '42px', maxWidth: '85px', objectFit: 'contain' }} />
                    </div>
                    <div style={{ flex: 1, display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                      <label className="btn-secondary btn-sm" style={{ cursor: 'pointer', margin: 0 }}>
                        <span>Ganti Logo</span>
                        <input type="file" accept="image/*" onChange={handleLogoUpload} style={{ display: 'none' }} />
                      </label>
                      <button type="button" className="btn-danger-ghost btn-sm" onClick={handleRemoveLogo}>
                        Hapus
                      </button>
                    </div>
                  </div>
                ) : (
                  <label style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '6px', padding: '18px', background: '#ffffff', border: '1.5px dashed #cbd5e1', borderRadius: '14px', cursor: 'pointer', transition: 'all 150ms', textAlign: 'center' }}>
                    <i className="mdi mdi-cloud-upload-outline text-2xl text-blue-600" />
                    <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1e293b' }}>Klik untuk Unggah Logo</span>
                    <span style={{ fontSize: '0.7rem', color: '#64748b' }}>Format PNG, JPG, SVG, atau WebP (Maks. 2MB)</span>
                    <input type="file" accept="image/*" onChange={handleLogoUpload} style={{ display: 'none' }} />
                  </label>
                )}
              </div>

              {/* Nama Perusahaan */}
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: '4px' }}>
                  Nama Perusahaan / Organisasi (Alternatif Teks):
                </label>
                <input
                  type="text"
                  value={corpName}
                  onChange={(e) => handleSaveCorpDetails(e.target.value, corpTagline)}
                  placeholder="Misal: PT Astra International, Telkom, Kementerian, Startup..."
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem' }}
                />
                <span style={{ fontSize: '0.7rem', color: '#94a3b8', marginTop: '2px', display: 'block' }}>
                  Ditampilkan jika logo gambar belum diunggah.
                </span>
              </div>

              {/* Tagline Kop Surat */}
              <div>
                <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: '4px' }}>
                  Sub-judul / Tagline Kop Dokumen:
                </label>
                <input
                  type="text"
                  value={corpTagline}
                  onChange={(e) => handleSaveCorpDetails(corpName, e.target.value)}
                  placeholder="Misal: Corporate Meeting Minutes, Risalah Rapat Direksi..."
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '0.9rem' }}
                />
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '20px', paddingTop: '14px', borderTop: '1px solid #f1f5f9' }}>
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={() => setIsLogoModalOpen(false)}
              style={{ padding: '8px 22px', borderRadius: '9999px', fontWeight: 700 }}
            >
              Selesai &amp; Terapkan
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* Toast Hub */}
      {toastMessage && (
        <div className="toast-hub" style={{ display: 'flex', zIndex: 10000 }}>
          <div className="toast-message show" style={{ animation: 'fadeToastIn 200ms ease' }}>
            <span>{toastMessage}</span>
          </div>
        </div>
      )}
    </div>
  );
}
