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
  app: {
    /** mailto: links that arrived before the page was ready; marks it ready for more. */
    takeMailto: () => ipcRenderer.invoke('app:takeMailto'),
    onMailto: (callback) => {
      const listener = (_event, url) => callback(url)
      ipcRenderer.on('app:mailto', listener)
      return () => ipcRenderer.removeListener('app:mailto', listener)
    },
    isDefaultMailApp: () => ipcRenderer.invoke('app:isDefaultMailApp'),
    setDefaultMailApp: (on) => ipcRenderer.invoke('app:setDefaultMailApp', on === true),
    /** Show a new-mail notification: `{ id, title, body, accountId, messageId }`. */
    notify: (notification) => ipcRenderer.invoke('app:notify', notification),
    onNotificationClick: (callback) => {
      const listener = (_event, target) => callback(target)
      ipcRenderer.on('app:notificationClick', listener)
      return () => ipcRenderer.removeListener('app:notificationClick', listener)
    },
  },
  mail: {
    open: (config) => ipcRenderer.invoke('mail:open', config),
    call: (sessionId, method, args) => ipcRenderer.invoke('mail:call', sessionId, method, args),
    idle: (sessionId, path) => ipcRenderer.invoke('mail:idle', sessionId, path),
    unidle: (sessionId, idleId) => ipcRenderer.invoke('mail:unidle', sessionId, idleId),
    close: (sessionId) => ipcRenderer.invoke('mail:close', sessionId),
    probeCertificate: (server) => ipcRenderer.invoke('mail:probeCertificate', server),
    discover: (email) => ipcRenderer.invoke('mail:discover', email),
    autodiscover: (request) => ipcRenderer.invoke('mail:autodiscover', request),
    oauthProviders: () => ipcRenderer.invoke('mail:oauthProviders'),
    oauthSignIn: (request) => ipcRenderer.invoke('mail:oauthSignIn', request),
    test: (config) => ipcRenderer.invoke('mail:test', config),
    lookupKey: (request) => ipcRenderer.invoke('mail:lookupKey', request),
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('mail:event', listener)
      return () => ipcRenderer.removeListener('mail:event', listener)
    },
  },
})
