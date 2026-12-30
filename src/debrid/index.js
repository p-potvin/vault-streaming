// src/debrid/index.js - aggregates the debrid service IPC handlers (search, stream, proxy)
require("./client"); // ensure .env side-effects load even if no handler references them
const { registerSearchHandlers } = require("./search");
const { registerStreamHandlers } = require("./stream");
const { registerProxyHandlers } = require("./proxy-handlers");
const { registerStreamingSites } = require("../streaming-sites");

function registerDebridHandlers(ipcMain) {
    registerSearchHandlers(ipcMain);
    registerStreamHandlers(ipcMain);
    registerProxyHandlers(ipcMain);
    registerStreamingSites(ipcMain);
}

module.exports = { registerDebridHandlers };
