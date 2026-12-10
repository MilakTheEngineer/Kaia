const { contextBridge, ipcRenderer } = require("electron");

if (location.href === "kaia://app/workspace") {
  contextBridge.exposeInMainWorld("kaiaWorkspace", {
    state: () => ipcRenderer.invoke("workspace:state"),
    chooseFolder: () => ipcRenderer.invoke("workspace:choose-folder"),
    chooseFile: () => ipcRenderer.invoke("workspace:choose-file"),
    propose: (model, task) => ipcRenderer.invoke("workspace:propose", model, task),
    apply: (id) => ipcRenderer.invoke("workspace:apply", id),
    discard: () => ipcRenderer.invoke("workspace:discard"),
  });
}
