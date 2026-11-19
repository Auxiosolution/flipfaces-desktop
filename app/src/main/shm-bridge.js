const koffi = require('koffi');

const kernel32 = koffi.load('kernel32.dll');

const INVALID_HANDLE_VALUE = -1;
const PAGE_READWRITE = 0x04;
const FILE_MAP_ALL_ACCESS = 0x000F001F;
const EVENT_MODIFY_STATE = 0x0002;

const CreateFileMappingW = kernel32.func('void* __stdcall CreateFileMappingW(void* hFile, void* lpAttributes, uint32 flProtect, uint32 dwMaximumSizeHigh, uint32 dwMaximumSizeLow, str16 lpName)');
const MapViewOfFile = kernel32.func('void* __stdcall MapViewOfFile(void* hFileMappingObject, uint32 dwDesiredAccess, uint32 dwFileOffsetHigh, uint32 dwFileOffsetLow, uintptr dwNumberOfBytesToMap)');
const UnmapViewOfFile = kernel32.func('bool __stdcall UnmapViewOfFile(void* lpBaseAddress)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void* hObject)');
const CreateEventW = kernel32.func('void* __stdcall CreateEventW(void* lpEventAttributes, bool bManualReset, bool bInitialState, str16 lpName)');
const SetEvent = kernel32.func('bool __stdcall SetEvent(void* hEvent)');

// Shared memory layout (must match virtual-camera/src/SharedFrameBuffer.h):
// Header (64 bytes):
//   uint32 magic        (0x46464331 = 'FFC1')
//   uint32 version      (1)
//   uint32 width        (1280)
//   uint32 height       (720)
//   uint32 stride       (1280 * 4)
//   uint32 state        (0 = idle/standby, 1 = live active frame)
//   uint64 frameIndex   (monotonic frame counter)
//   uint64 timestampQpc (timestamp ms)
//   uint8  reserved[24]
// Payload:
//   width * height * 4 bytes (BGRA8888, top-down)

const HEADER_SIZE = 64;
const WIDTH = 1280;
const HEIGHT = 720;
const STRIDE = WIDTH * 4;
const PAYLOAD_SIZE = STRIDE * HEIGHT;
const TOTAL_SIZE = HEADER_SIZE + PAYLOAD_SIZE;
const MAGIC = 0x46464331;

class VirtualCamSharedMemory {
  constructor() {
    this.hMap = null;
    this.view = null;
    this.hEvent = null;
    this.frameIndex = 0n;
    this.initialized = false;
  }

  init() {
    if (this.initialized) return true;
    try {
      this.hMap = CreateFileMappingW(
        INVALID_HANDLE_VALUE,
        null,
        PAGE_READWRITE,
        0,
        TOTAL_SIZE,
        'Local\\FlipFacesVirtualCamFrameV1'
      );
      if (!this.hMap) return false;

      this.view = MapViewOfFile(this.hMap, FILE_MAP_ALL_ACCESS, 0, 0, TOTAL_SIZE);
      if (!this.view) {
        CloseHandle(this.hMap);
        this.hMap = null;
        return false;
      }

      this.hEvent = CreateEventW(null, false, false, 'Local\\FlipFacesVirtualCamNewFrameV1');
      this.initialized = true;
      this.setIdle();
      return true;
    } catch (err) {
      console.error('[FlipFaces SHM] Init failed:', err);
      return false;
    }
  }

  writeHeader(state) {
    if (!this.view) return;
    const hdr = Buffer.alloc(HEADER_SIZE);
    hdr.writeUInt32LE(MAGIC, 0);
    hdr.writeUInt32LE(1, 4);
    hdr.writeUInt32LE(WIDTH, 8);
    hdr.writeUInt32LE(HEIGHT, 12);
    hdr.writeUInt32LE(STRIDE, 16);
    hdr.writeUInt32LE(state, 20);
    this.frameIndex += 1n;
    hdr.writeBigUInt64LE(this.frameIndex, 24);
    hdr.writeBigUInt64LE(BigInt(Date.now()), 32);
    koffi.encode(this.view, 'uint8', Array.from(hdr), HEADER_SIZE);
  }

  setIdle() {
    if (!this.init()) return;
    this.writeHeader(0);
    if (this.hEvent) SetEvent(this.hEvent);
  }

  pushFrame(bgraBuffer) {
    if (!this.init()) return;
    if (!Buffer.isBuffer(bgraBuffer) || bgraBuffer.length !== PAYLOAD_SIZE) return;

    // Fast native memcpy directly into mapped virtual camera memory
    const targetPtr = koffi.address(this.view) + BigInt(HEADER_SIZE);
    koffi.encode(targetPtr, 'uint8_t', bgraBuffer, PAYLOAD_SIZE);
    this.writeHeader(1);
    if (this.hEvent) SetEvent(this.hEvent);
  }

  dispose() {
    if (this.initialized) {
      this.setIdle();
    }
    if (this.view) {
      UnmapViewOfFile(this.view);
      this.view = null;
    }
    if (this.hMap) {
      CloseHandle(this.hMap);
      this.hMap = null;
    }
    if (this.hEvent) {
      CloseHandle(this.hEvent);
      this.hEvent = null;
    }
    this.initialized = false;
  }
}

module.exports = {
  VirtualCamSharedMemory,
  WIDTH,
  HEIGHT,
  PAYLOAD_SIZE,
};
