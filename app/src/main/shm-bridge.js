const koffi = require('koffi');

const WIDTH = 1280;
const HEIGHT = 720;
const CHANNELS = 4; // BGRA
const STRIDE = WIDTH * CHANNELS; // 5,120 bytes
const PAYLOAD_SIZE = STRIDE * HEIGHT; // 3,686,400 bytes
const HEADER_SIZE = 64; // Matches C++ kFrameHeaderBytes = 64
const TOTAL_SHM_SIZE = HEADER_SIZE + PAYLOAD_SIZE;

const GLOBAL_SHM_NAME = 'Global\\FlipFacesVirtualCamFrame';
const LOCAL_SHM_NAME = 'Local\\FlipFacesVirtualCamFrame';
const MAGIC = 0x4646434D; // 'FFCM'
const VERSION = 1;

const FILE_MAP_ALL_ACCESS = 0x000F001F;
const FILE_MAP_WRITE = 0x0002;
const PAGE_READWRITE = 0x04;
const INVALID_HANDLE_VALUE = -1;

let kernel32 = null;
let OpenFileMappingW = null;
let CreateFileMappingW = null;
let MapViewOfFile = null;
let UnmapViewOfFile = null;
let CloseHandle = null;
let RtlMoveMemory = null;

function ensureBindings() {
  if (kernel32) return;
  kernel32 = koffi.load('kernel32.dll');
  OpenFileMappingW = kernel32.func('void * __stdcall OpenFileMappingW(uint32_t dwDesiredAccess, bool bInheritHandle, const char16_t *lpName)');
  CreateFileMappingW = kernel32.func('void * __stdcall CreateFileMappingW(intptr_t hFile, void *lpAttributes, uint32_t flProtect, uint32_t dwMaximumSizeHigh, uint32_t dwMaximumSizeLow, const char16_t *lpName)');
  MapViewOfFile = kernel32.func('void * __stdcall MapViewOfFile(void *hFileMappingObject, uint32_t dwDesiredAccess, uint32_t dwFileOffsetHigh, uint32_t dwFileOffsetLow, size_t dwNumberOfBytesToMap)');
  UnmapViewOfFile = kernel32.func('bool __stdcall UnmapViewOfFile(void *lpBaseAddress)');
  CloseHandle = kernel32.func('bool __stdcall CloseHandle(void *hObject)');
  RtlMoveMemory = kernel32.func('void __stdcall RtlMoveMemory(uint8_t *Destination, const uint8_t *Source, size_t Length)');
}

class VirtualCamSharedMemory {
  constructor() {
    this.hMapFile = null;
    this.rawView = null;
    this.headerPtr = null;
    this.payloadPtr = null;
    this.isGlobal = false;
    this.headerBuf = Buffer.alloc(HEADER_SIZE);
    this.headerView = new DataView(this.headerBuf.buffer, this.headerBuf.byteOffset, HEADER_SIZE);
    this.frameCounter = 0n;
  }

  init() {
    if (process.platform !== 'win32') return false;
    if (this.payloadPtr && this.isGlobal) return true;

    try {
      ensureBindings();

      // 1. Prefer opening the Global\ mapping created by FlipFacesCamera.dll inside Frame Server
      let handle = OpenFileMappingW(FILE_MAP_WRITE, false, GLOBAL_SHM_NAME);
      let openedGlobal = Boolean(handle);

      // 2. Fallback: try creating Global\ directly (succeeds if elevated) or Local\ until VCam starts
      if (!handle) {
        handle = CreateFileMappingW(
          INVALID_HANDLE_VALUE,
          null,
          PAGE_READWRITE,
          0,
          TOTAL_SHM_SIZE,
          GLOBAL_SHM_NAME
        );
        openedGlobal = Boolean(handle);
      }

      if (!handle) {
        if (this.payloadPtr) return true; // Keep existing Local\ fallback until Global\ is available
        handle = CreateFileMappingW(
          INVALID_HANDLE_VALUE,
          null,
          PAGE_READWRITE,
          0,
          TOTAL_SHM_SIZE,
          LOCAL_SHM_NAME
        );
      }

      if (!handle) {
        console.error('[FlipFaces SHM] Open/CreateFileMappingW returned null');
        return false;
      }

      const view = MapViewOfFile(
        handle,
        FILE_MAP_ALL_ACCESS,
        0,
        0,
        TOTAL_SHM_SIZE
      );
      if (!view) {
        console.error('[FlipFaces SHM] MapViewOfFile returned null');
        CloseHandle(handle);
        return false;
      }

      // Clean up any previous Local\ fallback if we just upgraded to Global\
      if (this.rawView) UnmapViewOfFile(this.rawView);
      if (this.hMapFile) CloseHandle(this.hMapFile);

      this.hMapFile = handle;
      this.rawView = view;
      this.isGlobal = openedGlobal;

      const baseAddr = typeof view === 'bigint' ? view : koffi.address(view);
      this.headerPtr = koffi.as(baseAddr, 'uint8_t *');
      this.payloadPtr = koffi.as(baseAddr + BigInt(HEADER_SIZE), 'uint8_t *');

      this.writeHeader(0);
      return true;
    } catch (err) {
      console.error('[FlipFaces SHM] Init failed:', err);
      return false;
    }
  }

  writeHeader(activeState) {
    if (!this.headerPtr) return;
    // Exact byte-for-byte match with C++ SharedFrameHeader (64 bytes):
    // 0: magic (uint32)
    // 4: version (uint32)
    // 8: state (uint32)       -> 0 = idle, 1 = live
    // 12: width (uint32)      -> 1280
    // 16: height (uint32)     -> 720
    // 20: stride (uint32)     -> 5120
    // 24: frameIndex (uint64)
    // 32: timestampHns (uint64)
    // 40..63: reserved[24]
    this.headerView.setUint32(0, MAGIC, true);
    this.headerView.setUint32(4, VERSION, true);
    this.headerView.setUint32(8, activeState, true);
    this.headerView.setUint32(12, WIDTH, true);
    this.headerView.setUint32(16, HEIGHT, true);
    this.headerView.setUint32(20, STRIDE, true);
    this.headerView.setBigUint64(24, this.frameCounter, true);
    this.headerView.setBigUint64(32, BigInt(Date.now()) * 10000n, true);

    RtlMoveMemory(this.headerPtr, this.headerBuf, HEADER_SIZE);
  }

  pushFrame(bgraBuffer) {
    // Re-attempt upgrading to Global\ if initially started before Frame Server created it
    if (!this.isGlobal) {
      this.init();
    }
    if (!this.payloadPtr && !this.init()) return;
    if (!bgraBuffer || bgraBuffer.byteLength !== PAYLOAD_SIZE) return;

    const src = bgraBuffer instanceof Uint8Array
      ? bgraBuffer
      : new Uint8Array(bgraBuffer);

    RtlMoveMemory(this.payloadPtr, src, PAYLOAD_SIZE);
    this.frameCounter += 1n;
    this.writeHeader(1);
  }

  setIdle() {
    if (!this.headerPtr) return;
    this.writeHeader(0);
  }

  dispose() {
    try {
      if (this.headerPtr) {
        this.setIdle();
      }
      if (this.rawView) {
        UnmapViewOfFile(this.rawView);
        this.rawView = null;
      }
      if (this.hMapFile) {
        CloseHandle(this.hMapFile);
        this.hMapFile = null;
      }
      this.headerPtr = null;
      this.payloadPtr = null;
      this.isGlobal = false;
    } catch (err) {
      console.warn('[FlipFaces SHM] Dispose warning:', err.message);
    }
  }
}

module.exports = {
  VirtualCamSharedMemory,
  WIDTH,
  HEIGHT,
  PAYLOAD_SIZE,
};
