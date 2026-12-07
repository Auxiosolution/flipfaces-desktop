cmake_minimum_required(VERSION 3.20)
project(FlipFacesCamera LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

file(GLOB_RECURSE VCAM_SOURCES CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/*.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/*.h"
)

# Exclude any files inside the build directory
list(FILTER VCAM_SOURCES EXCLUDE REGEX "${CMAKE_CURRENT_BINARY_DIR}/.*")

add_library(FlipFacesCamera SHARED
    ${VCAM_SOURCES}
    "${CMAKE_CURRENT_SOURCE_DIR}/FlipFacesCamera.def"
)

target_include_directories(FlipFacesCamera PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}"
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)

target_link_libraries(FlipFacesCamera PRIVATE
    mfplat
    mfuuid
    mfsensorgroup
    ole32
    oleaut32
    advapi32
)
