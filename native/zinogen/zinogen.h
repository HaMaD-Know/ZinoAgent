// ZinoGen: the small C interface ZinoAgent uses for on-device GGUF image, video and 3D models.
// Everything else (stable-diffusion.cpp, ggml) stays hidden inside the framework, so its ggml can
// never clash with the copy inside llama.xcframework.
#ifndef ZINOGEN_H
#define ZINOGEN_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ZG_API __attribute__((visibility("default")))

typedef enum {
    ZG_OK = 0,
    ZG_INVALID = 1,       // bad arguments or unsupported settings
    ZG_LOAD_FAILED = 2,   // the model file could not be used
    ZG_OUT_OF_MEMORY = 3,
    ZG_FAILED = 4,        // generation failed
    ZG_CANCELLED = 5,
} zg_status;

// Message for the last failure on this thread.
ZG_API const char* zg_last_error(void);
ZG_API const char* zg_engine_version(void);
// True when a Metal (or other GPU) device is usable.
ZG_API bool zg_has_gpu(void);

// Called on the generating thread. `total` is 0 when unknown. Return false to cancel.
typedef bool (*zg_progress_cb)(const char* stage, int64_t done, int64_t total, void* user);

// ---- images and video (stable-diffusion.cpp) ----

// Unused paths are NULL. `checkpoint` is an all-in-one file; `diffusion` a bare diffusion model.
typedef struct {
    const char* checkpoint;
    const char* diffusion;
    const char* high_noise_diffusion;
    const char* clip_l;
    const char* clip_g;
    const char* t5;
    const char* llm;
    const char* clip_vision;
    const char* vae;
    const char* tiny_vae;
    int threads;          // 0 = automatic
    bool gpu;             // false = CPU only (slower)
    float memory_gb;      // budget for weights and work buffers; 0 = engine default
} zg_model;

typedef struct zg_engine zg_engine;

ZG_API zg_status zg_open(const zg_model* model, zg_engine** out);
ZG_API void zg_close(zg_engine* engine);
ZG_API bool zg_can_make_images(zg_engine* engine);
ZG_API bool zg_can_make_video(zg_engine* engine);
// e.g. "SD 1.x" or "Wan 2.x"; "Unknown" when the file is not recognised. Valid until zg_close.
ZG_API const char* zg_family(zg_engine* engine);
// Safe from any thread.
ZG_API void zg_cancel(zg_engine* engine);

// 8-bit RGB, rows top to bottom, tightly packed.
typedef struct {
    const uint8_t* rgb;
    int width;
    int height;
} zg_image;

typedef struct {
    const char* prompt;
    const char* negative_prompt;
    int width;
    int height;
    int steps;            // 0 = engine default
    float guidance;       // < 0 = engine default
    int64_t seed;
    const char* sampler;  // NULL = automatic
    zg_image init;        // rgb == NULL for text-only
    float strength;       // image-to-image only
    bool tiled_decode;    // lower memory while decoding
    int frames;           // video only; the engine rounds to what the model supports
    int fps;              // video only
    float flow_shift;     // <= 0 = automatic
} zg_request;

// Receives each finished picture or video frame in order. Return false to stop.
typedef bool (*zg_frame_cb)(const zg_image* frame, int index, int count, int fps, void* user);

ZG_API zg_status zg_make_image(zg_engine* engine, const zg_request* req, zg_progress_cb progress, zg_frame_cb frame, void* user);
ZG_API zg_status zg_make_video(zg_engine* engine, const zg_request* req, zg_progress_cb progress, zg_frame_cb frame, void* user);

// ---- 3D (TripoSR) ----

typedef struct {
    const char* model_path;     // TripoSR GGUF
    const uint8_t* rgba;        // 8-bit RGBA; transparent pixels are background
    int width;
    int height;
    int resolution;             // surface grid, 64-320 (original default: 256)
    float foreground_ratio;     // 0 = 0.85, as in the original
    int threads;                // 0 = automatic
    bool gpu;
    const char* output_glb;
} zg_mesh_request;

typedef struct {
    int vertices;
    int triangles;
} zg_mesh_info;

ZG_API zg_status zg_make_mesh(const zg_mesh_request* req, zg_progress_cb progress, void* user, zg_mesh_info* info);

#ifdef __cplusplus
}
#endif
#endif
