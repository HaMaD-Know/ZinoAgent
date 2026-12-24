// Images and video: a thin wrapper over stable-diffusion.cpp's C API, set up for small memory.
#include "common.h"
#include "stable-diffusion.h"

#include <atomic>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

struct zg_engine {
    sd_ctx_t* ctx = nullptr;
    std::string family;
    zg_progress_cb progress = nullptr;
    void* user = nullptr;
    std::atomic<bool> cancelled{false};
};

namespace {

zg_status from_sd(sd_status_t s) {
    switch (s) {
        case SD_STATUS_OK: return ZG_OK;
        case SD_STATUS_OUT_OF_MEMORY: return ZG_OUT_OF_MEMORY;
        case SD_STATUS_LOAD_FAILED: return ZG_LOAD_FAILED;
        case SD_STATUS_GENERATION_FAILED: return ZG_FAILED;
        case SD_STATUS_CANCELLED: return ZG_CANCELLED;
        default: return ZG_INVALID;
    }
}

zg_status fail_sd(sd_status_t s) {
    const char* m = sd_get_last_error();
    zg_set_error(m && *m ? m : "The image engine reported an error without details.");
    return from_sd(s);
}

// Collects option errors so a rejected setting is reported instead of silently ignored.
struct Options {
    sd_opt_t* o;
    sd_status_t status = SD_STATUS_OK;
    std::string error;

    explicit Options(sd_opt_t* opt) : o(opt) {}
    ~Options() { sd_opt_free(o); }
    Options(const Options&) = delete;
    Options& operator=(const Options&) = delete;

    void check(sd_status_t s, const char* key) {
        if (s == SD_STATUS_OK || status != SD_STATUS_OK) return;
        status = s;
        const char* m = sd_get_last_error();
        error = std::string(key) + ": " + (m ? m : "rejected");
    }
    void str(const char* k, const char* v) {
        if (v) check(sd_opt_set_string(o, k, v), k);
    }
    void num(const char* k, int64_t v) { check(sd_opt_set_int(o, k, v), k); }
    void real(const char* k, double v) { check(sd_opt_set_float(o, k, v), k); }
    void flag(const char* k, bool v) { check(sd_opt_set_bool(o, k, v), k); }
};

// The engine may read model files, never write anything itself.
bool allow_file(const char*, sd_dgl_file_access_t access, void*) { return access != SD_DGL_FILE_WRITE; }

void on_progress(const sd_generation_progress_t* p, void* data) {
    auto* e = static_cast<zg_engine*>(data);
    if (!e->progress || !p) return;
    if (!e->progress(p->stage ? p->stage : "", p->completed, p->total, e->user)) zg_cancel(e);
}

void fill(Options& o, const zg_request& r) {
    o.str("prompt", r.prompt ? r.prompt : "");
    if (r.negative_prompt && *r.negative_prompt) o.str("negative_prompt", r.negative_prompt);
    o.num("width", r.width);
    o.num("height", r.height);
    o.num("seed", r.seed);
    if (r.steps > 0) o.num("sample.steps", r.steps);
    if (r.guidance >= 0) o.real("sample.guidance.txt_cfg", r.guidance);
    if (r.sampler && *r.sampler) o.str("sample.method", r.sampler);
    if (r.flow_shift > 0) o.real("sample.flow_shift", r.flow_shift);
    if (r.tiled_decode) o.flag("vae_tiling.enabled", true);
    if (r.init.rgb) {
        const int64_t shape[] = {3, r.init.width, r.init.height};
        sd_tensor_t* t = sd_tensor_create(SD_TENSOR_U8, 3, shape, r.init.rgb, (size_t)r.init.width * r.init.height * 3);
        o.check(t ? sd_opt_set_tensor(o.o, "init_image", t) : SD_STATUS_INVALID_ARGUMENT, "init_image");
        sd_tensor_free(t);
        o.real("strength", r.strength);
    }
}

zg_status run(zg_engine* e, const zg_request* r, bool video, zg_progress_cb progress, zg_frame_cb frame, void* user) {
    if (!e || !r || !frame || r->width <= 0 || r->height <= 0) {
        zg_set_error("Invalid generation request.");
        return ZG_INVALID;
    }
    Options o(video ? sd_vid_gen_opt_create() : sd_img_gen_opt_create());
    if (!o.o) return fail_sd(SD_STATUS_OUT_OF_MEMORY);
    fill(o, *r);
    if (video) {
        o.num("video_frames", r->frames > 0 ? r->frames : 17);
        o.num("fps", r->fps > 0 ? r->fps : 16);
        if (r->tiled_decode) o.flag("vae_tiling.temporal_tiling", true);
    }
    if (o.status != SD_STATUS_OK) {
        zg_set_error(o.error);
        return from_sd(o.status);
    }

    e->cancelled = false;
    sd_cancel_generation(e->ctx, SD_CANCEL_RESET);
    e->progress = progress;
    e->user = user;
    sd_result_t* res = nullptr;
    const sd_status_t s = video ? sd_generate_video(e->ctx, o.o, &res) : sd_generate_image(e->ctx, o.o, &res);
    e->progress = nullptr;
    e->user = nullptr;
    if (e->cancelled) {
        sd_result_free(res);
        zg_set_error("Cancelled");
        return ZG_CANCELLED;
    }
    if (s != SD_STATUS_OK) return fail_sd(s);

    const size_t n = sd_result_get_image_count(res);
    const int fps = sd_result_get_fps(res);
    zg_status out = n ? ZG_OK : ZG_FAILED;
    if (!n) zg_set_error("The model finished without producing a picture.");
    std::vector<uint8_t> rgb;
    for (size_t i = 0; i < n && out == ZG_OK; ++i) {
        const sd_tensor_t* t = sd_result_get_image(res, i);
        const int64_t c = t ? sd_tensor_dim(t, 0) : 0, w = t ? sd_tensor_dim(t, 1) : 0, h = t ? sd_tensor_dim(t, 2) : 0;
        const auto* px = t ? static_cast<const uint8_t*>(sd_tensor_data(t)) : nullptr;
        if (!px || (c != 3 && c != 4)) {
            zg_set_error("The model returned an unexpected picture format.");
            out = ZG_FAILED;
            break;
        }
        zg_image img{px, (int)w, (int)h};
        if (c == 4) {
            rgb.resize((size_t)w * h * 3);
            for (int64_t p = 0; p < w * h; ++p) std::memcpy(&rgb[p * 3], px + p * 4, 3);
            img.rgb = rgb.data();
        }
        if (!frame(&img, (int)i, (int)n, fps, user)) {
            zg_set_error("Cancelled");
            out = ZG_CANCELLED;
        }
    }
    sd_result_free(res);
    return out;
}

}  // namespace

const char* zg_engine_version(void) { return "stable-diffusion.cpp " ZG_SD_COMMIT; }

zg_status zg_open(const zg_model* m, zg_engine** out) {
    if (!out) return ZG_INVALID;
    *out = nullptr;
    if (!zg_cpu_ok()) return ZG_INVALID;
    if (!m || (!m->checkpoint && !m->diffusion)) {
        zg_set_error("No model file was given.");
        return ZG_INVALID;
    }
    Options o(sd_ctx_opt_create());
    if (!o.o) return fail_sd(SD_STATUS_OUT_OF_MEMORY);
    o.str("model_path", m->checkpoint);
    o.str("diffusion_model_path", m->diffusion);
    o.str("high_noise_diffusion_model_path", m->high_noise_diffusion);
    o.str("clip_l_path", m->clip_l);
    o.str("clip_g_path", m->clip_g);
    o.str("t5xxl_path", m->t5);
    o.str("llm_path", m->llm);
    o.str("clip_vision_path", m->clip_vision);
    o.str("vae_path", m->vae);
    o.str("taesd_path", m->tiny_vae);
    o.num("n_threads", zg_threads(m->threads));
    if (!m->gpu) o.str("backend", "cpu");
    // One stage in memory at a time: encode the text, free the encoder, sample, free, decode.
    o.flag("run_once", true);
    o.flag("enable_mmap", true);
    o.flag("disable_prefetch", true);
    if (m->memory_gb > 0) {
        char b[32];
        std::snprintf(b, sizeof b, "%.2f", m->memory_gb);
        o.str("max_vram", b);
        o.str("max_ram", b);
    }
    if (o.status != SD_STATUS_OK) {
        zg_set_error(o.error);
        return from_sd(o.status);
    }

    auto* e = new zg_engine();
    sd_status_t s = sd_ctx_create(o.o, &e->ctx);
    if (s == SD_STATUS_OK) s = sd_ctx_set_file_access_callback(e->ctx, allow_file, nullptr);
    if (s == SD_STATUS_OK) s = sd_ctx_set_progress_callback(e->ctx, on_progress, e, nullptr);
    if (s != SD_STATUS_OK) {
        const zg_status r = fail_sd(s);
        zg_close(e);
        return r;
    }
    const char* fam = sd_get_model_version_name(e->ctx);
    e->family = fam ? fam : "Unknown";
    if (!sd_ctx_supports_image_generation(e->ctx) && !sd_ctx_supports_video_generation(e->ctx)) {
        const char* why = sd_get_last_error();
        zg_set_error(why && *why ? std::string("This model file is not usable: ") + why : "This model type is not recognised by the image and video engine.");
        zg_close(e);
        return ZG_LOAD_FAILED;
    }
    *out = e;
    return ZG_OK;
}

void zg_close(zg_engine* e) {
    if (!e) return;
    sd_ctx_free(e->ctx);
    delete e;
}

bool zg_can_make_images(zg_engine* e) { return e && sd_ctx_supports_image_generation(e->ctx); }
bool zg_can_make_video(zg_engine* e) { return e && sd_ctx_supports_video_generation(e->ctx); }
const char* zg_family(zg_engine* e) { return e ? e->family.c_str() : "Unknown"; }

void zg_cancel(zg_engine* e) {
    if (!e) return;
    e->cancelled = true;
    sd_cancel_generation(e->ctx, SD_CANCEL_ALL);
}

zg_status zg_make_image(zg_engine* e, const zg_request* r, zg_progress_cb p, zg_frame_cb f, void* u) { return run(e, r, false, p, f, u); }
zg_status zg_make_video(zg_engine* e, const zg_request* r, zg_progress_cb p, zg_frame_cb f, void* u) { return run(e, r, true, p, f, u); }
