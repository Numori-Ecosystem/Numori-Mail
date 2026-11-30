/**
 * The only bridge between the sandboxed renderer and the main process.
 *
 * Each function maps to one IPC channel with a fixed name; the renderer can
 * reach nothing else. Arguments are validated again in the main process
 * (mail/sessions.js), because a preload is not a security boundary on its own.
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform, // 'darwin' | 'win32' | 'linux'
  isElectron: true,
  mail: {
    open: (config) => ipcRenderer.invoke('mail:open', config),
    call: (sessionId, method, args) => ipcRenderer.invoke('mail:call', sessionId, method, args),
    idle: (sessionId, path) => ipcRenderer.invoke('mail:idle', sessionId, path),
    unidle: (sessionId, idleId) => ipcRenderer.invoke('mail:unidle', sessionId, idleId),
    close: (sessionId) => ipcRenderer.invoke('mail:close', sessionId),
    probeCertificate: (server) => ipcRenderer.invoke('mail:probeCertificate', server),
    discover: (email) => ipcRenderer.invoke('mail:discover', email),
    test: (config) => ipcRenderer.invoke('mail:test', config),
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('mail:event', listener)
      return () => ipcRenderer.removeListener('mail:event', listener)
    },
  },
})
