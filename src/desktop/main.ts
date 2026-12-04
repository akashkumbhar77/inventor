import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, net, protocol, session } from 'electron';
import { resolveAssetPath } from './asset-path.js';
import { registerCounter } from './counter-ipc.js';
import { allowsMicrophone } from './permissions.js';

// Counter mode runs the production billing counter. Installed builds are always the counter; the preview is development only.
const counterMode = app.isPackaged || process.argv.includes('--counter');
if (counterMode && !app.isPackaged && process.env.STOCKROOM_PROFILE_DIR) app.setPath('userData', resolve(process.env.STOCKROOM_PROFILE_DIR));
// The counter is the single writer of its database, so only one instance may run.
const singleInstance = !counterMode || app.requestSingleInstanceLock();

protocol.registerSchemesAsPrivileged([{ scheme: 'stockroom', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// The preview talks to the local demo API (npm run demo:api) on this computer only.
const demoApi = 'http://127.0.0.1:4311';

/** Forwards the preview's /api/demo/* requests to the local demo API, so the preview works like the browser demo. */
async function forwardToDemoApi(request: Request, path: string): Promise<Response> {
  const headers = new Headers();
  const type = request.headers.get('content-type');
  if (type) headers.set('content-type', type);
  try {
    const response = await fetch(`${demoApi}${path}`, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
      signal: AbortSignal.timeout(130_000),
    });
    return new Response(response.body, { status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' } });
  } catch {
    return Response.json({ code: 'DEMO_API_UNAVAILABLE', message: 'Start the local demo API (npm run demo:api) to use the demo.' }, { status: 503 });
  }
}

function registerAssets(): void {
  const root = realpathSync(resolve(app.getAppPath(), 'app', 'dist'));
  protocol.handle('stockroom', async request => {
    const url = new URL(request.url);
    if (!counterMode && url.host === 'app' && url.pathname.startsWith('/api/demo/')) return forwardToDemoApi(request, `${url.pathname}${url.search}`);
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    const candidate = resolveAssetPath(root, request.url);
    if (!candidate) return new Response('Not found', { status: 404 });
    try {
      const target = realpathSync(candidate);
      const asset = relative(root, target);
      if (asset === '..' || asset.startsWith(`..${sep}`) || isAbsolute(asset) || !statSync(target).isFile()) {
        return new Response('Not found', { status: 404 });
      }
      const response = await net.fetch(pathToFileURL(target).href);
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; ${counterMode ? "connect-src 'none'" : "connect-src 'self'; media-src blob:"}; object-src 'none'; base-uri 'none'`);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title: counterMode ? 'Stockroom counter' : 'Stockroom development preview',
    icon: resolve(app.getAppPath(), 'build', 'icon.ico'), // the shop's SME badge (build/make-icon.ts)
    webPreferences: {
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,
      ...(counterMode ? { preload: resolve(app.getAppPath(), 'desktop-dist', 'desktop', 'preload.cjs') } : {}),
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-frame-navigate', event => event.preventDefault());
  window.webContents.on('will-redirect', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  await window.loadURL(counterMode ? 'stockroom://app/counter.html' : 'stockroom://app/');
}

app.whenReady().then(async () => {
  if (!singleInstance) {
    app.quit();
    return;
  }
  if (counterMode) {
    const closeCounter = registerCounter();
    app.on('will-quit', closeCounter);
    app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus());
  }
  // The billing counter needs no permissions; the preview may use the microphone for the local demo's voice questions.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(!counterMode && allowsMicrophone(permission, details.requestingUrl, 'mediaTypes' in details ? details.mediaTypes : []));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin, details) => !counterMode && allowsMicrophone(permission, origin, details.mediaType === 'audio' ? ['audio'] : []));
  registerAssets();
  await createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow().catch(() => dialog.showErrorBox('Stockroom', 'Could not open the development preview.'));
    }
  });
}).catch((error: unknown) => {
  // On a shop laptop this dialog is the only diagnostic, so show the reason (no customer data is in startup errors).
  dialog.showErrorBox('Stockroom', counterMode
    ? `The counter could not start: ${error instanceof Error ? error.message : String(error)}`
    : 'Could not start the development preview. Build the application and try again.');
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});