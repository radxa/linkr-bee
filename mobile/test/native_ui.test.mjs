import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { SystemBarsStyle } from "@capacitor/core";
import ts from "typescript";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const bootstrap = ts.transpileModule(read("../src/native-bootstrap.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function install(platform, { webView = 140, window = {}, setStyle, BleClient = {} } = {}) {
  const styles = [];
  const document = { documentElement: { lang: "en" } };
  const modules = {
    "@capacitor/core": {
      Capacitor: { getPlatform: () => platform, isNativePlatform: () => platform !== "web" },
      SystemBarsStyle,
      SystemBars: { setStyle: setStyle ?? (options => styles.push(options.style)) },
    },
    "@capacitor-community/bluetooth-le": { BleClient },
    "./mcp-native": { installLinkrMcpBridge() {} },
  };
  vm.runInNewContext(bootstrap, {
    document, window, exports: {}, require: name => modules[name],
    navigator: { language: "en-US", userAgent: `Mozilla/5.0 (Android; wv) Chrome/${webView}.0.0.0` },
  });
  return { document, window, styles };
}

for (const platform of ["android", "ios"]) {
  test(`${platform} exposes system bars before bootstrap yields and follows the page theme`, async () => {
    const { window, styles } = install(platform);
    const ui = window.LinkrNativeUi;
    assert.equal(typeof ui.setTheme, "function");
    assert.equal(window.LinkrNativeBle.platform, platform);
    await ui.setTheme("dark");
    await ui.setTheme("light");
    assert.deepEqual(styles, ["DARK", "LIGHT"]);
  });
}

test("Android keeps system colours when native padding owns the bars", async () => {
  const { window, styles } = install("android", { webView: 139 });
  await window.LinkrNativeUi.setTheme("dark");
  assert.deepEqual(styles, []);
});

test("browsers skip the bridge and an existing host keeps its hooks", () => {
  assert.equal(install("web").window.LinkrNativeUi, undefined);
  const setTheme = async () => {};
  const { window } = install("ios", { window: { LinkrNativeUi: { setTheme } } });
  assert.equal(window.LinkrNativeUi.setTheme, setTheme);
});

test("a native error is a promise rejection the page can catch", async () => {
  const { window } = install("ios", { setStyle() { throw Error("no bars"); } });
  await assert.rejects(window.LinkrNativeUi.setTheme("dark"), /no bars/);
});

test("the Android first-frame hint matches the terminal viewport", () => {
  const config = JSON.parse(read("../capacitor.config.json"));
  const viewport = read("../../web/index.html").match(/<meta name="viewport"[^>]+viewport-fit=([a-z]+)/);
  assert.equal(config.plugins.SystemBars.initialViewportFitValueHint, viewport[1]);
});

test("ArkWeb can move the stylesheet to index.html without losing the terminal font", async () => {
  const { build } = await import("vite");
  const { default: harmony } = await import("../../harmonyos/vite.config.mjs");
  // Compile just the shared CSS in memory, without the plugin that replaces rawfile/.
  const result = await build({
    configFile: false,
    logLevel: "silent",
    root: harmony.root,
    base: harmony.base,
    build: {
      ...harmony.build,
      write: false,
      rollupOptions: { input: join(harmony.root, "style.css") },
    },
  });
  const css = result.output.find(asset => asset.fileName.endsWith(".css"));
  const font = readFileSync(join(harmony.root, "fonts/linkr-legacy-computing.woff2"));
  assert.ok(css.source.includes(font.toString("base64")), "ArkWeb CSS must carry the fallback font");
});

test("the native picker follows the current page language before each scan", async () => {
  let labels;
  const dialogs = [];
  const { document, window } = install("ios", { BleClient: {
    async initialize() {},
    async setDisplayStrings(strings) { await Promise.resolve(); labels = { ...strings }; },
    async requestDevice() { dialogs.push(labels); return { deviceId: "bee" }; },
  } });
  for (const lang of ["en", "zh-CN", "en"]) {
    document.documentElement.lang = lang;
    await window.LinkrNativeBle.requestDevice({});
  }
  assert.deepEqual(dialogs[0], {
    scanning: "Scanning for Linkr Bee…", cancel: "Cancel",
    availableDevices: "Nearby Linkr Bee devices", noDeviceFound: "No devices found",
  });
  assert.deepEqual(dialogs[1], JSON.parse(read("../capacitor.config.json")).plugins.BluetoothLe.displayStrings);
  assert.deepEqual(dialogs[2], dialogs[0]);
});

test("missing or rejected picker labels do not block discovery or hide scan errors", async () => {
  for (const setDisplayStrings of [undefined, async () => { throw Error("unsupported"); }]) {
    const { window } = install("android", { BleClient: {
      async initialize() {},
      setDisplayStrings,
      async requestDevice() { throw Error("scan cancelled"); },
    } });
    await assert.rejects(window.LinkrNativeBle.requestDevice({}), /scan cancelled/);
  }
});
