#pragma once
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <mfvirtualcamera.h>
#include <wrl/client.h>
#include <atomic>
#include <mutex>
#include <vector>
#include "SharedFrameBuffer.h"

namespace flipfaces {

class VirtualCameraStream;

class VirtualCameraSource final : public IMFMediaSourceEx {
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

private:
    std::atomic<ULONG> refCount_{1};
    std::mutex lock_;
    bool isShutdown_{false};
    Microsoft::WRL::ComPtr<IMFMediaEventQueue> eventQueue_;
    Microsoft::WRL::ComPtr<IMFPresentationDescriptor> presentationDesc_;
    Microsoft::WRL::ComPtr<IMFAttributes> sourceAttributes_;
    Microsoft::WRL::ComPtr<VirtualCameraStream> stream_;
};

class VirtualCameraStream final : public IMFMediaStream {
public:
    explicit VirtualCameraStream(VirtualCameraSource* parent);
    ~VirtualCameraStream();

    HRESULT Initialize();
    HRESULT Start();
    HRESULT Stop();
    HRESULT Shutdown();
    HRESULT GetStreamDescriptor(IMFStreamDescriptor** ppDescriptor);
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
    STDMETHODIMP GetStreamDescriptorInternal(IMFStreamDescriptor** ppStreamDescriptor);
    STDMETHODIMP RequestSample(IUnknown* pToken) override;

private:
    void EnsureSharedMemoryOpen();
    void FillIdleSlate(uint8_t* dstBgra, uint32_t stride);
    HRESULT DeliverNextSample(IUnknown* pToken);

    std::atomic<ULONG> refCount_{1};
    std::mutex lock_;
    bool isShutdown_{false};
    bool isRunning_{false};
    VirtualCameraSource* parent_; // non-owning back-pointer
    Microsoft::WRL::ComPtr<IMFMediaEventQueue> eventQueue_;
    Microsoft::WRL::ComPtr<IMFStreamDescriptor> streamDesc_;
    Microsoft::WRL::ComPtr<IMFAttributes> streamAttributes_;

    HANDLE hMap_{nullptr};
    const uint8_t* mappedView_{nullptr};
    LONGLONG sampleTimeHns_{0};
    uint64_t lastDeliveredIndex_{0};
};

} // namespace flipfaces
