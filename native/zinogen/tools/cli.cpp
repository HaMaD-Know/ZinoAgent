// Command-line test tool for the ZinoGen interface (not shipped in the app).
//   zinogen-cli mesh  model.gguf picture.rgba WIDTH HEIGHT out.glb [resolution]
//   zinogen-cli image out-prefix WIDTH HEIGHT STEPS GUIDANCE "prompt" checkpoint=... [diffusion=... t5=... vae=...]
//   zinogen-cli video out-prefix WIDTH HEIGHT STEPS GUIDANCE "prompt" frames=17 diffusion=... t5=... vae=...
// Pictures are written as PPM files. memory=GB limits the memory budget, cancel=N stops after N progress events.
#include "zinogen.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <map>
#include <string>
#include <vector>

static std::string prefix;
static int cancel_after = 0, events = 0;
static std::string last_stage;
static auto t0 = std::chrono::steady_clock::now();

static bool on_progress(const char* stage, int64_t done, int64_t total, void*) {
    if (stage != last_stage || done == total || last_stage == "sampling") {
        std::printf("[%6.1fs] %s %lld/%lld\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(), stage, (long long)done, (long long)total);
        std::fflush(stdout);
        last_stage = stage;
    }
    return !cancel_after || ++events < cancel_after;
}

static bool on_frame(const zg_image* f, int i, int n, int fps, void*) {
    const std::string name = prefix + (n > 1 ? "-" + std::to_string(i) : "") + ".ppm";
    std::ofstream o(name, std::ios::binary);
    o << "P6\n" << f->width << " " << f->height << "\n255\n";
    o.write(reinterpret_cast<const char*>(f->rgb), (std::streamsize)f->width * f->height * 3);
    std::printf("frame %d/%d %dx%d fps=%d -> %s\n", i + 1, n, f->width, f->height, fps, name.c_str());
    return true;
}

static int report(zg_status s) {
    if (s != ZG_OK) std::printf("status %d: %s\n", s, zg_last_error());
    std::printf("done in %.1fs\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count());
    return s;
}

int main(int argc, char** argv) {
    if (argc >= 7 && !std::strcmp(argv[1], "mesh")) {
        std::ifstream f(argv[3], std::ios::binary);
        std::vector<char> px((std::istreambuf_iterator<char>(f)), {});
        const int w = std::atoi(argv[4]), h = std::atoi(argv[5]);
        if (px.size() != (size_t)w * h * 4) return std::printf("picture size does not match\n"), 2;
        if (const char* c = std::getenv("ZG_CANCEL")) cancel_after = std::atoi(c);
        zg_mesh_request r{};
        r.model_path = argv[2];
        r.rgba = reinterpret_cast<uint8_t*>(px.data());
        r.width = w;
        r.height = h;
        r.output_glb = argv[6];
        r.resolution = argc > 7 ? std::atoi(argv[7]) : 256;
        r.threads = 4;
        zg_mesh_info info{};
        const zg_status s = zg_make_mesh(&r, on_progress, nullptr, &info);
        std::printf("%d vertices, %d triangles\n", info.vertices, info.triangles);
        return report(s);
    }
    if (argc < 9) return std::printf("see tools/cli.cpp for usage\n"), 2;
    const bool video = !std::strcmp(argv[1], "video");
    prefix = argv[2];
    std::map<std::string, std::string> kv;
    for (int i = 8; i < argc; ++i) {
        const char* eq = std::strchr(argv[i], '=');
        if (eq) kv[std::string(argv[i], (size_t)(eq - argv[i]))] = eq + 1;
    }
    auto get = [&](const char* k) { return kv.count(k) ? kv[k].c_str() : nullptr; };
    auto num = [&](const char* k, double d) { return kv.count(k) ? std::atof(kv[k].c_str()) : d; };
    zg_model m{};
    m.checkpoint = get("checkpoint");
    m.diffusion = get("diffusion");
    m.t5 = get("t5");
    m.clip_l = get("clip_l");
    m.vae = get("vae");
    m.tiny_vae = get("tiny_vae");
    m.threads = 4;
    m.memory_gb = (float)num("memory", 0);
    cancel_after = (int)num("cancel", 0);
    zg_engine* e = nullptr;
    if (zg_status s = zg_open(&m, &e)) return report(s);
    std::printf("%s | %s | images %d video %d gpu %d\n", zg_engine_version(), zg_family(e), zg_can_make_images(e), zg_can_make_video(e), zg_has_gpu());
    zg_request r{};
    r.width = std::atoi(argv[3]);
    r.height = std::atoi(argv[4]);
    r.steps = std::atoi(argv[5]);
    r.guidance = (float)std::atof(argv[6]);
    r.prompt = argv[7];
    r.sampler = get("sampler");
    r.seed = 42;
    r.frames = (int)num("frames", 17);
    r.tiled_decode = num("tiled", 0) > 0;
    r.flow_shift = (float)num("shift", 0);
    std::vector<char> init;
    if (const char* p = get("init")) {  // raw RGB of WIDTH x HEIGHT
        std::ifstream f(p, std::ios::binary);
        init.assign((std::istreambuf_iterator<char>(f)), {});
        if (init.size() != (size_t)r.width * r.height * 3) return std::printf("init size does not match\n"), 2;
        r.init = {reinterpret_cast<uint8_t*>(init.data()), r.width, r.height};
        r.strength = (float)num("strength", 0.6);
    }
    const zg_status s = video ? zg_make_video(e, &r, on_progress, on_frame, nullptr) : zg_make_image(e, &r, on_progress, on_frame, nullptr);
    zg_close(e);
    return report(s);
}
