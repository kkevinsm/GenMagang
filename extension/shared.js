(function (globalScope) {
  "use strict";

  const STORAGE_KEYS = {
    SETTINGS: "genmonev_settings",
    STATE: "genmonev_state",
  };

  const DEFAULT_SETTINGS = {
    enabled: true,
    triggerTime: "16:00",
    timezone: "local", // "local" | "Asia/Jakarta"
    targetUrl: "https://genmagang.web.id/monev",
    notificationsEnabled: true,
  };

  const DEFAULT_STATE = {
    lastOpenedDate: null,
    lastOpenedAt: null,
    lastTriggerReason: null,
    skippedDate: null,
  };

  const WEEKDAY_NAMES_ID = [
    "Minggu",
    "Senin",
    "Selasa",
    "Rabu",
    "Kamis",
    "Jumat",
    "Sabtu",
  ];

  function pad2(num) {
    return String(num).padStart(2, "0");
  }

  function formatDateKey(year, monthIndex, day) {
    return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
  }

  function parseTriggerTime(value) {
    const match = typeof value === "string" ? /^(\d{1,2}):(\d{2})$/.exec(value.trim()) : null;
    if (!match) {
      return { hours: 16, minutes: 0, formatted: "16:00", totalMinutes: 16 * 60 };
    }
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (
      !Number.isInteger(hours) ||
      !Number.isInteger(minutes) ||
      hours < 0 ||
      hours > 23 ||
      minutes < 0 ||
      minutes > 59
    ) {
      return { hours: 16, minutes: 0, formatted: "16:00", totalMinutes: 16 * 60 };
    }
    return {
      hours,
      minutes,
      formatted: `${pad2(hours)}:${pad2(minutes)}`,
      totalMinutes: hours * 60 + minutes,
    };
  }

  function normalizeTargetUrl(rawUrl) {
    const fallback = DEFAULT_SETTINGS.targetUrl;
    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
      return fallback;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return fallback;
      }
      return parsed.toString();
    } catch {
      return fallback;
    }
  }

  function sanitizeSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const parsedTime = parseTriggerTime(source.triggerTime);
    return {
      enabled: typeof source.enabled === "boolean" ? source.enabled : DEFAULT_SETTINGS.enabled,
      triggerTime: parsedTime.formatted,
      timezone: source.timezone === "Asia/Jakarta" ? "Asia/Jakarta" : "local",
      targetUrl: normalizeTargetUrl(source.targetUrl),
      notificationsEnabled:
        typeof source.notificationsEnabled === "boolean"
          ? source.notificationsEnabled
          : DEFAULT_SETTINGS.notificationsEnabled,
    };
  }

  function sanitizeState(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      lastOpenedDate: typeof source.lastOpenedDate === "string" ? source.lastOpenedDate : null,
      lastOpenedAt: typeof source.lastOpenedAt === "string" ? source.lastOpenedAt : null,
      lastTriggerReason:
        typeof source.lastTriggerReason === "string" ? source.lastTriggerReason : null,
      skippedDate: typeof source.skippedDate === "string" ? source.skippedDate : null,
    };
  }

  function getClockParts(date, timezone) {
    if (timezone === "Asia/Jakarta") {
      // Asia/Jakarta is fixed UTC+7 with no DST
      const jakarta = new Date(date.getTime() + 7 * 60 * 60 * 1000);
      const year = jakarta.getUTCFullYear();
      const month = jakarta.getUTCMonth();
      const day = jakarta.getUTCDate();
      const weekday = jakarta.getUTCDay();
      const hours = jakarta.getUTCHours();
      const minutes = jakarta.getUTCMinutes();
      return {
        year,
        month,
        day,
        weekday,
        hours,
        minutes,
        totalMinutes: hours * 60 + minutes,
        dateKey: formatDateKey(year, month, day),
      };
    }

    const year = date.getFullYear();
    const month = date.getMonth();
    const day = date.getDate();
    const weekday = date.getDay();
    const hours = date.getHours();
    const minutes = date.getMinutes();
    return {
      year,
      month,
      day,
      weekday,
      hours,
      minutes,
      totalMinutes: hours * 60 + minutes,
      dateKey: formatDateKey(year, month, day),
    };
  }

  function buildCandidateTimestamp(baseParts, dayOffset, triggerHours, triggerMinutes, timezone) {
    if (timezone === "Asia/Jakarta") {
      const noonUtc = new Date(
        Date.UTC(baseParts.year, baseParts.month, baseParts.day + dayOffset, 12, 0, 0, 0)
      );
      return {
        year: noonUtc.getUTCFullYear(),
        month: noonUtc.getUTCMonth(),
        day: noonUtc.getUTCDate(),
        weekday: noonUtc.getUTCDay(),
        dateKey: formatDateKey(
          noonUtc.getUTCFullYear(),
          noonUtc.getUTCMonth(),
          noonUtc.getUTCDate()
        ),
        timestampMs: Date.UTC(
          baseParts.year,
          baseParts.month,
          baseParts.day + dayOffset,
          triggerHours - 7,
          triggerMinutes,
          0,
          0
        ),
      };
    }

    const candidate = new Date(
      baseParts.year,
      baseParts.month,
      baseParts.day + dayOffset,
      triggerHours,
      triggerMinutes,
      0,
      0
    );
    return {
      year: candidate.getFullYear(),
      month: candidate.getMonth(),
      day: candidate.getDate(),
      weekday: candidate.getDay(),
      dateKey: formatDateKey(candidate.getFullYear(), candidate.getMonth(), candidate.getDate()),
      timestampMs: candidate.getTime(),
    };
  }

  function isWeekday(weekday) {
    return weekday >= 1 && weekday <= 5;
  }

  /**
   * Compute both whether an auto-open should trigger right now (exact or catch-up)
   * and when the next scheduled trigger will happen.
   */
  function computeScheduleStatus(rawSettings, rawState, now = new Date()) {
    const settings = sanitizeSettings(rawSettings);
    const state = sanitizeState(rawState);
    const trigger = parseTriggerTime(settings.triggerTime);
    const nowParts = getClockParts(now, settings.timezone);
    const todayIsWeekday = isWeekday(nowParts.weekday);
    const openedToday = state.lastOpenedDate === nowParts.dateKey;
    const skippedToday = state.skippedDate === nowParts.dateKey;

    let shouldTriggerNow = false;
    let triggerReason = null;
    let nextCandidate = null;

    if (settings.enabled) {
      if (
        todayIsWeekday &&
        !openedToday &&
        !skippedToday &&
        nowParts.totalMinutes >= trigger.totalMinutes
      ) {
        shouldTriggerNow = true;
        triggerReason =
          nowParts.totalMinutes === trigger.totalMinutes ? "scheduled" : "catchup";
      }

      for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
        const candidate = buildCandidateTimestamp(
          nowParts,
          dayOffset,
          trigger.hours,
          trigger.minutes,
          settings.timezone
        );

        if (!isWeekday(candidate.weekday)) {
          continue;
        }
        if (dayOffset === 0) {
          if (openedToday || skippedToday || nowParts.totalMinutes >= trigger.totalMinutes) {
            continue;
          }
        }
        nextCandidate = candidate;
        break;
      }
    }

    let nextLabel = "Nonaktif";
    if (settings.enabled && nextCandidate) {
      const tzLabel = settings.timezone === "Asia/Jakarta" ? " WIB" : "";
      if (nextCandidate.dateKey === nowParts.dateKey) {
        nextLabel = `Hari ini, ${trigger.formatted}${tzLabel}`;
      } else {
        const tomorrowCandidate = buildCandidateTimestamp(
          nowParts,
          1,
          trigger.hours,
          trigger.minutes,
          settings.timezone
        );
        const dayPrefix =
          nextCandidate.dateKey === tomorrowCandidate.dateKey
            ? "Besok"
            : WEEKDAY_NAMES_ID[nextCandidate.weekday];
        nextLabel = `${dayPrefix}, ${trigger.formatted}${tzLabel}`;
      }
    }

    return {
      settings,
      state,
      nowParts,
      todayIsWeekday,
      openedToday,
      skippedToday,
      shouldTriggerNow,
      triggerReason,
      nextTimestampMs: nextCandidate ? nextCandidate.timestampMs : null,
      nextLabel,
    };
  }

  function urlsMatchTarget(tabUrl, targetUrl) {
    if (typeof tabUrl !== "string" || !tabUrl) {
      return false;
    }
    try {
      const tabParsed = new URL(tabUrl);
      const targetParsed = new URL(normalizeTargetUrl(targetUrl));
      const tabPath = tabParsed.pathname.replace(/\/+$/, "") || "/";
      const targetPath = targetParsed.pathname.replace(/\/+$/, "") || "/";
      return tabParsed.origin === targetParsed.origin && tabPath === targetPath;
    } catch {
      return false;
    }
  }

  const exported = {
    STORAGE_KEYS,
    DEFAULT_SETTINGS,
    DEFAULT_STATE,
    WEEKDAY_NAMES_ID,
    parseTriggerTime,
    normalizeTargetUrl,
    sanitizeSettings,
    sanitizeState,
    getClockParts,
    isWeekday,
    computeScheduleStatus,
    urlsMatchTarget,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  } else {
    globalScope.GenMonevShared = exported;
  }
})(typeof self !== "undefined" ? self : globalThis);
