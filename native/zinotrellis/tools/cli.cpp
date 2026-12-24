// Test tool, not part of the app.
//   zinotrellis-cli models-dir picture.rgba W H out.glb [steps] [triangles] [texture 0|1] [cancel-after-events]
// models-dir holds dinov3, ss_flow, ss_dec, shape_flow_512, shape_dec, tex_flow_512 and tex_dec (.gguf).
#include "zinotrellis.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

static int cancel_after = 0, events = 0;
static const auto t0 = std::chrono::steady_clock::now();
static double seconds() { return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(); }

static bool on_progress(const char* stage, int64_t done, int64_t total, void*) {
    static std::string last;
    static int64_t shown = -1;
    const int64_t tenth = total ? done * 10 / total : 0;
    if (stage != last || tenth != shown) {
        std::printf("[%7.1fs] %s %lld/%lld\n", seconds(), stage, (long long)done, (long long)total);
        std::fflush(stdout);
        last = stage;
        shown = tenth;
    }
    return !cancel_after || ++events < cancel_after;
}

int main(int argc, char** argv) {
    if (argc < 6) { std::puts("usage: zinotrellis-cli models-dir picture.rgba W H out.glb [steps] [triangles] [texture] [cancel]"); return 2; }
    const std::string d = std::string(argv[1]) + "/";
    const std::string files[] = {d + "dinov3.gguf", d + "ss_flow.gguf", d + "ss_dec.gguf", d + "shape_flow_512.gguf", d + "shape_dec.gguf", d + "tex_flow_512.gguf", d + "tex_dec.gguf"};
    std::ifstream f(argv[2], std::ios::binary);
    const std::vector<char> px((std::istreambuf_iterator<char>(f)), {});
    zt_request r{};
    r.width = std::atoi(argv[3]);
    r.height = std::atoi(argv[4]);
    if (px.size() != (size_t)r.width * r.height * 4) { std::puts("picture size does not match"); return 2; }
    r.rgba = (const uint8_t*)px.data();
    r.output_glb = argv[5];
    r.steps = argc > 6 ? std::atoi(argv[6]) : 0;
    r.triangles = argc > 7 ? std::atoi(argv[7]) : 0;
    const bool texture = argc <= 8 || std::atoi(argv[8]);
    cancel_after = argc > 9 ? std::atoi(argv[9]) : 0;
    r.seed = 42;
    r.threads = 4;
    r.gpu = std::getenv("ZT_GPU") != nullptr;
    r.image_encoder = files[0].c_str();
    r.structure_flow = files[1].c_str();
    r.structure_decoder = files[2].c_str();
    r.shape_flow = files[3].c_str();
    r.shape_decoder = files[4].c_str();
    if (texture) { r.texture_flow = files[5].c_str(); r.texture_decoder = files[6].c_str(); }
    zt_info info{};
    const zt_status s = zt_make_mesh(&r, on_progress, nullptr, &info);
    std::printf("%s | %d vertices, %d triangles\n", zt_engine_version(), info.vertices, info.triangles);
    if (s != ZT_OK) std::printf("status %d: %s\n", s, zt_last_error());
    std::printf("done in %.1fs\n", seconds());
    return s;
}
