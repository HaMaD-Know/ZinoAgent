cmake_minimum_required(VERSION 3.21)
project(ZinoTrellis C CXX)

# Sources of the pinned engine, fetched by scripts/build-zinogen-xcframework.sh.
set(ZT_DIR "" CACHE PATH "trellis.cpp checkout")
set(ZT_COMMIT "dev" CACHE STRING "pinned commit, shown in the app")
option(ZT_TOOLS "build the command-line test tool" OFF)
if(NOT EXISTS "${ZT_DIR}/src/trellis_model.cpp")
    message(FATAL_ERROR "Set ZT_DIR to a trellis.cpp checkout.")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_C_VISIBILITY_PRESET hidden)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)
# Objective-C class names are global even in separate frameworks. GGML_MAX_NAME changes the layout
# of ggml_tensor, so ggml and everything using it must agree (128 is what trellis.cpp uses).
add_compile_definitions(GGMLMetalClass=ZinoTrellisMetalClass GGML_MAX_NAME=128)

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
if(APPLE)
    set(GGML_METAL ON CACHE BOOL "" FORCE)
    set(GGML_METAL_EMBED_LIBRARY ON CACHE BOOL "" FORCE)
    set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
    # A13 and newer, M-series. cpu_ok() in engine.cpp refuses older chips.
    set(GGML_CPU_ARM_ARCH "armv8.2-a+dotprod+fp16" CACHE STRING "" FORCE)
endif()
add_subdirectory("${ZT_DIR}/thirdparty/ggml" ggml EXCLUDE_FROM_ALL)

# Only what picture -> 3D needs. compute.cpp replaces src/trellis_debug.cpp.
set(ENGINE trellis_sched trellis_model dit flow_runner multiview mesh_glb dinov3 sparse ss_decoder shape_decoder dual_grid
    preprocess birefnet deform_conv_cpu uv_bake uv_overlap_cover tri_bvh remesh_dc decimate_qem)
list(TRANSFORM ENGINE PREPEND "${ZT_DIR}/src/")
list(TRANSFORM ENGINE APPEND ".cpp")
add_library(ZinoTrellis SHARED engine.cpp compute.cpp zinotrellis.h ${ENGINE}
    "${ZT_DIR}/thirdparty/xatlas/xatlas.cpp" "${ZT_DIR}/thirdparty/meshoptimizer/simplifier.cpp")
set_source_files_properties(${ENGINE} "${ZT_DIR}/thirdparty/xatlas/xatlas.cpp" "${ZT_DIR}/thirdparty/meshoptimizer/simplifier.cpp" PROPERTIES COMPILE_OPTIONS "-w")
target_compile_definitions(ZinoTrellis PRIVATE ZT_COMMIT="${ZT_COMMIT}" TRELLIS_GIT_COMMIT="${ZT_COMMIT}" TRELLIS_GIT_DIRTY=0 TRELLIS_BUILD_TIMESTAMP=""
    TRELLIS_APP_VERSION="ZinoAgent" TRELLIS_BUILD_BACKEND="ggml")
target_include_directories(ZinoTrellis PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}" PRIVATE "${ZT_DIR}/include" "${ZT_DIR}/src" "${ZT_DIR}/thirdparty/ggml/src"
    "${ZT_DIR}/thirdparty/cgltf" "${ZT_DIR}/thirdparty/stb" "${ZT_DIR}/thirdparty/xatlas" "${ZT_DIR}/thirdparty/meshoptimizer" "${ZT_DIR}/thirdparty/fqms")
target_link_libraries(ZinoTrellis PRIVATE ggml)

if(APPLE)
    set_target_properties(ZinoTrellis PROPERTIES
        FRAMEWORK TRUE
        PUBLIC_HEADER zinotrellis.h
        MACOSX_FRAMEWORK_IDENTIFIER com.zinoagent.ZinoTrellis
        INSTALL_NAME_DIR "@rpath"
        BUILD_WITH_INSTALL_NAME_DIR ON)
    target_link_options(ZinoTrellis PRIVATE "-Wl,-exported_symbols_list,${CMAKE_CURRENT_SOURCE_DIR}/exports.txt" "-Wl,-dead_strip")
elseif(UNIX)
    find_package(Threads REQUIRED)
    target_link_libraries(ZinoTrellis PRIVATE Threads::Threads)
    target_link_options(ZinoTrellis PRIVATE "-Wl,--exclude-libs,ALL" "-Wl,--gc-sections" "-Wl,--no-undefined")
endif()

if(ZT_TOOLS)
    add_executable(zinotrellis-cli tools/cli.cpp)
    target_link_libraries(zinotrellis-cli PRIVATE ZinoTrellis)
endif()
