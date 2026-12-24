// ZinoTrellis: the small C interface ZinoAgent uses for TRELLIS.2 (picture -> textured 3D model).
// It is a framework of its own because trellis.cpp needs its own version of ggml, which would
// clash with the copies inside ZinoGen.framework and llama.xcframework.
#ifndef ZINOTRELLIS_H
#define ZINOTRELLIS_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ZT_API __attribute__((visibility("default")))

// Same values as zg_status in zinogen.h.
typedef enum {
    ZT_OK = 0,
    ZT_INVALID = 1,
    ZT_LOAD_FAILED = 2,
    ZT_OUT_OF_MEMORY = 3,
    ZT_FAILED = 4,
    ZT_CANCELLED = 5,
} zt_status;

// Called on the generating thread. `total` is 0 when unknown. Return false to cancel.
typedef bool (*zt_progress_cb)(const char* stage, int64_t done, int64_t total, void* user);

typedef struct {
    // The seven GGUF files of TRELLIS.2 at 512 resolution. Each is loaded, used and freed in turn.
    const char* image_encoder;      // dinov3
    const char* structure_flow;     // ss_flow
    const char* structure_decoder;  // ss_dec
    const char* shape_flow;         // shape_flow_512
    const char* shape_decoder;      // shape_dec
    const char* texture_flow;       // tex_flow_512; NULL with texture_decoder for an untextured model
    const char* texture_decoder;    // tex_dec

    const uint8_t* rgba;            // 8-bit RGBA, straight alpha; transparent pixels are background
    int width;
    int height;
    int steps;                      // 0 = 12, as in the original
    uint32_t seed;
    int triangles;                  // target after simplifying; 0 = 100000
    int texture_size;               // 0 = 1024
    int threads;                    // 0 = automatic
    bool gpu;
    const char* output_glb;
} zt_request;

typedef struct {
    int vertices;
    int triangles;
} zt_info;

ZT_API zt_status zt_make_mesh(const zt_request* req, zt_progress_cb progress, void* user, zt_info* info);
// Message for the last failure on this thread.
ZT_API const char* zt_last_error(void);
ZT_API const char* zt_engine_version(void);

#ifdef __cplusplus
}
#endif
#endif
