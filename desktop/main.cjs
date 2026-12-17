const { app, BrowserWindow, ipcMain, screen } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

let setupWindow;
let pondWindow;
let backend;
let calibration;

const appDir = app.getAppPath();
const configPath = path.join(app.getPath("userData"), "config.json");

function defaultConfigPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "default-config.json")
    : path.resolve(appDir, "..", "roomsense", "config.json");
}

function readConfig() {
  if (!fs.existsSync(configPath)) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.copyFileSync(defaultConfigPath(), configPath);
  }
  return JSON.parse(fs.readFileSync(configPath, "utf8"));
}

function saveConfig(values) {
  const config = readConfig();
  if (!config.radars?.length) throw new Error("Config must contain at least one radar.");
  if (!values.host.trim()) throw new Error("Radar host cannot be empty.");
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("TCP port must be 1–65535.");
  Object.assign(config.radars[0], {
    tcp_host: values.host.trim(),
    tcp_port: port,
    flip_x: Boolean(values.flipX)
  });
  const temporary = `${configPath}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  fs.renameSync(temporary, configPath);
  return config;
}

function backendCommand(args) {
  if (app.isPackaged) {
    return {
      command: path.join(process.resourcesPath, "roomsense",
        process.platform === "win32" ? "RoomSense.exe" : "RoomSense"),
      args: ["--config", configPath, ...args],
      cwd: process.resourcesPath
    };
  }
  const roomsenseDir = path.resolve(appDir, "..", "roomsense");
  return {
    command: process.env.PYTHON || "python",
    args: ["-m", "roomsense", "--config", configPath, ...args],
    cwd: roomsenseDir
  };
}

function spawnBackend(args, isCalibration = false) {
  const spec = backendCommand(args);
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    windowsHide: true,
    stdio: isCalibration ? ["pipe", "pipe", "pipe"] : "ignore"
  });
  child.on("error", error => {
    sendCalibrationText(`\nUnable to start RoomSense: ${error.message}\n`);
  });
  if (isCalibration) {
    calibration = child;
    child.stdout.on("data", data => sendCalibrationText(data.toString()));
    child.stderr.on("data", data => sendCalibrationText(data.toString()));
    child.on("close", code => {
      calibration = null;
      sendCalibrationText(`\nCalibration process finished (${code === 0 ? "success" : `exit ${code}`}).\n`);
      setupWindow?.webContents.send("calibration-finished", { success: code === 0 });
    });
  } else {
    backend = child;
    child.on("close", () => {
      if (backend === child) backend = null;
    });
  }
  return child;
}

function sendCalibrationText(text) {
  if (setupWindow && !setupWindow.isDestroyed()) {
    setupWindow.webContents.send("calibration-output", text);
  }
}

function stopBackend() {
  if (backend && !backend.killed) backend.kill();
  backend = null;
}

function waitForPort(port, child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (child.exitCode !== null) return reject(new Error("RoomSense stopped before its feed became ready."));
      const socket = net.createConnection({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() >= deadline) reject(new Error(`RoomSense feed did not open on port ${port}.`));
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

async function createPondWindow(displayIndex, wsPort) {
  const displays = screen.getAllDisplays();
  const display = displays[Number(displayIndex)] || screen.getPrimaryDisplay();
  if (pondWindow && !pondWindow.isDestroyed()) {
    pondWindow.focus();
    return pondWindow;
  }

  pondWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    fullscreen: true,
    autoHideMenuBar: true,
    backgroundColor: "#031820",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  pondWindow.webContents.setWindowOpenHandler(({ url }) => url === "about:blank"
    ? {
      action: "allow",
      overrideBrowserWindowOptions: {
        width: 1100,
        height: 850,
        autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
      }
    }
    : { action: "deny" });
  pondWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F11") {
      event.preventDefault();
      pondWindow.setFullScreen(!pondWindow.isFullScreen());
    } else if (input.key === "Escape" && pondWindow.isFullScreen()) {
      event.preventDefault();
      pondWindow.setFullScreen(false);
    }
  });
  pondWindow.on("closed", () => { pondWindow = null; });
  await pondWindow.loadFile(path.join(appDir, "serene_webgl_koi_pond_simulation.html"), {
    query: { desktop: "1", roomsense: `ws://127.0.0.1:${wsPort}` }
  });
  return pondWindow;
}

function createSetupWindow() {
  setupWindow = new BrowserWindow({
    width: 960,
    height: 820,
    minWidth: 700,
    minHeight: 640,
    autoHideMenuBar: true,
    backgroundColor: "#071820",
    webPreferences: {
      preload: path.join(appDir, "desktop", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  setupWindow.loadFile(path.join(appDir, "desktop", "setup.html"));
  setupWindow.on("closed", () => { setupWindow = null; });
}

ipcMain.handle("load-config", () => readConfig());
ipcMain.handle("save-config", (_event, values) => saveConfig(values));
ipcMain.handle("list-displays", () => screen.getAllDisplays().map((display, index) => ({
  index,
  label: `Display ${index + 1}${display.id === screen.getPrimaryDisplay().id ? " (primary)" : ""} — ${display.bounds.width}×${display.bounds.height}`
})));
ipcMain.handle("start-pond", async (_event, displayIndex) => {
  if (calibration) throw new Error("Wait for calibration to finish before starting the pond.");
  const config = readConfig();
  const child = backend && !backend.killed ? backend : spawnBackend([]);
  await waitForPort(config.web.ws_port, child);
  await createPondWindow(displayIndex, config.web.ws_port);
  return true;
});
ipcMain.handle("calibrate", async (_event, mode) => {
  if (!["--calibrate", "--calibrate-projection"].includes(mode)) {
    throw new Error("Unknown calibration mode.");
  }
  if (calibration) throw new Error("A calibration is already running.");
  stopBackend();
  const child = spawnBackend([mode], true);
  return new Promise((resolve, reject) => {
    child.once("spawn", () => resolve(true));
    child.once("error", reject);
  });
});
ipcMain.on("calibration-input", (_event, line) => {
  if (calibration && typeof line === "string") calibration.stdin.write(`${line}\n`);
});

app.whenReady().then(createSetupWindow);
app.on("before-quit", () => {
  if (calibration && !calibration.killed) calibration.kill();
  stopBackend();
});
