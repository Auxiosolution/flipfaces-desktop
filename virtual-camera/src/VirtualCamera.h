#pragma once

#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <mfobjects.h>
#include <wrl/client.h>
#include <atomic>
#include <cstdint>
#include <mutex>

namespace flipfaces {

// {9B3E5E72-4C1A-4D89-B2F1-7A6E3D9C1045}
static const CLSID CLSID_FlipFacesVirtualCamera = {
    0x9b3e5e72, 0x4c1a, 0x4d89, { 0xb2, 0xf1, 0x7a, 0x6e, 0x3d, 0x9c, 0x10, 0x45 }
};

static constexpr wchar_t kCameraFriendlyName[] = L"FlipFaces Camera";
static constexpr wchar_t kSharedMemName[]      = L"Local\\FlipFacesVirtualCamFrame";

static constexpr uint32_t kFrameMagic        = 0x4646434D; // "FFCM"
static constexpr uint32_t kFrameVersion      = 1;
static constexpr uint32_t kFrameWidth        = 1280;
static constexpr uint32_t kFrameHeight       = 720;
static constexpr uint32_t kFrameStride       = kFrameWidth * 4;
static constexpr uint32_t kFramePayloadBytes = kFrameStride * kFrameHeight;
static constexpr uint32_t kFrameHeaderBytes  = 64;
static constexpr uint32_t kSharedMemTotalBytes = kFrameHeaderBytes + kFramePayloadBytes;

#pragma pack(push, 1)
struct SharedFrameHeader {
    uint32_t magic;
    uint32_t version;
    uint32_t state;      // 0 = idle, 1 = live
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    uint64_t frameIndex;
    uint64_t timestampHns;
    uint8_t  reserved[24];
};
#pragma pack(pop)

class VirtualCameraSource;

class VirtualCameraStream final : public IMFMediaStream {
public:
    explicit VirtualCameraStream(VirtualCameraSource* parent);
    ~VirtualCameraStream();

    HRESULT Initialize();
    HRESULT Start();
    HRESULT Stop();
    HRESULT Shutdown();
    HRESULT GetAttributes(IMFAttributes** ppAttributes);

    // IUnknown
    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override;
    STDMETHODIMP_(ULONG) AddRef() override;
    STDMETHODIMP_(ULONG) Release() override;

    // IMFMediaEventGenerator
    STDMETHODIMP GetEvent(DWORD dwFlags, IMFMediaEvent** ppEvent) override;
    STDMETHODIMP BeginGetEvent(IMFAsyncCallback* pCallback, IUnknown* punkState) override;
    STDMETHODIMP EndGetEvent(IMFAsyncResult* pResult, IMFMediaEvent** ppEvent) override;
    STDMETHODIMP QueueEvent(MediaEventType met, REFGUID guidExtendedType, HRESULT hrStatus, const PROPVARIANT* pvValue) override;

    // IMFMediaStream
    STDMETHODIMP GetMediaSource(IMFMediaSource** ppMediaSource) override;
    STDMETHODIMP GetStreamDescriptor(IMFStreamDescriptor** ppDescriptor) override;
    STDMETHODIMP RequestSample(IUnknown* pToken) override;

private:
    void EnsureSharedMemoryOpen();
    void FillIdleSlate(uint8_t* dstBgra, uint32_t stride);
    HRESULT DeliverNextSample(IUnknown* pToken);

    std::atomic<ULONG> refCount_{1};
    VirtualCameraSource* parent_ = nullptr; // non-owning; parent owns stream_
    std::mutex lock_;
    bool isRunning_ = false;
    bool isShutdown_ = false;
    LONGLONG sampleTimeHns_ = 0;
    uint64_t lastDeliveredIndex_ = 0;

    HANDLE hMap_ = nullptr;
    const uint8_t* mappedView_ = nullptr;

    Microsoft::WRL::ComPtr<IMFMediaEventQueue> eventQueue_;
    Microsoft::WRL::ComPtr<IMFStreamDescriptor> streamDesc_;
    Microsoft::WRL::ComPtr<IMFAttributes> streamAttributes_;
};

class VirtualCameraSource final : public IMFMediaSourceEx, public IMFGetService {
public:
    VirtualCameraSource();
    ~VirtualCameraSource();

    HRESULT Initialize();

    // IUnknown
    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override;
    STDMETHODIMP_(ULONG) AddRef() override;
    STDMETHODIMP_(ULONG) Release() override;

    // IMFMediaEventGenerator
    STDMETHODIMP GetEvent(DWORD dwFlags, IMFMediaEvent** ppEvent) override;
    STDMETHODIMP BeginGetEvent(IMFAsyncCallback* pCallback, IUnknown* punkState) override;
    STDMETHODIMP EndGetEvent(IMFAsyncResult* pResult, IMFMediaEvent** ppEvent) override;
    STDMETHODIMP QueueEvent(MediaEventType met, REFGUID guidExtendedType, HRESULT hrStatus, const PROPVARIANT* pvValue) override;

    // IMFMediaSource
    STDMETHODIMP GetCharacteristics(DWORD* pdwCharacteristics) override;
    STDMETHODIMP CreatePresentationDescriptor(IMFPresentationDescriptor** ppPresentationDescriptor) override;
    STDMETHODIMP Start(IMFPresentationDescriptor* pPresentationDescriptor, const GUID* pguidTimeFormat, const PROPVARIANT* pvarStartPosition) override;
    STDMETHODIMP Stop() override;
    STDMETHODIMP Pause() override;
    STDMETHODIMP Shutdown() override;

    // IMFMediaSourceEx
    STDMETHODIMP GetSourceAttributes(IMFAttributes** ppAttributes) override;
    STDMETHODIMP GetStreamAttributes(DWORD dwStreamIdentifier, IMFAttributes** ppAttributes) override;
    STDMETHODIMP SetD3DManager(IUnknown* pManager) override;

    // IMFGetService
    STDMETHODIMP GetService(REFGUID guidService, REFIID riid, LPVOID* ppvObject) override;

private:
    std::atomic<ULONG> refCount_{1};
    std::mutex lock_;
    bool isShutdown_ = false;

    Microsoft::WRL::ComPtr<IMFMediaEventQueue> eventQueue_;
    Microsoft::WRL::ComPtr<IMFPresentationDescriptor> presentationDesc_;
    Microsoft::WRL::ComPtr<IMFAttributes> sourceAttributes_;
    Microsoft::WRL::ComPtr<VirtualCameraStream> stream_;
};

} // namespace flipfaces
