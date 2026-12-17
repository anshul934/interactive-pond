const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopApp", {
  loadConfig: () => ipcRenderer.invoke("load-config"),
  saveConfig: values => ipcRenderer.invoke("save-config", values),
  displays: () => ipcRenderer.invoke("list-displays"),
  startPond: displayIndex => ipcRenderer.invoke("start-pond", displayIndex),
  calibrate: mode => ipcRenderer.invoke("calibrate", mode),
  sendCalibrationInput: line => ipcRenderer.send("calibration-input", line),
  onCalibrationOutput: callback => {
    const listener = (_event, text) => callback(text);
    ipcRenderer.on("calibration-output", listener);
    return () => ipcRenderer.removeListener("calibration-output", listener);
  },
  onCalibrationFinished: callback => {
    const listener = (_event, result) => callback(result);
    ipcRenderer.on("calibration-finished", listener);
    return () => ipcRenderer.removeListener("calibration-finished", listener);
  }
});
