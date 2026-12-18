import { test, expect, open } from "nsh/test";
import { AudioEngine } from "audiorouter-native";

test("AudioEngine lists devices and apps as valid JSON", () => {
  const devices = JSON.parse(AudioEngine.listDevicesJson());
  const apps = JSON.parse(AudioEngine.listAppsJson());
  expect(Array.isArray(devices)).toBe(true);
  expect(Array.isArray(apps)).toBe(true);
});

test("AudioEngine reports macOS Core Audio Process Tap support", () => {
  expect(typeof AudioEngine.isSupported()).toBe("boolean");
});

test("App list scroll view scrolls down, back up, and resets on filter switch", async () => {
  const app = await open("./App.tsx", {
    width: 820,
    height: 640,
    platform: "macos",
  });

  const beforeTree = JSON.stringify(app.layoutTree());
  await app.wheel("id:app-list-scroll", { y: 300 });
  const scrolledDownTree = JSON.stringify(app.layoutTree());
  expect(scrolledDownTree).not.toBe(beforeTree);

  await app.wheel("id:app-list-scroll", { y: -300 });
  const scrolledUpTree = JSON.stringify(app.layoutTree());
  expect(scrolledUpTree).toBe(beforeTree);

  // Scroll down again, then switch filter tab and confirm list resets cleanly
  await app.wheel("id:app-list-scroll", { y: 240 });
  await app.press("text:音频应用");
  await app.press("text:全部应用");
  const afterFilterTree = JSON.stringify(app.layoutTree());
  expect(afterFilterTree).toBe(beforeTree);
});
