cmake_minimum_required(VERSION 3.20)
project(FlipFacesCamera LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

file(GLOB_RECURSE VCAM_SOURCES CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/*.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/*.h"
)

list(FILTER VCAM_SOURCES EXCLUDE REGEX ".*[/\\\\]build[/\\\\].*")

file(GLOB_RECURSE VCAM_DEF CONFIGURE_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/*.def"
)

message(STATUS "FlipFacesCamera sources found: ${VCAM_SOURCES}")

add_library(FlipFacesCamera SHARED
    ${VCAM_SOURCES}
    ${VCAM_DEF}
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
