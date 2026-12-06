'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = async (channel, ...args) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

const on = (channel) => (cb) => {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('api', {
  invoke,
  onLine: on('server:line'),
  onStatus: on('server:status'),
  onTaskProgress: on('task:progress'),
  onTaskLog: on('task:log'),
  pathForFile: (file) => webUtils.getPathForFile(file),
});
