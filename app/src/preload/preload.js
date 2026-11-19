const { contextBridge, ipcRenderer } = require('electron');

const TARGET_W = 1280;
const TARGET_H = 720;
const TARGET_FPS = 30;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;

let activeVideo = null;
let pumpRunning = false;
let lastPushTime = 0;
let canvas = null;
let ctx = null;
let authCallbackListener = null;

function ensureCanvas() {
  if (!canvas) {
    canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(TARGET_W, TARGET_H)
      : document.createElement('canvas');
    canvas.width = TARGET_W;
    canvas.height = TARGET_H;
    // willReadFrequently forces fast CPU-backed readback without GPU stall
    ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  }
}

function captureAndSendFrame() {
  if (!activeVideo || activeVideo.paused || activeVideo.ended || activeVideo.readyState < 2) {
    return;
  }

  const now = performance.now();
  if (now - lastPushTime < FRAME_INTERVAL_MS * 0.9) {
    return;
  }
  lastPushTime = now;

  ensureCanvas();

  // Letterbox/cover-fit source video cleanly into 1280x720
  const vw = activeVideo.videoWidth || TARGET_W;
  const vh = activeVideo.videoHeight || TARGET_H;
  const scale = Math.max(TARGET_W / vw, TARGET_H / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  const dx = (TARGET_W - dw) / 2;
  const dy = (TARGET_H - dh) / 2;

  ctx.drawImage(activeVideo, dx, dy, dw, dh);
  const imgData = ctx.getImageData(0, 0, TARGET_W, TARGET_H);
  const data = imgData.data;

  // Convert RGBA -> BGRA in-place (32-bit view for maximum throughput)
  const u32 = new Uint32Array(data.buffer);
  for (let i = 0; i < u32.length; i++) {
    const px = u32[i];
    // RGBA little-endian: 0xAABBGGRR -> BGRA little-endian: 0xAARRGGBB
    u32[i] = (px & 0xFF00FF00) | ((px & 0x00FF0000) >>> 16) | ((px & 0x000000FF) << 16);
  }

  ipcRenderer.send('flipfaces:push-frame', new Uint8Array(data.buffer));
}

function scheduleNextFrame(video) {
  if (!pumpRunning || activeVideo !== video) return;

  if (typeof video.requestVideoFrameCallback === 'function') {
    video.requestVideoFrameCallback(() => {
      if (!pumpRunning || activeVideo !== video) return;
      captureAndSendFrame();
      scheduleNextFrame(video);
    });
  } else {
    setTimeout(() => {
      if (!pumpRunning || activeVideo !== video) return;
      captureAndSendFrame();
      scheduleNextFrame(video);
    }, FRAME_INTERVAL_MS);
  }
}

function setOutput(videoElement) {
  if (!videoElement) {
    pumpRunning = false;
    activeVideo = null;
    ipcRenderer.send('flipfaces:set-idle');
    return;
  }

  activeVideo = videoElement;
  if (!pumpRunning) {
    pumpRunning = true;
    lastPushTime = 0;
    scheduleNextFrame(videoElement);
  }
}

// Listen for PKCE auth callback from main process and exchange it via same-origin fetch
ipcRenderer.on('flipfaces:auth-callback', async (_event, { code, verifier }) => {
  try {
    const csrf = document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') || '';
    const res = await fetch('/desktop/sign-in/complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-CSRF-TOKEN': csrf,
      },
      credentials: 'same-origin',
      body: JSON.stringify({ code, verifier }),
    });
    const payload = await res.json();
    if (res.ok && payload.redirect) {
      window.location.assign(payload.redirect);
    } else if (typeof authCallbackListener === 'function') {
      authCallbackListener(payload.message || 'Sign-in could not be completed.');
    }
  } catch (err) {
    if (typeof authCallbackListener === 'function') {
      authCallbackListener('Network error completing desktop sign-in.');
    }
  }
});

const desktopBridge = Object.freeze({
  brand: 'FlipFaces',
  cameraName: 'FlipFaces Camera',
  setOutput,
  startBrowserSignIn: () => ipcRenderer.invoke('flipfaces:start-browser-signin'),
  onSignInError: (cb) => { authCallbackListener = cb; },
  getInfo: () => ipcRenderer.invoke('flipfaces:info'),
});

// Expose strictly on FlipFaces origin
const allowedOrigins = ['https://flipfaces.com', 'http://localhost:8000', 'http://127.0.0.1:8000'];
if (allowedOrigins.includes(window.location.origin)) {
  contextBridge.exposeInMainWorld('flipfacesDesktop', desktopBridge);
  // Backward-compatible alias so existing studio.js / device.js works immediately
  contextBridge.exposeInMainWorld('zaraDesktop', desktopBridge);
}
