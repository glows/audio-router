import { accentColor, Scroll, Text, View } from "nsh";
import {
  devices,
  routeAppToDevice,
  routedByDevice,
  switchSystemDefaultDevice,
} from "../store";
import { formatSampleRate, transportDotColor, transportLabel } from "../types";

interface DragAppPayload {
  type: "app-route";
  appKey: string;
  name: string;
}

function isDragAppPayload(value: unknown): value is DragAppPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>).type === "app-route" &&
    typeof (value as Record<string, unknown>).appKey === "string"
  );
}

export function DeviceBar() {
  const accent = () => accentColor() || "#007AFF";

  return (
    <View class="gap-2 border-b border-border/70 bg-muted/25 py-3.5">
      <View class="flex-row items-center justify-between px-5">
        <View class="flex-row items-center gap-2">
          <Text class="text-[11px] font-semibold tracking-wide text-muted-foreground">
            输出设备
          </Text>
          <View class="rounded-full bg-muted px-1.5 py-0.5">
            <Text class="text-[10px] font-semibold text-muted-foreground">
              {`${devices().length}`}
            </Text>
          </View>
        </View>
        <Text class="text-[11px] text-muted-foreground/80">
          点击切换默认 · 拖放应用卡片至此分流
        </Text>
      </View>

      <Scroll
        horizontal
        scrollbar={false}
        contentClass="flex-row gap-2.5 px-5 py-0.5"
      >
        {devices().map((dev) => {
            const count = () => routedByDevice()[dev.uid] || 0;
            const isDefault = dev.isDefault;
            return (
              <View
                role="button"
                accessibilityLabel={`切换默认输出到 ${dev.name}，或拖放应用到此设备`}
                canDrop={(val) => isDragAppPayload(val)}
                onDrop={({ value }) => {
                  if (isDragAppPayload(value)) {
                    routeAppToDevice(value.appKey, dev.uid);
                  }
                }}
                onPress={() => {
                  if (!isDefault) switchSystemDefaultDevice(dev.uid);
                }}
                class={
                  isDefault
                    ? "min-w-[196px] rounded-xl border bg-card px-3.5 py-2.5 shadow-xs data-drag-over:scale-[1.02] data-drag-over:bg-primary/15"
                    : "min-w-[196px] rounded-xl border border-border/70 bg-card/85 px-3.5 py-2.5 hover:border-foreground/25 hover:bg-card active:bg-muted/50 data-drag-over:border-2 data-drag-over:border-primary data-drag-over:bg-primary/10 data-drag-over:scale-[1.02]"
                }
                style={isDefault ? { borderColor: accent() } : undefined}
              >
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <View
                      class="h-2 w-2 rounded-full"
                      style={{ backgroundColor: transportDotColor(dev.transport) }}
                    />
                    <Text class="text-[13px] font-semibold text-foreground flex-1 truncate">
                      {dev.name}
                    </Text>
                  </View>
                  {isDefault ? (
                    <View
                      class="rounded-full px-2 py-0.5"
                      style={{ backgroundColor: accent() }}
                    >
                      <Text class="text-[10px] font-semibold" style={{ color: "#ffffff" }}>
                        默认
                      </Text>
                    </View>
                  ) : null}
                </View>

                <View class="mt-2 flex-row items-center justify-between gap-2">
                  <Text class="text-[11px] text-muted-foreground">
                    {`${transportLabel(dev.transport)} · ${formatSampleRate(dev.sampleRate)} · ${dev.channels}ch`}
                  </Text>
                  {count() > 0 ? (
                    <View class="rounded-full bg-emerald-500/15 px-2 py-0.5">
                      <Text class="text-[10px] font-semibold text-emerald-600">
                        {`${count()} 路`}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })}
      </Scroll>
    </View>
  );
}
