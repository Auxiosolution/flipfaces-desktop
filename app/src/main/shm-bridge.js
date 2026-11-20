const koffi = require('koffi');

const WIDTH = 1280;
const HEIGHT = 720;
const CHANNELS = 4; // BGRA
const PAYLOAD_SIZE = WIDTH * HEIGHT * CHANNELS; // 3,686,400 bytes
const HEADER_SIZE = 32;
const TOTAL_SHM_SIZE = HEADER_SIZE + PAYLOAD_SIZE;

const SHM_NAME = 'Local\\FlipFacesVirtualCamSHM_v1';
const MAGIC = 0x4646434D; // 'FFCM'
const VERSION = 1;

const FILE_MAP_ALL_ACCESS = 0x000F001F;
const PAGE_READWRITE = 0x04;
const INVALID_HANDLE_VALUE = -1;

let kernel32 = null;
let CreateFileMappingW = null;
let MapViewOfFile = null;
let UnmapViewOfFile = null;
let CloseHandle = null;
let RtlMoveMemory = null;

function ensureBindings() {
  if (kernel32) return;
  kernel32 = koffi.load('kernel32.dll');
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
    this.headerBuf = Buffer.alloc(HEADER_SIZE);
    this.headerView = new DataView(this.headerBuf.buffer, this.headerBuf.byteOffset, HEADER_SIZE);
    this.frameCounter = 0n;
  }

  init() {
    if (process.platform !== 'win32') return false;
    if (this.payloadPtr) return true;

    try {
      ensureBindings();

      this.hMapFile = CreateFileMappingW(
        INVALID_HANDLE_VALUE,
        null,
        PAGE_READWRITE,
        0,
        TOTAL_SHM_SIZE,
        SHM_NAME
      );
      if (!this.hMapFile) {
        console.error('[FlipFaces SHM] CreateFileMappingW returned null');
        return false;
      }

      const view = MapViewOfFile(
        this.hMapFile,
        FILE_MAP_ALL_ACCESS,
        0,
        0,
        TOTAL_SHM_SIZE
      );
      if (!view) {
        console.error('[FlipFaces SHM] MapViewOfFile returned null');
        CloseHandle(this.hMapFile);
        this.hMapFile = null;
        return false;
      }

      this.rawView = view;
      const baseAddr = typeof view === 'bigint' ? view : koffi.address(view);

      // Convert numeric addresses into typed pointers so koffi never receives a raw BigInt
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
    this.headerView.setUint32(0, MAGIC, true);
    this.headerView.setUint32(4, VERSION, true);
    this.headerView.setUint32(8, WIDTH, true);
    this.headerView.setUint32(12, HEIGHT, true);
    this.headerView.setUint32(16, activeState, true);
    this.headerView.setUint32(20, 0, true);
    this.headerView.setBigUint64(24, this.frameCounter, true);

    RtlMoveMemory(this.headerPtr, this.headerBuf, HEADER_SIZE);
  }

  pushFrame(bgraBuffer) {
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
