importScripts("shared.js");

const {
  STORAGE_KEYS,
  DEFAULT_SETTINGS,
  DEFAULT_STATE,
  sanitizeSettings,
  sanitizeState,
  computeScheduleStatus,
  urlsMatchTarget,
} = self.GenMonevShared;

const ALARM_DAILY = "genmonev-daily-trigger";
const ALARM_WATCHDOG = "genmonev-watchdog";
const NOTIFICATION_ID = "genmonev-open-notice";

let evaluationQueue = Promise.resolve();
let isInternalWrite = false;

async function getStorageData() {
  const result = await chrome.storage.local.get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.STATE,
  ]);
  return {
    settings: sanitizeSettings(result[STORAGE_KEYS.SETTINGS] || DEFAULT_SETTINGS),
    state: sanitizeState(result[STORAGE_KEYS.STATE] || DEFAULT_STATE),
  };
}

async function saveState(nextState) {
  isInternalWrite = true;
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.STATE]: nextState });
  } finally {
    isInternalWrite = false;
  }
}

async function ensureDefaults() {
  const result = await chrome.storage.local.get([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.STATE,
  ]);
  const updates = {};
  if (!result[STORAGE_KEYS.SETTINGS]) {
    updates[STORAGE_KEYS.SETTINGS] = DEFAULT_SETTINGS;
  }
  if (!result[STORAGE_KEYS.STATE]) {
    updates[STORAGE_KEYS.STATE] = DEFAULT_STATE;
  }
  if (Object.keys(updates).length > 0) {
    isInternalWrite = true;
    try {
      await chrome.storage.local.set(updates);
    } finally {
      isInternalWrite = false;
    }
  }
}

async function openOrFocusTargetTab(targetUrl) {
  const allTabs = await chrome.tabs.query({});
  const existingTab = allTabs.find((tab) => urlsMatchTarget(tab.url, targetUrl));

  if (existingTab && typeof existingTab.id === "number") {
    if (typeof existingTab.windowId === "number") {
      try {
        await chrome.windows.update(existingTab.windowId, { focused: true });
      } catch {
        // Ignore if window focus cannot be changed
      }
    }
    await chrome.tabs.update(existingTab.id, { active: true });
    return { action: "focused", tabId: existingTab.id };
  }

  const normalWindows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  if (normalWindows.length > 0) {
    const createdTab = await chrome.tabs.create({ url: targetUrl, active: true });
    if (createdTab && typeof createdTab.windowId === "number") {
      try {
        await chrome.windows.update(createdTab.windowId, { focused: true });
      } catch {
        // Ignore if window focus cannot be changed
      }
    }
    return { action: "opened", tabId: createdTab?.id ?? null };
  }

  const createdWindow = await chrome.windows.create({ url: targetUrl, focused: true });
  return {
    action: "opened",
    tabId: createdWindow?.tabs?.[0]?.id ?? null,
  };
}

function showTriggerNotification(triggerReason, tabResult) {
  const message =
    tabResult.action === "focused"
      ? "Waktunya isi laporan harian — tab GenMonev sudah difokuskan."
      : triggerReason === "catchup"
      ? "Catch-up hari kerja: halaman GenMonev dibuka otomatis."
      : "Waktunya isi laporan harian — halaman GenMonev dibuka otomatis.";

  chrome.notifications.create(NOTIFICATION_ID, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "GenMonev Auto-Open",
    message,
    priority: 1,
  });
}

async function syncAlarms(status) {
  await chrome.alarms.clear(ALARM_DAILY);
  await chrome.alarms.clear(ALARM_WATCHDOG);

  if (!status.settings.enabled) {
    return;
  }

  if (typeof status.nextTimestampMs === "number") {
    chrome.alarms.create(ALARM_DAILY, {
      when: Math.max(Date.now() + 5_000, status.nextTimestampMs),
    });
  }

  // Periodic watchdog catches laptop sleep/wake cases across trigger time
  chrome.alarms.create(ALARM_WATCHDOG, {
    periodInMinutes: 15,
  });
}

async function evaluateSchedule(source) {
  await ensureDefaults();
  const { settings, state } = await getStorageData();
  let status = computeScheduleStatus(settings, state, new Date());

  if (status.shouldTriggerNow) {
    const tabResult = await openOrFocusTargetTab(status.settings.targetUrl);
    const updatedState = {
      ...state,
      lastOpenedDate: status.nowParts.dateKey,
      lastOpenedAt: new Date().toISOString(),
      lastTriggerReason: `${source}:${status.triggerReason}`,
    };
    await saveState(updatedState);

    if (status.settings.notificationsEnabled) {
      showTriggerNotification(status.triggerReason, tabResult);
    }

    status = computeScheduleStatus(settings, updatedState, new Date());
  }

  await syncAlarms(status);
  return status;
}

function enqueueEvaluation(source) {
  evaluationQueue = evaluationQueue
    .then(() => evaluateSchedule(source))
    .catch((err) => {
      console.error("[GenMonev Auto-Open] evaluation error:", err);
    });
  return evaluationQueue;
}

chrome.runtime.onInstalled.addListener(() => {
  enqueueEvaluation("installed");
});

chrome.runtime.onStartup.addListener(() => {
  enqueueEvaluation("startup");
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_DAILY || alarm.name === ALARM_WATCHDOG) {
    enqueueEvaluation(`alarm:${alarm.name}`);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || isInternalWrite) return;
  if (changes[STORAGE_KEYS.SETTINGS] || changes[STORAGE_KEYS.STATE]) {
    enqueueEvaluation("storage-change");
  }
});

chrome.notifications.onClicked.addListener(async (notificationId) => {
  if (notificationId !== NOTIFICATION_ID) return;
  const { settings } = await getStorageData();
  await openOrFocusTargetTab(settings.targetUrl);
  chrome.notifications.clear(notificationId);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (message.type === "OPEN_NOW") {
    (async () => {
      const { settings } = await getStorageData();
      const target = message.targetUrl || settings.targetUrl;
      const result = await openOrFocusTargetTab(target);
      sendResponse({ ok: true, result });
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || "Gagal membuka tab" });
    });
    return true;
  }

  if (message.type === "RESYNC_SCHEDULE") {
    enqueueEvaluation("popup-resync")
      .then((status) => sendResponse({ ok: true, status }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || "Gagal sinkron jadwal" }));
    return true;
  }

  return false;
});
