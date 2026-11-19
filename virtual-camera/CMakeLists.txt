cmake_minimum_required(VERSION 3.20)
project(FlipFacesCamera LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(FlipFacesCamera SHARED
    src/dllmain.cpp
    src/VirtualCameraSource.cpp
    src/VirtualCameraStream.cpp
)

target_include_directories(FlipFacesCamera PRIVATE src)

target_compile_definitions(FlipFacesCamera PRIVATE
    UNICODE
    _UNICODE
    WIN32_LEAN_AND_MEAN
    NOMINMAX
)

target_link_options(FlipFacesCamera PRIVATE
    "/EXPORT:DllCanUnloadNow,PRIVATE"
    "/EXPORT:DllGetClassObject,PRIVATE"
    "/EXPORT:DllRegisterServer,PRIVATE"
    "/EXPORT:DllUnregisterServer,PRIVATE"
)

target_link_libraries(FlipFacesCamera PRIVATE
    mf
    mfplat
    mfuuid
    mfsensorgroup
    ole32
    oleaut32
    uuid
    advapi32
    user32
)

set_target_properties(FlipFacesCamera PROPERTIES
    OUTPUT_NAME "FlipFacesCamera"
    PREFIX ""
)
