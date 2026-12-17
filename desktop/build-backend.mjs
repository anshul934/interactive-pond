import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = fileURLToPath(new URL(".", import.meta.url));
const appDir = resolve(desktopDir, "..");
const roomsenseDir = resolve(
  process.env.ROOMSENSE_DIR || resolve(appDir, "..", "roomsense")
);
const packagedDir = resolve(desktopDir, "packaged");
const distDir = resolve(packagedDir, "pyinstaller-dist");
const workDir = resolve(packagedDir, "pyinstaller-work");
const specDir = resolve(packagedDir, "spec");
const staticDir = resolve(roomsenseDir, "roomsense", "static");
const python = process.env.PYTHON || "python";
const dataSeparator = process.platform === "win32" ? ";" : ":";

mkdirSync(packagedDir, { recursive: true });
copyFileSync(resolve(roomsenseDir, "config.json"), resolve(packagedDir, "default-config.json"));

const args = [
  "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir",
  "--name", "RoomSense", "--distpath", distDir,
  "--workpath", workDir, "--specpath", specDir,
  "--paths", roomsenseDir,
  "--add-data", `${staticDir}${dataSeparator}roomsense/static`,
  "--collect-all", "numpy",
  "--collect-all", "websockets",
  "--collect-all", "pythonosc",
  resolve(desktopDir, "roomsense_entry.py")
];
const result = spawnSync(python, args, { cwd: roomsenseDir, stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

console.log(`RoomSense backend packaged: ${resolve(distDir, "RoomSense")}`);
