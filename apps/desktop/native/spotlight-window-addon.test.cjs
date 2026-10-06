const { app, BrowserWindow } = require("electron");
const { resolve } = require("node:path");

const nativeWindow = require(resolve(__dirname, "../out/main/supadrive-spotlight-window.node"));

app.whenReady().then(() => {
  const window = new BrowserWindow({ show: false, type: "panel" });
  const handle = window.getNativeWindowHandle();
  const disabled = nativeWindow.disableWindowAnimation(handle);
  const configured = nativeWindow.configureNonactivatingPanel(handle);
  const presented = nativeWindow.presentWithoutActivating(handle);
  window.destroy();
  const ok = disabled && configured && presented;
  process.stdout.write(`supadriveSpotlightNativeAddon=${ok ? "ready" : "failed"}\n`);
  app.exit(ok ? 0 : 1);
});
