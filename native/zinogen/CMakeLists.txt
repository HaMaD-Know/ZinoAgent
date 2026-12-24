cmake_minimum_required(VERSION 3.21)
project(ZinoGen C CXX)

# Sources of the pinned engine, fetched by scripts/build-zinogen-xcframework.sh.
set(ZG_SD_DIR "" CACHE PATH "stable-diffusion.cpp checkout")
set(ZG_SD_COMMIT "dev" CACHE STRING "pinned commit, shown in the app")
option(ZG_TOOLS "build the command-line test tool" OFF)
if(NOT EXISTS "${ZG_SD_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "Set ZG_SD_DIR to a stable-diffusion.cpp checkout.")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_C_VISIBILITY_PRESET hidden)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)
# Objective-C class names are global even in separate frameworks; llama.xcframework has this one too.
add_compile_definitions(GGMLMetalClass=ZinoGenMetalClass)

set(SD_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SD_WEBP OFF CACHE BOOL "" FORCE)
set(SD_WEBM OFF CACHE BOOL "" FORCE)
set(SD_OPENSSL OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
if(APPLE)
    set(SD_METAL ON CACHE BOOL "" FORCE)
    set(GGML_METAL_EMBED_LIBRARY ON CACHE BOOL "" FORCE)
    set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
    # A13 and newer, M-series. zg_cpu_ok() refuses older chips instead of crashing on them.
    set(GGML_CPU_ARM_ARCH "armv8.2-a+dotprod+fp16" CACHE STRING "" FORCE)
endif()
add_subdirectory("${ZG_SD_DIR}" sd EXCLUDE_FROM_ALL)

add_library(ZinoGen SHARED common.cpp diffusion.cpp triposr.cpp zinogen.h)
# GGML_MAX_NAME changes the layout of ggml_tensor and must match the engine's own setting.
target_compile_definitions(ZinoGen PRIVATE ZG_SD_COMMIT="${ZG_SD_COMMIT}" GGML_MAX_NAME=160)
target_include_directories(ZinoGen PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}" PRIVATE "${ZG_SD_DIR}/include")
target_link_libraries(ZinoGen PRIVATE stable-diffusion ggml)

if(APPLE)
    set_target_properties(ZinoGen PROPERTIES
        FRAMEWORK TRUE
        PUBLIC_HEADER zinogen.h
        MACOSX_FRAMEWORK_IDENTIFIER com.zinoagent.ZinoGen
        MACOSX_FRAMEWORK_BUNDLE_VERSION 1
        MACOSX_FRAMEWORK_SHORT_VERSION_STRING 1.0
        INSTALL_NAME_DIR "@rpath"
        BUILD_WITH_INSTALL_NAME_DIR ON)
    target_link_options(ZinoGen PRIVATE "-Wl,-exported_symbols_list,${CMAKE_CURRENT_SOURCE_DIR}/exports.txt" "-Wl,-dead_strip")
elseif(UNIX)
    target_link_options(ZinoGen PRIVATE "-Wl,--exclude-libs,ALL")
endif()

if(ZG_TOOLS)
    add_executable(zinogen-cli tools/cli.cpp)
    target_link_libraries(zinogen-cli PRIVATE ZinoGen)
endif()
