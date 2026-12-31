import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('hub', {
  invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke('api', channel, args),
  on: (fn: (name: string, payload: unknown) => void) => {
    const h = (_e: unknown, name: string, payload: unknown) => fn(name, payload)
    ipcRenderer.on('event', h)
    return () => { ipcRenderer.removeListener('event', h) }
  }
})
