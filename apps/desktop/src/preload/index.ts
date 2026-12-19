// Preload (sandboxed, contextIsolation): the only bridge between renderer and main.
import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type BridgeStatus, type RisApi, type UpdateState } from '../shared/ipc'

const api: RisApi = {
  call: (rid, op, data) => ipcRenderer.invoke(IPC.call, { rid, op, data }),
  cancel: (rid) => ipcRenderer.send(IPC.cancel, rid),
  onEvent: (cb) => {
    const f = (_e: unknown, rid: string, event: unknown) => cb(rid, event)
    ipcRenderer.on(IPC.event, f)
    return () => ipcRenderer.removeListener(IPC.event, f)
  },
  onCommand: (cb) => {
    const f = (_e: unknown, id: string) => cb(id)
    ipcRenderer.on(IPC.command, f)
    return () => ipcRenderer.removeListener(IPC.command, f)
  },
  onBridgeDown: (cb) => {
    const f = (_e: unknown, s: BridgeStatus) => cb(s)
    ipcRenderer.on(IPC.down, f)
    return () => ipcRenderer.removeListener(IPC.down, f)
  },
  status: () => ipcRenderer.invoke(IPC.status),
  restart: () => ipcRenderer.invoke(IPC.restart),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  copy: (text) => ipcRenderer.invoke(IPC.clipboard, text),
  fetchPdf: (url) => ipcRenderer.invoke(IPC.fetchPdf, url),
  setTheme: (mode) => ipcRenderer.send(IPC.theme, mode),
  setContext: (ctx) => ipcRenderer.send(IPC.context, ctx),
  info: () => ipcRenderer.invoke(IPC.info),
  openNotices: () => ipcRenderer.invoke(IPC.openNotices),
  saveFile: (name, content) => ipcRenderer.invoke(IPC.saveFile, { name, content }),
  openFile: () => ipcRenderer.invoke(IPC.openFile),
  quit: () => ipcRenderer.send(IPC.quit),
  updateState: () => ipcRenderer.invoke(IPC.updateState),
  checkUpdate: () => ipcRenderer.invoke(IPC.updateCheck),
  setAutoUpdate: (on) => ipcRenderer.invoke(IPC.updateAuto, on),
  installUpdate: () => ipcRenderer.send(IPC.updateInstall),
  onUpdate: (cb) => {
    const f = (_e: unknown, s: UpdateState) => cb(s)
    ipcRenderer.on(IPC.updateChanged, f)
    return () => ipcRenderer.removeListener(IPC.updateChanged, f)
  }
}

contextBridge.exposeInMainWorld('ris', api)
