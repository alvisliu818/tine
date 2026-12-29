import { createSignal } from "solid-js";
import { backend } from "./backend";
import { msg } from "./i18n";
import {
  preferenceReadCurrent,
  preferenceRevision,
  seedPreference,
  writePreference,
} from "./preferenceWrites";
import { latestOwner, readOwned, revisionOwner } from "./owned";
import { pushToast } from "./toasts";

// How many recent commands the command palette remembers, and whether it
// remembers every distinct command. Settings live on this device (app_string /
// app_bool). The remembered command ids are device-local too: they only refer
// to commands run from the palette, which makes them harmless to share across
// graphs, and missing/unavailable command ids are skipped when displayed.
const ENABLED_KEY = "recent_commands_enabled";
const LIMIT_KEY = "recent_commands_limit";
const STORAGE_KEY = "tine.recent-commands.v1";

export const DEFAULT_RECENT_COMMANDS_LIMIT = 10;
export const MAX_RECENT_COMMANDS_LIMIT = 100;
const ALL_VALUE = "all";

const [enabled, setEnabledSignal] = createSignal(true);
const [limitMode, setLimitModeSignal] = createSignal(String(DEFAULT_RECENT_COMMANDS_LIMIT));
const [limitCount, setLimitCount] = createSignal(DEFAULT_RECENT_COMMANDS_LIMIT);

export const recentCommandsEnabled = enabled;
export const recentCommandsRememberAll = () => limitMode() === ALL_VALUE;
export const recentCommandLimitCount = limitCount;

/** The active numeric cap, or null when every distinct command is remembered. */
export function recentCommandLimit(): number | null {
  return limitMode() === ALL_VALUE ? null : limitCount();
}

function normalizeLimit(value: number, fallback = DEFAULT_RECENT_COMMANDS_LIMIT): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(MAX_RECENT_COMMANDS_LIMIT, Math.max(1, Math.floor(value)));
}

function parseLimit(raw: string): { all: boolean; count: number } {
  if (raw.trim().toLowerCase() === ALL_VALUE) return { all: true, count: limitCount() };
  const parsed = Number.parseInt(raw, 10);
  return { all: false, count: normalizeLimit(parsed, DEFAULT_RECENT_COMMANDS_LIMIT) };
}

function readStored(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as { version?: number; ids?: unknown } | null;
    if (parsed?.version === 1 && Array.isArray(parsed.ids)) {
      return [...new Set(parsed.ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
    }
  } catch {
    // Unavailable/corrupt recent-command storage is equivalent to no history.
  }
  return [];
}

function writeStored(ids: string[]): void {
  try {
    if (ids.length) localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, ids }));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Recent commands are a convenience; storage failures never block commands.
  }
}

const [recent, setRecent] = createSignal<string[]>(typeof localStorage === "undefined" ? [] : readStored());

/** Remembered command ids newest first, bounded by the active setting. */
export function recentCommandIds(): string[] {
  if (!enabled()) return [];
  const list = recent();
  const limit = recentCommandLimit();
  return limit === null ? list : list.slice(0, limit);
}

/** Record a command run from the palette. Re-running a command moves it to the
 * front instead of duplicating it. Disabled remembering records nothing. */
export function recordRecentCommand(id: string): void {
  if (!enabled() || !id) return;
  const next = [id, ...recent().filter((existing) => existing !== id)];
  const limit = recentCommandLimit();
  const bounded = limit === null ? next : next.slice(0, limit);
  setRecent(bounded);
  writeStored(bounded);
}

/** Clear the remembered command ids (used when disabling the feature). */
export function clearRecentCommands(): void {
  setRecent([]);
  writeStored([]);
}

function trimRecentCommands(limit: number | null): void {
  const list = recent();
  const next = limit === null ? list : list.slice(0, limit);
  if (next.length === list.length) return;
  setRecent(next);
  writeStored(next);
}

const SETTING_FAILURE = msg("toast-save-recent-commands-failed");

/** Load device settings at startup; a newer local write wins. */
export async function initRecentCommandSettings(): Promise<void> {
  const enabledRevision = preferenceRevision(enabled);
  const limitRevision = preferenceRevision(limitMode);
  const enabledOwner = latestOwner(enabled, "refresh", revisionOwner(enabled, enabledRevision));
  const limitOwner = latestOwner(limitMode, "refresh", revisionOwner(limitMode, limitRevision));
  try {
    const [enabledRead, limitRead] = await Promise.all([
      readOwned(enabledOwner, backend().getAppBool(ENABLED_KEY, true)),
      readOwned(limitOwner, backend().getAppString(LIMIT_KEY, String(DEFAULT_RECENT_COMMANDS_LIMIT))),
    ]);
    if (enabledRead.kind === "current" && preferenceReadCurrent(enabled, enabledRevision)) {
      setEnabledSignal(enabledRead.value);
      seedPreference(enabled);
    }
    if (limitRead.kind === "current" && preferenceReadCurrent(limitMode, limitRevision)) {
      const parsed = parseLimit(limitRead.value);
      setLimitCount(parsed.count);
      setLimitModeSignal(parsed.all ? ALL_VALUE : String(parsed.count));
      seedPreference(limitMode);
    }
    trimRecentCommands(recentCommandLimit());
  } catch {
    if (preferenceReadCurrent(enabled, enabledRevision) || preferenceReadCurrent(limitMode, limitRevision)) {
      pushToast(msg("toast-recent-commands-load-failed"), "error");
    }
  }
}

export function setRecentCommandsEnabled(value: boolean): void {
  writePreference(
    enabled,
    setEnabledSignal,
    value,
    (next) => backend().setAppBool(ENABLED_KEY, next),
    SETTING_FAILURE,
  );
  if (!value) clearRecentCommands();
}

export function setRecentCommandLimitCount(value: number): void {
  const next = normalizeLimit(value, limitCount());
  setLimitCount(next);
  writePreference(
    limitMode,
    setLimitModeSignal,
    String(next),
    (nextValue) => backend().setAppString(LIMIT_KEY, nextValue),
    SETTING_FAILURE,
  );
  trimRecentCommands(next);
}

export function setRecentCommandsRememberAll(value: boolean): void {
  const next = value ? ALL_VALUE : String(limitCount());
  writePreference(
    limitMode,
    setLimitModeSignal,
    next,
    (nextValue) => backend().setAppString(LIMIT_KEY, nextValue),
    SETTING_FAILURE,
  );
  if (!value) trimRecentCommands(limitCount());
}

void initRecentCommandSettings();
