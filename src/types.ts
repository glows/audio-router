export type DeviceTransport =
  | "builtin"
  | "bluetooth"
  | "airplay"
  | "usb"
  | "hdmi"
  | "virtual"
  | "other";

export interface AudioDevice {
  id: number;
  uid: string;
  name: string;
  transport: DeviceTransport;
  isDefault: boolean;
  channels: number;
  sampleRate: number;
}

export type RouteStatus = "default" | "active" | "waiting" | "error";

export interface AudioApp {
  key: string;
  name: string;
  bundleId: string;
  pid: number;
  iconUri: string;
  isPlaying: boolean;
  hasAudioProcess: boolean;
  processCount: number;
  routedDeviceUid: string;
  volume: number;
  muted: boolean;
  peakLevel: number;
  routeStatus: RouteStatus;
  routeError: string;
}

export interface RouteResult {
  ok: boolean;
  status: RouteStatus;
  error?: string;
}

export interface DefaultDeviceResult {
  ok: boolean;
  error?: string;
}

export function transportLabel(transport: DeviceTransport): string {
  switch (transport) {
    case "builtin":
      return "内置";
    case "bluetooth":
      return "蓝牙";
    case "airplay":
      return "AirPlay";
    case "usb":
      return "USB";
    case "hdmi":
      return "HDMI";
    case "virtual":
      return "虚拟";
    default:
      return "外接";
  }
}

export function transportDotColor(transport: DeviceTransport): string {
  switch (transport) {
    case "bluetooth":
      return "#007AFF";
    case "builtin":
      return "#34C759";
    case "airplay":
      return "#AF52DE";
    case "usb":
      return "#FF9500";
    case "hdmi":
      return "#5856D6";
    case "virtual":
      return "#64748B";
    default:
      return "#8E8E93";
  }
}

export function formatSampleRate(hz: number): string {
  if (!hz || hz <= 0) return "";
  return `${(hz / 1000).toFixed(hz % 1000 === 0 ? 0 : 1)} kHz`;
}

const AVATAR_COLORS = [
  "#007AFF",
  "#5856D6",
  "#34C759",
  "#FF9500",
  "#FF3B30",
  "#32ADE6",
  "#AF52DE",
  "#FF2D55",
];

export function appBadgeColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export function appInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2 && /^[A-Za-z0-9]/.test(parts[0]) && /^[A-Za-z0-9]/.test(parts[1])) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}
