# AudioRouter

基于 [Native Shell (`nsh`)](https://nsh.dev/) 与 macOS 原生 **Core Audio Process Taps**（macOS 14.2+）开发的单应用音频分流输出工具。

**无需安装虚拟声卡驱动**，直接将不同 App 的音频输出分别指定到不同的播放设备。例如：
- 让音乐软件（Apple Music / Spotify / 网易云音乐等）输出到 **蓝牙音箱**
- 同时让浏览器（Chrome / Safari）或会议软件（Zoom / 腾讯会议 / 飞书等）留在 **Mac 内置扬声器** 或 **另一副蓝牙耳机**

## 功能特性

- **按应用独立分流输出**：使用 macOS Core Audio `AudioHardwareCreateProcessTap` + `CATapMutedWhenTapped` + 私有 Aggregate Device，自动将目标应用的音频从系统默认设备静音并实时路由到你选定的输出设备。
- **自动识别浏览器/多进程 Helper**：自动将 Chrome / Safari / Electron 等应用的音频子进程归并到主应用下统一分流。
- **单应用独立音量与静音**：支持每个已分流应用的独立增益调节（`0%`–`200%`）、一键静音及实时电平条（VU Meter）。
- **顶部输出设备栏**：直观展示当前连接的所有音频输出设备（内置扬声器、蓝牙、USB、AirPlay、HDMI 等），点击即可切换系统默认输出，并显示每个设备当前的分流数量。
- **菜单栏常驻托盘**：通过 `nsh/desktop` 的 `Tray` 在 macOS 顶部菜单栏显示当前活跃分流数，支持一键恢复全部默认输出。
- **安全退出清理**：关闭/退出应用时自动销毁所有私有聚合设备与 Process Tap，确保不会残留静音状态。

## 项目结构

- [App.tsx](App.tsx) — 主窗口、自定义 macOS 标题栏、搜索筛选与菜单栏托盘
- [src/store.ts](src/store.ts) — 响应式状态管理与原生音频引擎桥接
- [src/types.ts](src/types.ts) — 设备/应用数据类型与辅助函数
- [src/components/DeviceBar.tsx](src/components/DeviceBar.tsx) — 顶部输出设备卡片栏
- [src/components/AppRouteRow.tsx](src/components/AppRouteRow.tsx) — 应用分流选择、独立音量与电平条
- [ext/audiorouter-native/src/lib.rs](ext/audiorouter-native/src/lib.rs) — NSH Rust 原生模块（`#[native_module("audiorouter-native")]`）
- [ext/audiorouter-native/src/macos_audio.m](ext/audiorouter-native/src/macos_audio.m) — macOS Core Audio Process Tap & Aggregate Device 实时音频路由实现

## 运行与打包

```bash
# 类型与原生模块检查
nsh check

# 运行测试
nsh test

# 启动开发运行（macOS 原生窗口）
nsh run

# 打包为独立 macOS .app
nsh package --target macos
```

## 权限说明

首次为应用开启分流输出时，macOS 会请求「**系统录音（System Audio Recording / Audio Capture）**」权限。如未弹窗或被拒绝，可点击应用顶部错误提示中的 **「打开系统设置授权」**，在 **系统设置 → 隐私与安全性 → 录屏与系统录音** 中勾选 `AudioRouter`。
