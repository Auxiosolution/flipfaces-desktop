#pragma once
#include <windows.h>
#include <cstdint>

namespace flipfaces {

// Unique CLSID for FlipFaces Virtual Camera Media Source:
// {8E4F3D92-6A1B-4C7D-9E2A-5B8C1F4D7A10}
static constexpr GUID CLSID_FlipFacesVirtualCamera = {
    0x8e4f3d92, 0x6a1b, 0x4c7d, { 0x9e, 0x2a, 0x5b, 0x8c, 0x1f, 0x4d, 0x7a, 0x10 }
};

static constexpr wchar_t kCameraFriendlyName[] = L"FlipFaces Camera";
static constexpr wchar_t kSharedMemName[] = L"Local\\FlipFacesVirtualCamFrameV1";
static constexpr wchar_t kNewFrameEventName[] = L"Local\\FlipFacesVirtualCamNewFrameV1";

static constexpr uint32_t kFrameMagic = 0x46464331; // 'FFC1'
static constexpr uint32_t kFrameVersion = 1;
static constexpr uint32_t kFrameWidth = 1280;
static constexpr uint32_t kFrameHeight = 720;
static constexpr uint32_t kFrameStride = kFrameWidth * 4;
static constexpr uint32_t kFramePayloadBytes = kFrameStride * kFrameHeight;
static constexpr uint32_t kFrameHeaderBytes = 64;
static constexpr uint32_t kSharedMemTotalBytes = kFrameHeaderBytes + kFramePayloadBytes;

#pragma pack(push, 1)
struct SharedFrameHeader {
    uint32_t magic;
    uint32_t version;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    uint32_t state;        // 0 = idle standby slate, 1 = live active video
    uint64_t frameIndex;
    uint64_t timestampMs;
    uint8_t  reserved[24];
};
#pragma pack(pop)

static_assert(sizeof(SharedFrameHeader) == kFrameHeaderBytes, "Header must be 64 bytes");

} // namespace flipfaces
