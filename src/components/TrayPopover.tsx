import { accentColor, Image, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { Select, Slider } from "nsh/base";
import type { SelectItem } from "nsh/base";
import { Application, Window } from "nsh/desktop";
import appIcon from "../../assets/app-icon.png";
import {
  appKeys,
  beginSliderDrag,
  clearAllRoutes,
  defaultDeviceName,
  devices,
  endSliderDrag,
  getAppSignal,
  refreshAudioState,
  routeAppToDevice,
  routedCount,
  setAppVolume,
  setSelectOpen,
  switchSystemDefaultDevice,
} from "../store";
import { appBadgeColor, appInitials, transportDotColor, transportLabel } from "../types";

function TrayAppRow(props: { appKey: string }) {
  const appSig = getAppSignal(props.appKey);
  if (!appSig) return null;

  const initial = appSig();
  const badgeBg = appBadgeColor(initial.name);
  const initials = appInitials(initial.name);
  const accent = () => accentColor() || "#007AFF";

  return (
    <View
      class={
        appSig().routedDeviceUid
          ? "rounded-xl border bg-card px-3 py-2.5 gap-2 shadow-xs"
          : "rounded-xl border border-border/60 bg-card/80 px-3 py-2.5 gap-2 hover:bg-card"
      }
      style={appSig().routedDeviceUid ? { borderColor: accent() } : undefined}
    >
      {/* Top row: Icon + Name + Status */}
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
          {appSig().iconUri ? (
            <Image src={appSig().iconUri} class="h-7 w-7 rounded-lg" />
          ) : (
            <View
              class="h-7 w-7 rounded-lg items-center justify-center"
              style={{ backgroundColor: badgeBg }}
            >
              <Text class="text-[11px] font-bold" style={{ color: "#ffffff" }}>
                {initials}
              </Text>
            </View>
          )}

          <View class="flex-1 min-w-0">
            <View class="flex-row items-center gap-1.5">
              <Text class="text-xs font-semibold text-foreground truncate">
                {appSig().name}
              </Text>
              {appSig().isPlaying ? (
                <View class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              ) : null}
            </View>
            {appSig().routedDeviceUid ? (
              <Text class="text-[10px] text-muted-foreground truncate">
                {appSig().routeStatus === "waiting" ? "等待发声" : "独立分流中"}
              </Text>
            ) : null}
          </View>
        </View>

        {/* When 5+ devices, use compact Select on the right */}
        {devices().length > 4 || devices().length < 2 ? (
          <View class="w-[146px]">
            {(() => {
              const app = appSig();
              const devList = devices();
              const isRouted = app.routedDeviceUid.length > 0;
              const currentValue = isRouted ? app.routedDeviceUid : "default";
              const selectedDevice = devList.find((d) => d.uid === app.routedDeviceUid);
              const triggerTitle = selectedDevice
                ? selectedDevice.name
                : `默认 (${defaultDeviceName()})`;

              const selectItems: SelectItem[] = [
                { value: "default", title: `跟随默认 (${defaultDeviceName()})` },
                ...devList.map((dev) => ({
                  value: dev.uid,
                  title: `${dev.name} · ${transportLabel(dev.transport)}`,
                })),
              ];

              return (
                <Select
                  items={selectItems}
                  value={currentValue}
                  accessibilityLabel={`为 ${app.name} 选择输出设备`}
                  onOpenChange={({ open }) => setSelectOpen(open)}
                  onChange={({ value }) => {
                    if (value) routeAppToDevice(props.appKey, value);
                  }}
                  popupClass="rounded-xl border border-border bg-popover p-1 shadow-lg"
                  listClass="max-h-[220px]"
                  itemClass="rounded-lg px-2 py-1.5 text-[11px] text-popover-foreground focus:bg-accent selected:font-semibold"
                  trigger={
                    <View
                      class={
                        isRouted
                          ? "flex-row items-center justify-between gap-1 rounded-lg border bg-background px-2 py-1.5"
                          : "flex-row items-center justify-between gap-1 rounded-lg border border-border bg-background px-2 py-1.5 hover:border-foreground/30"
                      }
                      style={isRouted ? { borderColor: accent() } : undefined}
                    >
                      <Text class="text-[11px] font-medium text-foreground flex-1 truncate">
                        {triggerTitle}
                      </Text>
                      <Text class="text-[9px] text-muted-foreground">▾</Text>
                    </View>
                  }
                />
              );
            })()}
          </View>
        ) : null}
      </View>

      {/* Clean One-Click Segmented Device Switcher when 2..4 devices */}
      {devices().length >= 2 && devices().length <= 4 ? (
        <View class="flex-row flex-wrap items-center gap-1 rounded-lg bg-muted/55 p-1">
          <View
            role="button"
            onPress={() => routeAppToDevice(props.appKey, "default")}
            class={
              !appSig().routedDeviceUid
                ? "rounded-md bg-card px-2 py-1 shadow-xs"
                : "rounded-md px-2 py-1 hover:bg-card/60"
            }
          >
            <Text
              class={
                !appSig().routedDeviceUid
                  ? "text-[10px] font-semibold text-foreground"
                  : "text-[10px] font-medium text-muted-foreground"
              }
            >
              默认
            </Text>
          </View>
          {devices().map((dev) => {
            const selected = appSig().routedDeviceUid === dev.uid;
            return (
              <View
                role="button"
                onPress={() => routeAppToDevice(props.appKey, dev.uid)}
                class={
                  selected
                    ? "flex-row items-center gap-1 rounded-md px-2 py-1 shadow-xs max-w-[118px]"
                    : "flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-card/60 max-w-[118px]"
                }
                style={selected ? { backgroundColor: accent() } : undefined}
              >
                <View
                  class="h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor: selected ? "#ffffff" : transportDotColor(dev.transport),
                  }}
                />
                <Text
                  class={
                    selected
                      ? "text-[10px] font-semibold truncate"
                      : "text-[10px] font-medium text-foreground truncate"
                  }
                  style={selected ? { color: "#ffffff" } : undefined}
                >
                  {dev.name}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Slim Control Center Volume Slider when routed */}
      {appSig().routedDeviceUid ? (
        <View class="flex-row items-center gap-2 pt-1.5 border-t border-border/50">
          <View
            role="button"
            onPress={() => setAppVolume(props.appKey, appSig().volume, !appSig().muted)}
            class={
              appSig().muted
                ? "rounded-md bg-destructive/12 px-1.5 py-0.5"
                : "rounded-md bg-muted/75 px-1.5 py-0.5 hover:bg-muted"
            }
          >
            <Text
              class={
                appSig().muted
                  ? "text-[10px] font-semibold text-destructive"
                  : "text-[10px] font-medium text-foreground"
              }
            >
              {appSig().muted ? "静音" : "音量"}
            </Text>
          </View>
          <Slider
            class="flex-1"
            min={0}
            max={200}
            step={1}
            value={Math.round((appSig().muted ? 0 : appSig().volume) * 100)}
            accessibilityLabel={`${appSig().name} 音量`}
            trackClass="h-5 justify-center"
            indicatorClass="h-1.5 rounded-full bg-muted"
            rangeClass="rounded-full"
            rangeStyle={{ backgroundColor: accent() }}
            thumbClass="size-3.5 rounded-full border border-border/80 shadow-xs"
            thumbStyle={{ backgroundColor: "#ffffff" }}
            onChange={({ value }) => {
              beginSliderDrag(props.appKey);
              const numeric = Array.isArray(value) ? value[0] : value;
              setAppVolume(props.appKey, numeric / 100, numeric === 0);
            }}
            onChangeEnd={({ value }) => {
              const numeric = Array.isArray(value) ? value[0] : value;
              setAppVolume(props.appKey, numeric / 100, numeric === 0);
              endSliderDrag(props.appKey);
            }}
          />
          <View
            role="button"
            onPress={() => setAppVolume(props.appKey, 1.0, false)}
            class="w-9 items-end"
          >
            <Text class="text-[10px] font-semibold text-muted-foreground">
              {`${Math.round((appSig().muted ? 0 : appSig().volume) * 100)}%`}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

type TrayFilter = "all" | "audio" | "routed";

export function TrayPopover(props: { onOpenMain?: () => void } = {}) {
  const accent = () => accentColor() || "#007AFF";
  const trayFilter = signal<TrayFilter>("all");
  let listScrollRef: ScrollRef | null = null;

  const filteredKeys = () => {
    const mode = trayFilter();
    const keys = appKeys();
    if (mode === "all") return keys;
    return keys.filter((k) => {
      const a = getAppSignal(k)?.();
      if (!a) return false;
      if (mode === "routed") return a.routedDeviceUid.length > 0;
      return a.isPlaying || a.hasAudioProcess || a.routedDeviceUid.length > 0;
    });
  };

  const pickFilter = (mode: TrayFilter) => {
    trayFilter.set(mode);
    listScrollRef?.scrollTo({ y: 0, animated: true });
  };

  return (
    <View
      macos={{ backdrop: { material: "popover", blending: "withinWindow", state: "active" } }}
      class="flex-1 bg-background/95 rounded-2xl overflow-hidden border border-border/80"
    >
      {/* Header */}
      <View class="flex-row items-center justify-between border-b border-border/70 bg-card/70 px-3.5 py-2.5">
        <View class="flex-row items-center gap-2">
          <Image src={appIcon} class="h-5 w-5 rounded" />
          <Text class="text-[13px] font-bold text-foreground">AudioRouter</Text>
          {routedCount() > 0 ? (
            <View
              class="rounded-full px-2 py-0.5"
              style={{ backgroundColor: accent() }}
            >
              <Text class="text-[10px] font-semibold" style={{ color: "#ffffff" }}>
                {`${routedCount()} 路分流`}
              </Text>
            </View>
          ) : null}
        </View>

        <View class="flex-row items-center gap-1.5">
          {routedCount() > 0 ? (
            <View
              role="button"
              onPress={() => clearAllRoutes()}
              class="rounded-lg bg-muted/80 px-2 py-1 hover:bg-muted"
            >
              <Text class="text-[11px] font-medium text-foreground">重置</Text>
            </View>
          ) : null}
          <View
            role="button"
            onPress={() => refreshAudioState(true)}
            class="rounded-lg bg-muted/80 px-2 py-1 hover:bg-muted"
          >
            <Text class="text-[11px] font-medium text-foreground">刷新</Text>
          </View>
        </View>
      </View>

      {/* Quick System Default Device Switcher (edge-to-edge horizontal scroll) */}
      <View class="border-b border-border/70 bg-muted/25 py-2.5 gap-1.5">
        <Text class="px-3.5 text-[10px] font-semibold tracking-wide text-muted-foreground">
          系统默认输出
        </Text>
        <Scroll
          horizontal
          scrollbar={false}
          contentClass="flex-row gap-1.5 px-3.5 py-0.5"
        >
          {devices().map((dev) => (
            <View
              role="button"
              onPress={() => {
                if (!dev.isDefault) switchSystemDefaultDevice(dev.uid);
              }}
              class={
                dev.isDefault
                  ? "flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5 shadow-xs"
                  : "flex-row items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-1.5 hover:bg-muted/60"
              }
              style={dev.isDefault ? { backgroundColor: accent() } : undefined}
            >
              <View
                class="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: dev.isDefault ? "#ffffff" : transportDotColor(dev.transport),
                }}
              />
              <Text
                class={dev.isDefault ? "text-[11px] font-semibold" : "text-[11px] font-medium text-foreground"}
                style={dev.isDefault ? { color: "#ffffff" } : undefined}
              >
                {dev.name}
              </Text>
            </View>
          ))}
        </Scroll>
      </View>

      {/* Compact Quick Filter Bar */}
      <View class="flex-row items-center justify-between border-b border-border/50 px-3 py-1.5">
        <Text class="text-[10px] font-semibold text-muted-foreground">
          {`应用列表 (${filteredKeys().length})`}
        </Text>
        <View class="flex-row items-center gap-0.5 rounded-lg bg-muted/60 p-0.5">
          {(
            [
              ["all", "全部"],
              ["audio", "音频"],
              ["routed", "已分流"],
            ] as const
          ).map(([mode, label]) => (
            <View
              role="button"
              onPress={() => pickFilter(mode)}
              class={
                trayFilter() === mode
                  ? "rounded-md bg-card px-2 py-0.5 shadow-xs"
                  : "rounded-md px-2 py-0.5 hover:bg-card/50"
              }
            >
              <Text
                class={
                  trayFilter() === mode
                    ? "text-[10px] font-semibold text-foreground"
                    : "text-[10px] text-muted-foreground"
                }
              >
                {label}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {/* Running Apps List (edge-aligned scrollbar, unclipped shadows) */}
      <Scroll
        ref={(node) => {
          listScrollRef = node;
        }}
        class="flex-1"
        contentClass="px-3 pt-2 pb-3 gap-2"
        scrollbarInset={{ top: 6, bottom: 6 }}
      >
        {filteredKeys().length === 0 ? (
          <View class="items-center justify-center py-12">
            <Text class="text-xs text-muted-foreground">暂无匹配的应用</Text>
          </View>
        ) : (
          filteredKeys().map((key) => <TrayAppRow appKey={key} />)
        )}
      </Scroll>

      {/* Footer Actions */}
      <View class="flex-row items-center justify-between border-t border-border/70 bg-card/70 px-3.5 py-2">
        <View
          role="button"
          onPress={() => {
            Window.get("tray-panel")?.close();
            if (props.onOpenMain) {
              props.onOpenMain();
            } else {
              const main = Window.get("main");
              if (main) {
                main.show();
                main.focus();
              }
            }
          }}
          class="rounded-lg px-2.5 py-1 hover:bg-muted/80"
        >
          <Text class="text-[11px] font-medium text-foreground">打开完整窗口</Text>
        </View>

        <View
          role="button"
          onPress={() => {
            clearAllRoutes();
            Application.quit();
          }}
          class="rounded-lg px-2.5 py-1 hover:bg-destructive/12"
        >
          <Text class="text-[11px] font-medium text-muted-foreground">退出</Text>
        </View>
      </View>
    </View>
  );
}
