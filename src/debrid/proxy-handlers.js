// src/debrid/proxy-handlers.js - the downloader (Settings): a link or magnet made direct by the debrid gateway, then the file
const path = require("path");
const { ask } = require("./client");
const { makeProxiedRequest, downloadFileWithProxy, parseProxyString } = require("./proxy");

// The proxy tunnel is optional and carries the file only: the debrid services are asked by the gateway.
const viaTunnel = proxy => (proxy && String(proxy).trim() && parseProxyString(proxy)) ? proxy : undefined;

function registerProxyHandlers(ipcMain) {
    ipcMain.handle('debrid-unrestrict-url', async (event, { link } = {}) => {
        const url = String(link || '').trim();
        const isMagnet = url.startsWith('magnet:');
        try {
            if (isMagnet) {
                const r = await ask('/v1/play', { magnet: url }, 75000);
                if (r.state === 'ready') return { success: true, download: r.url, filename: r.name, filesize: r.size || 0, isMagnet };
                return { success: false, error: r.state === 'downloading' ? `The debrid service is downloading it (${Math.round(r.job.progress || 0)} %): try again later.` : r.message };
            }
            if (!/^https?:\/\//i.test(url)) return { success: false, error: 'Paste a link or a magnet.' };
            const r = await ask('/v1/unlock', { url }, 75000);
            const file = r.state === 'ready' && r.files[0];
            if (file) return { success: true, download: file.url, filename: file.name, filesize: file.size || 0, isMagnet };
            return { success: false, error: { blocked: 'infringing_file', 'key-refused': 'bad_token', unsupported: 'link_not_allowed' }[r.reason] || (r.tried.at(-1) || {}).message || 'No debrid service opens this link.' };
        } catch (e) {
            console.error('[Debrid] unlock failed:', e.message);
            return { success: false, error: e.message };
        }
    });

    // 4. Secure Proxy Tunnel Stream Downloader
    ipcMain.handle('debrid-download-file', async (event, { downloadUrl, filename, proxy }) => {
        try {
            proxy = viaTunnel(proxy);
            const { app } = require('electron');
            const downloadsDir = app.getPath('downloads');
            const destPath = path.join(downloadsDir, filename);

            console.log(`[Debrid] Initiating proxy-aware download: ${filename} to ${destPath}`);

            // Download file
            await downloadFileWithProxy(downloadUrl, destPath, proxy, (progressData) => {
                event.sender.send('debrid-download-progress', progressData);
            });

            return { success: true, destPath };
        } catch (e) {
            console.error('[Debrid] Proxy-aware download error:', e);
            event.sender.send('debrid-download-progress', {
                progress: 0,
                speed: 0,
                bytesDownloaded: 0,
                totalBytes: 0,
                status: 'Failed',
                error: e.message
            });
            return { success: false, error: e.message };
        }
    });

    // 5. Test Proxy Tunnel Connection
    ipcMain.handle('debrid-test-proxy', async (event, proxy) => {
        try {
            if (!proxy) {
                return { success: false, error: 'Proxy address is empty' };
            }
            console.log(`[Debrid] Testing proxy tunnel connection to: ${proxy}`);
            const startTime = Date.now();
            
            const testRes = await makeProxiedRequest('https://api.real-debrid.com/rest/1.0/time', {
                headers: { 'User-Agent': 'Mozilla/5.0' }
            }, proxy);

            const latency = Date.now() - startTime;
            if (testRes.ok) {
                console.log(`[Debrid] Proxy test successful! Latency: ${latency}ms`);
                return { success: true, latency };
            } else {
                return { success: false, error: `Proxy returned status ${testRes.status}` };
            }
        } catch (e) {
            console.error('[Debrid] Proxy test failed:', e);
            return { success: false, error: e.message };
        }
    });
}

module.exports = { registerProxyHandlers };
