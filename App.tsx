import { accentColor, effect, Image, mount, Scroll, signal, Text, View, type Bounds, type Point, type ScrollRef, type Size } from "nsh";
import { Input } from "nsh/base";
import { Application, displays, isAvailable, titleBar, Tray, Window } from "nsh/desktop";
import appIcon from "./assets/app-icon.png";
import trayIcon from "./assets/tray-icon.svg";
import { AppRouteRow } from "./src/components/AppRouteRow";
import { DeviceBar } from "./src/components/DeviceBar";
import { TrayPopover } from "./src/components/TrayPopover";
import {
  clearAllRoutes,
  dismissError,
  errorBanner,
  filterMode,
  getAppSignal,
  isSupported,
  needsPermission,
  openAudioPrivacySettings,
  refreshAudioState,
  routedCount,
  searchQuery,
  setFilterMode,
  setSearchQuery,
  startPolling,
  visibleAppKeys,
  type FilterMode,
} from "./src/store";

function FilterSegmented(props: { mode: FilterMode; label: () => string; onSelect?: () => void }) {
  const active = () => filterMode() === props.mode;
  return (
    <View
      role="button"
      onPress={() => {
        setFilterMode(props.mode);
        props.onSelect?.();
      }}
      class={
        active()
          ? "rounded-lg bg-card px-3 py-1.5 shadow-xs"
          : "rounded-lg px-3 py-1.5 hover:bg-card/50 active:bg-card/70"
      }
    >
      <Text
        class={
          active()
            ? "text-xs font-semibold text-foreground"
            : "text-xs font-medium text-muted-foreground"
        }
      >
        {props.label()}
      </Text>
    </View>
  );
}

const TRAY_POPOVER_SIZE: Size = { width: 380, height: 500 };
const mainWindowOpen = signal(true);

export function openMainWindow() {
  mainWindowOpen.set(true);
  setTimeout(() => {
    const win = Window.get("main");
    if (win) {
      win.show();
      win.focus();
    }
  }, 16);
}

function atIcon(iconBounds: Bounds, size: Size): Point {
  const inside = (b: Bounds, p: Point) =>
    p.x >= b.origin.x &&
    p.x < b.origin.x + b.size.width &&
    p.y >= b.origin.y &&
    p.y < b.origin.y + b.size.height;
  const display = displays().find((d) => inside(d.bounds, iconBounds.origin)) ?? displays()[0];
  if (!display) {
    return { x: iconBounds.origin.x, y: iconBounds.origin.y + iconBounds.size.height + 6 };
  }
  const area = display.visibleBounds;
  const below = iconBounds.origin.y < area.origin.y + area.size.height / 2;
  const x = iconBounds.origin.x + (iconBounds.size.width - size.width) / 2;
  const y = below
    ? iconBounds.origin.y + iconBounds.size.height + 6
    : iconBounds.origin.y - size.height - 6;
  const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);
  return {
    x: clamp(x, area.origin.x + 8, area.origin.x + area.size.width - size.width - 8),
    y: clamp(y, area.origin.y + 4, area.origin.y + area.size.height - size.height - 4),
  };
}

function toggleTrayPopover(bounds: Bounds | null) {
  const existing = Window.get("tray-panel");
  if (existing) {
    existing.close();
    return;
  }
  refreshAudioState(false);
  if (!bounds) {
    openMainWindow();
    return;
  }
  const win = Window.open(() => <TrayPopover onOpenMain={openMainWindow} />, {
    id: "tray-panel",
    kind: "popup",
    defaultSize: TRAY_POPOVER_SIZE,
    defaultPosition: atIcon(bounds, TRAY_POPOVER_SIZE),
    closeOnBlur: true,
    closeOnEscape: true,
  });
  win.show();
  win.focus();
}

function setupTrayAndLifecycle() {
  if (!isAvailable) return;

  effect(() => {
    const count = routedCount();
    Tray.set({
      icon: trayIcon,
      tooltip: count > 0 ? `AudioRouter · ${count} 个应用已分流` : "AudioRouter · 音频分流输出",
      title: count > 0 ? [{ text: ` ${count}` }] : undefined,
      menu: [
        {
          label: "打开主窗口",
          onSelect: () => {
            Window.get("tray-panel")?.close();
            openMainWindow();
          },
        },
        { type: "separator" },
        {
          label: `恢复全部默认输出 (${count})`,
          disabled: count === 0,
          onSelect: () => clearAllRoutes(),
        },
        {
          label: "刷新设备与应用列表",
          onSelect: () => refreshAudioState(true),
        },
        { type: "separator" },
        { role: "quit" },
      ],
      onClick: ({ bounds }) => {
        toggleTrayPopover(bounds);
      },
    });
  });

  Application.on("quitRequest", () => {
    clearAllRoutes();
  });
}

function AudioRouterApp() {
  startPolling();
  let listScrollRef: ScrollRef | null = null;

  const scrollToTop = () => {
    listScrollRef?.scrollTo({ y: 0, animated: true });
  };

  const activeKeys = () =>
    visibleAppKeys().filter((k) => {
      const a = getAppSignal(k)?.();
      return a ? a.routedDeviceUid.length > 0 || a.isPlaying || a.hasAudioProcess : false;
    });

  const otherKeys = () =>
    visibleAppKeys().filter((k) => {
      const a = getAppSignal(k)?.();
      return a ? !(a.routedDeviceUid.length > 0 || a.isPlaying || a.hasAudioProcess) : false;
    });

  const showSections = () =>
    filterMode() === "all" &&
    searchQuery().trim().length === 0 &&
    activeKeys().length > 0 &&
    otherKeys().length > 0;

  return (
    <View class="flex-1 bg-background">
      {/* Custom macOS Unified Title Bar */}
      <View
        desktop={{ windowDrag: true }}
        macos={{ backdrop: { material: "headerView", blending: "withinWindow", state: "active" } }}
        class="h-[52px] flex-row items-center justify-between border-b border-border/70 bg-card/75 pr-4"
        style={{
          paddingLeft: isAvailable ? titleBar().left + 12 : 16,
        }}
      >
        <View class="flex-row items-center gap-2.5">
          <Image src={appIcon} class="h-6 w-6 rounded-md" />
          <Text class="text-[14px] font-bold text-foreground">AudioRouter</Text>
          {routedCount() > 0 ? (
            <View
              class="rounded-full px-2 py-0.5"
              style={{ backgroundColor: accentColor() || "#007AFF" }}
            >
              <Text class="text-[10px] font-semibold" style={{ color: "#ffffff" }}>
                {`${routedCount()} 路分流中`}
              </Text>
            </View>
          ) : (
            <View class="rounded-full bg-muted px-2 py-0.5">
              <Text class="text-[10px] font-medium text-muted-foreground">
                系统默认模式
              </Text>
            </View>
          )}
        </View>

        <View desktop={{ windowDrag: false }} class="flex-row items-center gap-2">
          {routedCount() > 0 ? (
            <View
              role="button"
              onPress={() => clearAllRoutes()}
              class="rounded-lg border border-border/80 bg-background/90 px-2.5 py-1.5 hover:bg-muted active:bg-muted"
            >
              <Text class="text-xs font-medium text-foreground">全部重置</Text>
            </View>
          ) : null}
          <View
            role="button"
            onPress={() => refreshAudioState(true)}
            class="rounded-lg border border-border/80 bg-background/90 px-2.5 py-1.5 hover:bg-muted active:bg-muted"
          >
            <Text class="text-xs font-medium text-foreground">刷新排序</Text>
          </View>
        </View>
      </View>

      {/* Unsupported OS Notice */}
      {!isSupported ? (
        <View class="mx-5 mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3">
          <Text class="text-xs font-medium text-amber-700">
            当前系统不支持 macOS Core Audio Process Taps（需要 macOS 14.2 及以上版本）。
          </Text>
        </View>
      ) : null}

      {/* Error / Permission Banner */}
      {errorBanner() ? (
        <View class="mx-5 mt-3 flex-row items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5">
          <Text class="flex-1 text-xs text-destructive">{errorBanner()}</Text>
          <View class="flex-row items-center gap-2">
            {needsPermission() ? (
              <View
                role="button"
                onPress={() => openAudioPrivacySettings()}
                class="rounded-lg bg-destructive px-2.5 py-1"
              >
                <Text class="text-xs font-semibold" style={{ color: "#ffffff" }}>
                  打开系统设置授权
                </Text>
              </View>
            ) : null}
            <View
              role="button"
              onPress={() => dismissError()}
              class="rounded-lg px-2 py-1 hover:bg-destructive/15"
            >
              <Text class="text-xs text-destructive">关闭</Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* Output Devices Strip */}
      <DeviceBar />

      {/* Search & macOS Segmented Filter Toolbar */}
      <View class="flex-row items-center justify-between gap-3 px-5 py-3">
        <View class="flex-1 max-w-[300px] flex-row items-center rounded-xl border border-border/80 bg-card/90 px-3">
          <Input
            value={searchQuery()}
            placeholder="搜索应用名称或 Bundle ID..."
            onChange={({ value }) => {
              setSearchQuery(value);
              scrollToTop();
            }}
            class="flex-1 py-1.5 text-xs text-foreground"
          />
          {searchQuery().length > 0 ? (
            <View
              role="button"
              accessibilityLabel="清空搜索"
              onPress={() => setSearchQuery("")}
              class="rounded-full bg-muted px-1.5 py-0.5"
            >
              <Text class="text-[10px] font-semibold text-muted-foreground">×</Text>
            </View>
          ) : null}
        </View>

        <View class="flex-row items-center gap-0.5 rounded-xl bg-muted/65 p-1">
          <FilterSegmented mode="all" label={() => "全部应用"} onSelect={scrollToTop} />
          <FilterSegmented mode="playing" label={() => "音频应用"} onSelect={scrollToTop} />
          <FilterSegmented mode="routed" label={() => `已分流 (${routedCount()})`} onSelect={scrollToTop} />
        </View>
      </View>

      {/* Running Apps List: edge-aligned scrollbar, unclipped shadows, grouped sections */}
      <Scroll
        testID="app-list-scroll"
        ref={(node) => {
          listScrollRef = node;
        }}
        class="flex-1"
        contentClass="px-5 pt-1 pb-6 gap-2.5"
        scrollbarInset={{ top: 6, bottom: 8 }}
      >
        {visibleAppKeys().length === 0 ? (
          <View class="items-center justify-center rounded-2xl border border-dashed border-border py-14 gap-1.5">
            <Text class="text-sm font-medium text-foreground">没有匹配的应用</Text>
            <Text class="text-xs text-muted-foreground">
              尝试切换筛选条件，或打开音乐、浏览器、会议软件后点击刷新
            </Text>
          </View>
        ) : showSections() ? (
          <>
            <View class="flex-row items-center justify-between pt-0.5 pb-0.5">
              <Text class="text-[11px] font-semibold text-muted-foreground">
                {`活跃与已分流 (${activeKeys().length})`}
              </Text>
            </View>
            {activeKeys().map((key) => (
              <AppRouteRow appKey={key} />
            ))}
            <View class="flex-row items-center justify-between pt-2.5 pb-0.5">
              <Text class="text-[11px] font-semibold text-muted-foreground">
                {`其他运行中的应用 (${otherKeys().length})`}
              </Text>
            </View>
            {otherKeys().map((key) => (
              <AppRouteRow appKey={key} />
            ))}
          </>
        ) : (
          visibleAppKeys().map((key) => <AppRouteRow appKey={key} />)
        )}
      </Scroll>

      {/* Footer Tip */}
      <View class="flex-row items-center justify-between border-t border-border bg-card/50 px-5 py-2">
        <Text class="text-[11px] text-muted-foreground">
          提示：可直接拖拽应用卡片到顶部设备完成分流，或中键点击已分流应用快速重置
        </Text>
        <Text class="text-[11px] text-muted-foreground">
          Core Audio Process Tap · 无需虚拟声卡
        </Text>
      </View>
    </View>
  );
}

mount(() => {
  setupTrayAndLifecycle();
  return (
    <Window
      id="main"
      title="AudioRouter"
      open={mainWindowOpen()}
      onOpenChange={({ open }) => mainWindowOpen.set(open)}
      defaultSize={{ width: 820, height: 640 }}
      minSize={{ width: 640, height: 480 }}
      titleBar={{ style: "hidden", height: 52 }}
      closeOnPress={false}
      onClosePress={() => {
        mainWindowOpen.set(false);
      }}
    >
      <AudioRouterApp />
    </Window>
  );
});
