(function () {
  "use strict";

  const {
    STORAGE_KEYS,
    DEFAULT_SETTINGS,
    DEFAULT_STATE,
    sanitizeSettings,
    sanitizeState,
    computeScheduleStatus,
    normalizeTargetUrl,
  } = window.GenMonevShared;

  const els = {
    enabledToggle: document.getElementById("enabledToggle"),
    statusBadge: document.getElementById("statusBadge"),
    todayStateText: document.getElementById("todayStateText"),
    nextScheduleText: document.getElementById("nextScheduleText"),
    lastOpenedText: document.getElementById("lastOpenedText"),
    openNowBtn: document.getElementById("openNowBtn"),
    skipTodayBtn: document.getElementById("skipTodayBtn"),
    resetTodayBtn: document.getElementById("resetTodayBtn"),
    triggerTimeInput: document.getElementById("triggerTimeInput"),
    timezoneSelect: document.getElementById("timezoneSelect"),
    targetUrlInput: document.getElementById("targetUrlInput"),
    resetUrlBtn: document.getElementById("resetUrlBtn"),
    notificationsToggle: document.getElementById("notificationsToggle"),
    saveFeedback: document.getElementById("saveFeedback"),
  };

  let currentSettings = { ...DEFAULT_SETTINGS };
  let currentState = { ...DEFAULT_STATE };
  let feedbackTimer = null;

  function showFeedback(text, isSuccess) {
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
    }
    els.saveFeedback.textContent = text;
    els.saveFeedback.classList.toggle("feedback-saved", Boolean(isSuccess));
    if (isSuccess) {
      feedbackTimer = setTimeout(() => {
        els.saveFeedback.textContent =
          "Fokus ke tab yang sudah terbuka (tanpa duplikat)";
        els.saveFeedback.classList.remove("feedback-saved");
      }, 2200);
    }
  }

  function formatLastOpened(state, timezone) {
    if (!state.lastOpenedAt) {
      return "Belum pernah";
    }
    try {
      const dt = new Date(state.lastOpenedAt);
      const options = {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      };
      if (timezone === "Asia/Jakarta") {
        options.timeZone = "Asia/Jakarta";
      }
      const formatted = new Intl.DateTimeFormat("id-ID", options).format(dt);
      return timezone === "Asia/Jakarta" ? `${formatted} WIB` : formatted;
    } catch {
      return state.lastOpenedDate || "Pernah dibuka";
    }
  }

  function render() {
    const status = computeScheduleStatus(currentSettings, currentState, new Date());

    els.enabledToggle.checked = status.settings.enabled;
    els.triggerTimeInput.value = status.settings.triggerTime;
    els.timezoneSelect.value = status.settings.timezone;
    els.targetUrlInput.value = status.settings.targetUrl;
    els.notificationsToggle.checked = status.settings.notificationsEnabled;

    if (!status.settings.enabled) {
      els.statusBadge.textContent = "Nonaktif";
      els.statusBadge.className = "badge badge-off";
      els.todayStateText.textContent = "Pengingat dijeda";
    } else if (status.skippedToday) {
      els.statusBadge.textContent = "Skip Hari Ini";
      els.statusBadge.className = "badge badge-skip";
      els.todayStateText.textContent = "Dilewati untuk hari ini";
    } else if (status.openedToday) {
      els.statusBadge.textContent = "Sudah Dibuka";
      els.statusBadge.className = "badge badge-active";
      els.todayStateText.textContent = "Selesai hari ini";
    } else if (!status.todayIsWeekday) {
      els.statusBadge.textContent = "Akhir Pekan";
      els.statusBadge.className = "badge badge-off";
      els.todayStateText.textContent = "Libur Sabtu–Minggu";
    } else {
      els.statusBadge.textContent = "Aktif";
      els.statusBadge.className = "badge badge-active";
      els.todayStateText.textContent = `Menunggu ${status.settings.triggerTime}`;
    }

    els.nextScheduleText.textContent = status.nextLabel;
    els.lastOpenedText.textContent = formatLastOpened(
      status.state,
      status.settings.timezone
    );

    els.skipTodayBtn.textContent = status.skippedToday ? "Batal Skip" : "Skip Hari Ini";
    els.skipTodayBtn.disabled =
      !status.settings.enabled || !status.todayIsWeekday || status.openedToday;

    els.resetTodayBtn.classList.toggle("hidden", !status.openedToday);
  }

  async function persistSettings(partial, feedbackMessage) {
    currentSettings = sanitizeSettings({ ...currentSettings, ...partial });
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: currentSettings });
    await chrome.runtime.sendMessage({ type: "RESYNC_SCHEDULE" }).catch(() => null);
    render();
    if (feedbackMessage) {
      showFeedback(feedbackMessage, true);
    }
  }

  async function persistState(partial, feedbackMessage) {
    currentState = sanitizeState({ ...currentState, ...partial });
    await chrome.storage.local.set({ [STORAGE_KEYS.STATE]: currentState });
    await chrome.runtime.sendMessage({ type: "RESYNC_SCHEDULE" }).catch(() => null);
    render();
    if (feedbackMessage) {
      showFeedback(feedbackMessage, true);
    }
  }

  async function init() {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.STATE,
    ]);
    currentSettings = sanitizeSettings(stored[STORAGE_KEYS.SETTINGS] || DEFAULT_SETTINGS);
    currentState = sanitizeState(stored[STORAGE_KEYS.STATE] || DEFAULT_STATE);
    render();

    els.enabledToggle.addEventListener("change", () => {
      persistSettings(
        { enabled: els.enabledToggle.checked },
        els.enabledToggle.checked ? "Auto-open diaktifkan" : "Auto-open dijeda"
      );
    });

    els.triggerTimeInput.addEventListener("change", () => {
      persistSettings(
        { triggerTime: els.triggerTimeInput.value },
        "Jam trigger diperbarui"
      );
    });

    els.timezoneSelect.addEventListener("change", () => {
      persistSettings(
        { timezone: els.timezoneSelect.value },
        "Zona waktu diperbarui"
      );
    });

    els.targetUrlInput.addEventListener("change", () => {
      const normalized = normalizeTargetUrl(els.targetUrlInput.value);
      els.targetUrlInput.value = normalized;
      persistSettings({ targetUrl: normalized }, "URL target disimpan");
    });

    els.resetUrlBtn.addEventListener("click", () => {
      els.targetUrlInput.value = DEFAULT_SETTINGS.targetUrl;
      persistSettings(
        { targetUrl: DEFAULT_SETTINGS.targetUrl },
        "URL dikembalikan ke default"
      );
    });

    els.notificationsToggle.addEventListener("change", () => {
      persistSettings(
        { notificationsEnabled: els.notificationsToggle.checked },
        "Pengaturan notifikasi disimpan"
      );
    });

    els.skipTodayBtn.addEventListener("click", () => {
      const status = computeScheduleStatus(currentSettings, currentState, new Date());
      const nextSkipped = status.skippedToday ? null : status.nowParts.dateKey;
      persistState(
        { skippedDate: nextSkipped },
        nextSkipped ? "Hari ini di-skip" : "Skip hari ini dibatalkan"
      );
    });

    els.resetTodayBtn.addEventListener("click", () => {
      persistState(
        { lastOpenedDate: null, lastTriggerReason: null },
        "Status hari ini di-reset"
      );
    });

    els.openNowBtn.addEventListener("click", async () => {
      els.openNowBtn.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({
          type: "OPEN_NOW",
          targetUrl: currentSettings.targetUrl,
        });
        if (res?.ok) {
          showFeedback(
            res.result?.action === "focused"
              ? "Tab GenMonev difokuskan"
              : "Tab GenMonev dibuka",
            true
          );
        }
      } finally {
        els.openNowBtn.disabled = false;
      }
    });
  }

  init().catch((err) => {
    console.error("Failed to initialize popup:", err);
  });
})();
