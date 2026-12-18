import { accentColor, Image, Text, View } from "nsh";
import { Select, Slider } from "nsh/base";
import type { SelectItem } from "nsh/base";
import {
  beginSliderDrag,
  defaultDeviceName,
  devices,
  endSliderDrag,
  getAppSignal,
  routeAppToDevice,
  setAppVolume,
  setSelectOpen,
} from "../store";
import { appBadgeColor, appInitials, transportDotColor, transportLabel } from "../types";

const VU_THRESHOLDS = [0.06, 0.14, 0.24, 0.36, 0.5, 0.65, 0.8, 0.94];

function SegmentedVuMeter(props: { level: () => number; muted: () => boolean }) {
  return (
    <View class="flex-row items-center gap-[2px] h-3">
      {VU_THRESHOLDS.map((th, idx) => {
        const active = !props.muted() && props.level() >= th;
        const barColor =
          idx >= 6 ? "#FF3B30" : idx >= 4 ? "#FF9500" : "#34C759";
        return (
          <View
            class="w-[3px] rounded-full"
            style={{
              height: 6 + idx,
              backgroundColor: active ? barColor : "rgba(142,142,147,0.22)",
            }}
          />
        );
      })}
    </View>
  );
}

export function AppRouteRow(props: { appKey: string }) {
  const appSig = getAppSignal(props.appKey);
  if (!appSig) return null;

  const initial = appSig();
  const badgeBg = appBadgeColor(initial.name);
  const initials = appInitials(initial.name);
  const accent = () => accentColor() || "#007AFF";

  return (
    <View
      dragValue={{ type: "app-route", appKey: props.appKey, name: initial.name }}
      dragPreview={
        <View
          class="flex-row items-center gap-2.5 rounded-xl border bg-card px-3 py-2 shadow-lg"
          style={{ borderColor: accent() }}
        >
          {initial.iconUri ? (
            <Image src={initial.iconUri} class="h-6 w-6 rounded-md" />
          ) : (
            <View
              class="h-6 w-6 rounded-md items-center justify-center"
              style={{ backgroundColor: badgeBg }}
            >
              <Text class="text-[10px] font-bold" style={{ color: "#ffffff" }}>
                {initials}
              </Text>
            </View>
          )}
          <Text class="text-xs font-semibold text-foreground">{initial.name}</Text>
          <Text class="text-[11px] text-muted-foreground">拖至目标设备</Text>
        </View>
      }
      onAuxClick={() => {
        if (appSig().routedDeviceUid) {
          routeAppToDevice(props.appKey, "default");
        }
      }}
      class={
        appSig().routedDeviceUid.length > 0
          ? "rounded-2xl border bg-card px-4 py-3.5 gap-3 shadow-xs data-dragging:opacity-45"
          : "rounded-2xl border border-border/65 bg-card/85 px-4 py-3.5 gap-3 hover:border-border hover:bg-card data-dragging:opacity-45"
      }
      style={
        appSig().routedDeviceUid.length > 0
          ? { borderColor: accent() }
          : undefined
      }
    >
      {/* Top Row: App Identity + Output Device Control */}
      <View class="flex-row items-center justify-between gap-3">
        <View class="flex-row items-center gap-3 flex-1 min-w-0">
          {appSig().iconUri ? (
            <Image src={appSig().iconUri} class="h-10 w-10 rounded-[10px]" />
          ) : (
            <View
              class="h-10 w-10 rounded-[10px] items-center justify-center"
              style={{ backgroundColor: badgeBg }}
            >
              <Text class="text-sm font-bold" style={{ color: "#ffffff" }}>
                {initials}
              </Text>
            </View>
          )}

          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-2">
              <Text class="text-[14px] font-semibold text-foreground truncate">
                {appSig().name}
              </Text>
              {appSig().isPlaying ? (
                <View class="flex-row items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5">
                  <View class="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  <Text class="text-[10px] font-semibold text-emerald-600">
                    播放中
                  </Text>
                </View>
              ) : null}
              {appSig().routedDeviceUid && appSig().routeStatus === "active" ? (
                <View
                  class="rounded-full px-2 py-0.5"
                  style={{ backgroundColor: accent() }}
                >
                  <Text class="text-[10px] font-semibold" style={{ color: "#ffffff" }}>
                    已分流
                  </Text>
                </View>
              ) : null}
              {appSig().routedDeviceUid && appSig().routeStatus === "waiting" ? (
                <View class="rounded-full bg-amber-500/15 px-2 py-0.5">
                  <Text class="text-[10px] font-semibold text-amber-600">
                    等待发声
                  </Text>
                </View>
              ) : null}
            </View>

            <Text class="text-[11px] text-muted-foreground/85 truncate">
              {appSig().bundleId || `PID ${appSig().pid}`}
            </Text>
          </View>
        </View>

        {/* Clean single output control: Segmented pills for 2..4 devices, Select dropdown for 5+ or 1 */}
        {devices().length >= 2 && devices().length <= 4 ? (
          <View class="flex-row items-center gap-1 rounded-xl bg-muted/60 p-1">
            <View
              role="button"
              onPress={() => routeAppToDevice(props.appKey, "default")}
              class={
                !appSig().routedDeviceUid
                  ? "rounded-lg bg-card px-2.5 py-1.5 shadow-xs"
                  : "rounded-lg px-2.5 py-1.5 hover:bg-card/60 active:bg-card/80"
              }
            >
              <Text
                class={
                  !appSig().routedDeviceUid
                    ? "text-[11px] font-semibold text-foreground"
                    : "text-[11px] font-medium text-muted-foreground"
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
                      ? "flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5 shadow-xs max-w-[130px]"
                      : "flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5 hover:bg-card/60 active:bg-card/80 max-w-[130px]"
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
                        ? "text-[11px] font-semibold truncate"
                        : "text-[11px] font-medium text-foreground truncate"
                    }
                    style={selected ? { color: "#ffffff" } : undefined}
                  >
                    {dev.name}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : (
          <View class="w-[244px]">
            {(() => {
              const app = appSig();
              const devList = devices();
              const isRouted = app.routedDeviceUid.length > 0;
              const currentValue = isRouted ? app.routedDeviceUid : "default";
              const selectedDevice = devList.find((d) => d.uid === app.routedDeviceUid);
              const triggerTitle = selectedDevice
                ? `${selectedDevice.name} · ${transportLabel(selectedDevice.transport)}`
                : `默认 · ${defaultDeviceName()}`;

              const selectItems: SelectItem[] = [
                {
                  value: "default",
                  title: `默认 · ${defaultDeviceName()}`,
                },
                ...devList.map((dev) => ({
                  value: dev.uid,
                  title: `${dev.name} · ${transportLabel(dev.transport)}${dev.isDefault ? " (默认)" : ""}`,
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
                  popupClass="rounded-xl border border-border bg-popover p-1.5 shadow-lg"
                  listClass="max-h-[260px]"
                  itemClass="rounded-lg px-2.5 py-2 text-xs text-popover-foreground focus:bg-accent selected:font-semibold"
                  trigger={
                    <View
                      class={
                        isRouted
                          ? "flex-row items-center justify-between gap-2 rounded-xl border bg-background px-3 py-2 active:bg-muted/50"
                          : "flex-row items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2 hover:border-foreground/30 active:bg-muted/50"
                      }
                      style={isRouted ? { borderColor: accent() } : undefined}
                    >
                      <Text class="text-xs font-medium text-foreground flex-1 truncate">
                        {triggerTitle}
                      </Text>
                      <Text class="text-[10px] text-muted-foreground">▾</Text>
                    </View>
                  }
                />
              );
            })()}
          </View>
        )}
      </View>

      {/* Per-App Audio Controls Dock (Volume + Mute + Segmented VU Meter + Reset) */}
      {appSig().routedDeviceUid.length > 0 ? (
        <View class="flex-row items-center gap-3 pt-2.5 border-t border-border/50">
          <View
            role="button"
            accessibilityLabel={appSig().muted ? "取消静音" : "静音此应用"}
            onPress={() => setAppVolume(props.appKey, appSig().volume, !appSig().muted)}
            class={
              appSig().muted
                ? "rounded-lg bg-destructive/12 px-2.5 py-1 active:bg-destructive/20"
                : "rounded-lg bg-muted/75 px-2.5 py-1 hover:bg-muted active:bg-muted"
            }
          >
            <Text
              class={
                appSig().muted
                  ? "text-[11px] font-semibold text-destructive"
                  : "text-[11px] font-medium text-foreground"
              }
            >
              {appSig().muted ? "已静音" : "静音"}
            </Text>
          </View>

          <View class="flex-1 flex-row items-center gap-2.5">
            <Slider
              class="flex-1"
              min={0}
              max={200}
              step={1}
              value={Math.round((appSig().muted ? 0 : appSig().volume) * 100)}
              accessibilityLabel={`${appSig().name} 音量`}
              trackClass="h-6 justify-center"
              indicatorClass="h-1.5 rounded-full bg-muted"
              rangeClass="rounded-full"
              rangeStyle={{ backgroundColor: accent() }}
              thumbClass="size-4 rounded-full border border-border/80 shadow-sm"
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
              accessibilityLabel="重置音量为 100%"
              onPress={() => setAppVolume(props.appKey, 1.0, false)}
              class="w-11 items-end rounded-md px-1 py-0.5 hover:bg-muted/70"
            >
              <Text class="text-[11px] font-semibold text-muted-foreground">
                {`${Math.round((appSig().muted ? 0 : appSig().volume) * 100)}%`}
              </Text>
            </View>
          </View>

          <SegmentedVuMeter
            level={() => appSig().peakLevel}
            muted={() => appSig().muted}
          />

          <View
            role="button"
            accessibilityLabel="恢复默认输出"
            onPress={() => routeAppToDevice(props.appKey, "default")}
            class="rounded-lg px-2 py-1 hover:bg-muted/80 active:bg-muted"
          >
            <Text class="text-[11px] font-medium text-muted-foreground">恢复默认</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}
