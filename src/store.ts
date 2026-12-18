import { signal, type Signal } from "nsh";
import { AudioEngine } from "audiorouter-native";
import type { AudioApp, AudioDevice, DefaultDeviceResult, RouteResult } from "./types";

export type FilterMode = "all" | "playing" | "routed";

export const isSupported = AudioEngine.isSupported();
export const devices = signal<AudioDevice[]>([]);
export const appKeys = signal<string[]>([]);
export const visibleAppKeys = signal<string[]>([]);
export const routedCount = signal<number>(0);
export const routedByDevice = signal<Record<string, number>>({});
export const searchQuery = signal("");
export const filterMode = signal<FilterMode>("all");
export const errorBanner = signal<string | null>(null);
export const needsPermission = signal(false);

const appSignalMap = new Map<string, Signal<AudioApp>>();
const draggingKeys = new Set<string>();
let openSelectCount = 0;

let lastDevicesJson = "";
let pollTimer: ReturnType<typeof setInterval> | null = null;

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameRecord(a: Record<string, number>, b: Record<string, number>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function appEqual(a: AudioApp, b: AudioApp): boolean {
  return (
    a.key === b.key &&
    a.name === b.name &&
    a.bundleId === b.bundleId &&
    a.pid === b.pid &&
    a.iconUri === b.iconUri &&
    a.isPlaying === b.isPlaying &&
    a.hasAudioProcess === b.hasAudioProcess &&
    a.routedDeviceUid === b.routedDeviceUid &&
    Math.abs(a.volume - b.volume) < 0.005 &&
    a.muted === b.muted &&
    Math.abs(a.peakLevel - b.peakLevel) < 0.02 &&
    a.routeStatus === b.routeStatus &&
    a.routeError === b.routeError
  );
}

export function getAppSignal(key: string): Signal<AudioApp> | undefined {
  return appSignalMap.get(key);
}

export function beginSliderDrag(appKey: string): void {
  draggingKeys.add(appKey);
}

export function endSliderDrag(appKey: string): void {
  draggingKeys.delete(appKey);
}

export function setSelectOpen(open: boolean): void {
  openSelectCount = Math.max(0, openSelectCount + (open ? 1 : -1));
}

export function recomputeVisibleKeys(): void {
  const q = searchQuery().trim().toLowerCase();
  const mode = filterMode();
  const keys = appKeys();
  const next: string[] = [];

  for (const key of keys) {
    const sig = appSignalMap.get(key);
    if (!sig) continue;
    const app = sig();
    if (mode === "playing" && !app.isPlaying && !app.hasAudioProcess) continue;
    if (mode === "routed" && !app.routedDeviceUid) continue;
    if (q) {
      const match =
        app.name.toLowerCase().includes(q) ||
        app.bundleId.toLowerCase().includes(q);
      if (!match) continue;
    }
    next.push(key);
  }

  if (!sameStringArray(visibleAppKeys(), next)) {
    visibleAppKeys.set(next);
  }
}

export function setSearchQuery(value: string): void {
  searchQuery.set(value);
  recomputeVisibleKeys();
}

export function setFilterMode(mode: FilterMode): void {
  filterMode.set(mode);
  recomputeVisibleKeys();
}

function updateRouteCounters(): void {
  let total = 0;
  const byDev: Record<string, number> = {};
  for (const key of appKeys()) {
    const sig = appSignalMap.get(key);
    if (!sig) continue;
    const uid = sig().routedDeviceUid;
    if (uid) {
      total += 1;
      byDev[uid] = (byDev[uid] || 0) + 1;
    }
  }
  if (routedCount() !== total) {
    routedCount.set(total);
  }
  if (!sameRecord(routedByDevice(), byDev)) {
    routedByDevice.set(byDev);
  }
}

export function refreshAudioState(forceReorder = false): void {
  // 1. Update devices only when JSON payload actually changed
  const rawDevices = AudioEngine.listDevicesJson();
  if (rawDevices !== lastDevicesJson) {
    lastDevicesJson = rawDevices;
    devices.set(parseJson<AudioDevice[]>(rawDevices, []));
  }

  // 2. Fetch apps and update per-app signals finely without remounting rows
  const nextApps = parseJson<AudioApp[]>(AudioEngine.listAppsJson(), []);
  const incomingKeys = new Set<string>();

  for (const next of nextApps) {
    incomingKeys.add(next.key);
    const existing = appSignalMap.get(next.key);
    if (!existing) {
      appSignalMap.set(next.key, signal(next));
    } else {
      const cur = existing();
      // Never overwrite volume/muted while user is actively dragging this app's slider
      const merged: AudioApp = draggingKeys.has(next.key)
        ? { ...next, volume: cur.volume, muted: cur.muted }
        : next;
      if (!appEqual(cur, merged)) {
        existing.set(merged);
      }
    }
  }

  // Remove terminated apps from map
  for (const key of Array.from(appSignalMap.keys())) {
    if (!incomingKeys.has(key)) {
      appSignalMap.delete(key);
      draggingKeys.delete(key);
    }
  }

  // Keep row order stable while user is interacting (or on routine polls) so rows never jump under the cursor
  const prevOrder = appKeys();
  const isInteracting = openSelectCount > 0 || draggingKeys.size > 0;
  let nextOrder: string[];

  if (prevOrder.length === 0 || (forceReorder && !isInteracting)) {
    nextOrder = nextApps.map((a) => a.key);
  } else {
    // Keep existing surviving apps in their current visual order, append newly launched apps
    const kept = prevOrder.filter((k) => incomingKeys.has(k));
    const keptSet = new Set(kept);
    const added = nextApps.filter((a) => !keptSet.has(a.key)).map((a) => a.key);
    nextOrder = added.length > 0 ? [...kept, ...added] : kept;
  }

  if (!sameStringArray(prevOrder, nextOrder)) {
    appKeys.set(nextOrder);
  }

  updateRouteCounters();
  recomputeVisibleKeys();
}

export function startPolling(): void {
  refreshAudioState(true);
  if (pollTimer !== null) return;
  pollTimer = setInterval(() => {
    refreshAudioState(false);
  }, 2000);
}

export function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function routeAppToDevice(appKey: string, deviceUid: string): void {
  const sig = appSignalMap.get(appKey);
  if (!sig) return;
  const app = sig();
  const target = deviceUid === "default" ? "" : deviceUid;

  // No-op if already routed to the exact same target
  if (app.routedDeviceUid === target) return;

  // Optimistic update for 0ms perceived latency
  sig.set({
    ...app,
    routedDeviceUid: target,
    routeStatus: target ? "active" : "default",
    routeError: "",
  });
  updateRouteCounters();
  if (filterMode() === "routed") {
    recomputeVisibleKeys();
  }

  const raw = AudioEngine.setAppRoute(
    app.key,
    app.pid,
    app.bundleId,
    target,
    app.volume || 1.0,
    app.muted,
  );
  const res = parseJson<RouteResult>(raw, { ok: false, status: "error", error: "未知错误" });

  if (!res.ok) {
    // Revert optimistic update on failure
    sig.set({
      ...sig(),
      routedDeviceUid: app.routedDeviceUid,
      routeStatus: app.routeStatus,
      routeError: res.error || "设置音频分流失败",
    });
    const msg = res.error || "设置音频分流失败";
    errorBanner.set(msg);
    if (msg.includes("隐私与安全性") || msg.includes("CreateProcessTap")) {
      needsPermission.set(true);
    }
    updateRouteCounters();
  } else {
    sig.set({
      ...sig(),
      routedDeviceUid: target,
      routeStatus: res.status || (target ? "active" : "default"),
      routeError: "",
    });
    errorBanner.set(null);
    needsPermission.set(false);
    updateRouteCounters();
  }
}

export function setAppVolume(appKey: string, volume: number, muted: boolean): void {
  const sig = appSignalMap.get(appKey);
  if (!sig) return;
  const clamped = Math.max(0, Math.min(2, volume));
  AudioEngine.setAppVolume(appKey, clamped, muted);
  const cur = sig();
  if (Math.abs(cur.volume - clamped) >= 0.005 || cur.muted !== muted) {
    sig.set({ ...cur, volume: clamped, muted });
  }
}

export function switchSystemDefaultDevice(deviceUid: string): void {
  // Optimistic highlight
  devices.update((list) =>
    list.map((d) => ({ ...d, isDefault: d.uid === deviceUid })),
  );

  const raw = AudioEngine.setDefaultDevice(deviceUid);
  const res = parseJson<DefaultDeviceResult>(raw, { ok: false, error: "切换系统默认设备失败" });
  if (!res.ok) {
    errorBanner.set(res.error || "切换系统默认设备失败");
    lastDevicesJson = "";
    refreshAudioState(false);
  } else {
    errorBanner.set(null);
    lastDevicesJson = "";
    refreshAudioState(false);
  }
}

export function clearAllRoutes(): void {
  AudioEngine.clearAllRoutes();
  errorBanner.set(null);
  for (const sig of appSignalMap.values()) {
    const cur = sig();
    if (cur.routedDeviceUid) {
      sig.set({
        ...cur,
        routedDeviceUid: "",
        routeStatus: "default",
        routeError: "",
        peakLevel: 0,
      });
    }
  }
  updateRouteCounters();
  recomputeVisibleKeys();
}

export function openAudioPrivacySettings(): void {
  AudioEngine.openPrivacySettings();
}

export function dismissError(): void {
  errorBanner.set(null);
}

export function defaultDeviceName(): string {
  const def = devices().find((d) => d.isDefault);
  return def ? def.name : "系统默认";
}
