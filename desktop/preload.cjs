const { contextBridge, ipcRenderer } = require("electron");

if (location.href === "kaia://app/") {
  contextBridge.exposeInMainWorld("kaiaProjectChat", {
    chooseFolder: (projectId) => ipcRenderer.invoke("project-chat:choose-folder", projectId ?? null),
    restoreFolder: (projectId) => ipcRenderer.invoke("project-chat:restore-folder", projectId ?? null),
    pickSource: () => ipcRenderer.invoke("project-chat:pick-source"),
    createProject: (values, source) => ipcRenderer.invoke("project-chat:create-project", values, source),
    propose: (id, model, task, history) => ipcRenderer.invoke("project-chat:propose", id, model, task, history),
    apply: (id, draft) => ipcRenderer.invoke("project-chat:apply", id, draft),
    discard: (id, draft) => ipcRenderer.invoke("project-chat:discard", id, draft),
  });
}
