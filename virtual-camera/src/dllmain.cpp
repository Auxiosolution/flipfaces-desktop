#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfvirtualcamera.h>
#include <olectl.h>
#include <strsafe.h>
#include <wrl/client.h>
#include <atomic>
#include <new>
#include "VirtualCamera.h"

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "mfsensorgroup.lib")
#pragma comment(lib, "ole32.lib")

using namespace flipfaces;
using Microsoft::WRL::ComPtr;

static HMODULE g_hModule = nullptr;
static std::atomic<ULONG> g_dllRefCount{0};

class ClassFactory final : public IClassFactory {
public:
    ClassFactory() { ++g_dllRefCount; }
    ~ClassFactory() { --g_dllRefCount; }

    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IClassFactory) {
            *ppv = static_cast<IClassFactory*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }

    STDMETHODIMP_(ULONG) AddRef() override { return ++refCount_; }
    STDMETHODIMP_(ULONG) Release() override {
        ULONG c = --refCount_;
        if (c == 0) delete this;
        return c;
    }

    STDMETHODIMP CreateInstance(IUnknown* pUnkOuter, REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        *ppv = nullptr;
        if (pUnkOuter) return CLASS_E_NOAGGREGATION;

        auto* source = new (std::nothrow) VirtualCameraSource();
        if (!source) return E_OUTOFMEMORY;

        HRESULT hr = source->Initialize();
        if (SUCCEEDED(hr)) {
            hr = source->QueryInterface(riid, ppv);
        }
        source->Release();
        return hr;
    }

    STDMETHODIMP LockServer(BOOL fLock) override {
        if (fLock) ++g_dllRefCount;
        else --g_dllRefCount;
        return S_OK;
    }

private:
    std::atomic<ULONG> refCount_{1};
};

BOOL APIENTRY DllMain(HMODULE hModule, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_hModule = hModule;
        DisableThreadLibraryCalls(hModule);
    }
    return TRUE;
}

STDAPI DllCanUnloadNow() {
    return g_dllRefCount == 0 ? S_OK : S_FALSE;
}

STDAPI DllGetClassObject(REFCLSID rclsid, REFIID riid, void** ppv) {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (rclsid != CLSID_FlipFacesVirtualCamera) return CLASS_E_CLASSNOTAVAILABLE;

    auto* factory = new (std::nothrow) ClassFactory();
    if (!factory) return E_OUTOFMEMORY;

    HRESULT hr = factory->QueryInterface(riid, ppv);
    factory->Release();
    return hr;
}

STDAPI DllRegisterServer() {
    HRESULT hrCo = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool shouldUninitCo = SUCCEEDED(hrCo);

    wchar_t clsidStr[64] = {};
    StringFromGUID2(CLSID_FlipFacesVirtualCamera, clsidStr, ARRAYSIZE(clsidStr));

    wchar_t keyPath[256] = {};
    StringCchPrintfW(keyPath, ARRAYSIZE(keyPath), L"Software\\Classes\\CLSID\\%s", clsidStr);

    HKEY hKey = nullptr;
    if (RegCreateKeyExW(HKEY_LOCAL_MACHINE, keyPath, 0, nullptr, 0, KEY_WRITE | KEY_WOW64_64KEY, nullptr, &hKey, nullptr) != ERROR_SUCCESS) {
        if (shouldUninitCo) CoUninitialize();
        return SELFREG_E_CLASS;
    }
    RegSetValueExW(hKey, nullptr, 0, REG_SZ, reinterpret_cast<const BYTE*>(kCameraFriendlyName),
                   static_cast<DWORD>((wcslen(kCameraFriendlyName) + 1) * sizeof(wchar_t)));
    RegCloseKey(hKey);

    wchar_t inprocPath[256] = {};
    StringCchPrintfW(inprocPath, ARRAYSIZE(inprocPath), L"%s\\InprocServer32", keyPath);

    wchar_t dllPath[MAX_PATH] = {};
    GetModuleFileNameW(g_hModule, dllPath, ARRAYSIZE(dllPath));

    if (RegCreateKeyExW(HKEY_LOCAL_MACHINE, inprocPath, 0, nullptr, 0, KEY_WRITE | KEY_WOW64_64KEY, nullptr, &hKey, nullptr) != ERROR_SUCCESS) {
        if (shouldUninitCo) CoUninitialize();
        return SELFREG_E_CLASS;
    }
    RegSetValueExW(hKey, nullptr, 0, REG_SZ, reinterpret_cast<const BYTE*>(dllPath),
                   static_cast<DWORD>((wcslen(dllPath) + 1) * sizeof(wchar_t)));
    const wchar_t threading[] = L"Both";
    RegSetValueExW(hKey, L"ThreadingModel", 0, REG_SZ, reinterpret_cast<const BYTE*>(threading), sizeof(threading));
    RegCloseKey(hKey);

    HRESULT hr = MFStartup(MF_VERSION, MFSTARTUP_FULL);
    if (SUCCEEDED(hr)) {
        {
            ComPtr<IMFVirtualCamera> vcam;
            hr = MFCreateVirtualCamera(
                MFVirtualCameraType_SoftwareCameraSource,
                MFVirtualCameraLifetime_System,
                MFVirtualCameraAccess_AllUsers,
                kCameraFriendlyName,
                clsidStr,
                nullptr,
                0,
                &vcam
            );
            if (SUCCEEDED(hr) && vcam) {
                hr = vcam->Start(nullptr);
            }
            // vcam is released here BEFORE MFShutdown()
        }
        MFShutdown();
    }

    if (shouldUninitCo) {
        CoUninitialize();
    }
    return SUCCEEDED(hr) ? S_OK : hr;
}

STDAPI DllUnregisterServer() {
    HRESULT hrCo = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    bool shouldUninitCo = SUCCEEDED(hrCo);

    wchar_t clsidStr[64] = {};
    StringFromGUID2(CLSID_FlipFacesVirtualCamera, clsidStr, ARRAYSIZE(clsidStr));

    if (SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL))) {
        {
            ComPtr<IMFVirtualCamera> vcam;
            if (SUCCEEDED(MFCreateVirtualCamera(
                    MFVirtualCameraType_SoftwareCameraSource,
                    MFVirtualCameraLifetime_System,
                    MFVirtualCameraAccess_AllUsers,
                    kCameraFriendlyName,
                    clsidStr,
                    nullptr,
                    0,
                    &vcam)) && vcam) {
                vcam->Stop();
                vcam->Remove();
            }
        }
        MFShutdown();
    }

    wchar_t keyPath[256] = {};
    StringCchPrintfW(keyPath, ARRAYSIZE(keyPath), L"Software\\Classes\\CLSID\\%s", clsidStr);
    RegDeleteTreeW(HKEY_LOCAL_MACHINE, keyPath);

    if (shouldUninitCo) {
        CoUninitialize();
    }
    return S_OK;
}
