// TRELLIS.2 at 512 resolution, following src/trellis_cli.cpp of trellis.cpp (MIT) stage by stage.
// One network is in memory at a time.
#include "zinotrellis.h"
#include "compute.h"

#include "dinov3.h"
#include "dit.h"
#include "dual_grid.h"
#include "flow_runner.h"
#include "mesh_glb.h"
#include "preprocess.h"
#include "remesh_dc.h"
#include "shape_decoder.h"
#include "ss_decoder.h"
#include "trellis_model.h"
#include "tri_bvh.h"
#include "uv_bake.h"

#include "gguf.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <memory>
#include <new>
#include <random>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#ifdef __APPLE__
#include <sys/sysctl.h>
#endif

namespace trellis {
extern int g_cpu_threads;
}

namespace {

using Floats = std::vector<float>;
using Coords = std::vector<std::array<int, 3>>;

constexpr int kRes = 512, kLatent = 32;

// Latent statistics published with the model.
const float kShapeMean[32] = {
    0.781296f, 0.018091f, -0.495192f, -0.558457f, 1.060530f, 0.093252f, 1.518149f, -0.933218f,
    -0.732996f, 2.604095f, -0.118341f, -2.143904f, 0.495076f, -2.179512f, -2.130751f, -0.996944f,
    0.261421f, -2.217463f, 1.260067f, -0.150213f, 3.790713f, 1.481266f, -1.046058f, -1.523667f,
    -0.059621f, 2.220780f, 1.621212f, 0.877230f, 0.567247f, -3.175944f, -3.186688f, 1.578665f};

const float kShapeStd[32] = {
    5.972266f, 4.706852f, 5.445010f, 5.209927f, 5.320220f, 4.547237f, 5.020802f, 5.444004f,
    5.226681f, 5.683095f, 4.831436f, 5.286469f, 5.652043f, 5.367606f, 5.525084f, 4.730578f,
    4.805265f, 5.124013f, 5.530808f, 5.619001f, 5.103930f, 5.417670f, 5.269677f, 5.547194f,
    5.634698f, 5.235274f, 6.110351f, 5.511298f, 6.237273f, 4.879207f, 5.347008f, 5.405691f};

const float kTexMean[32] = {
    3.501659f, 2.212398f, 2.226094f, 0.251093f, -0.026248f, -0.687364f, 0.439898f, -0.928075f,
    0.029398f, -0.339596f, -0.869527f, 1.038479f, -0.972385f, 0.126042f, -1.129303f, 0.455149f,
    -1.209521f, 2.069067f, 0.544735f, 2.569128f, -0.323407f, 2.293000f, -1.925608f, -1.217717f,
    1.213905f, 0.971588f, -0.023631f, 0.106750f, 2.021786f, 0.250524f, -0.662387f, -0.768862f};

const float kTexStd[32] = {
    2.665652f, 2.743913f, 2.765121f, 2.595319f, 3.037293f, 2.291316f, 2.144656f, 2.911822f,
    2.969419f, 2.501689f, 2.154811f, 3.163343f, 2.621215f, 2.381943f, 3.186697f, 3.021588f,
    2.295916f, 3.234985f, 3.233086f, 2.260140f, 2.874801f, 2.810596f, 3.292720f, 2.674999f,
    2.680878f, 2.372054f, 2.451546f, 2.353556f, 2.995195f, 2.379849f, 2.786195f, 2.775190f};

struct Error : std::runtime_error {
    zt_status status;
    Error(zt_status s, const std::string& m) : std::runtime_error(m), status(s) {}
};
thread_local std::string g_error;

// Reports progress; throws when the user cancelled.
struct Ticker {
    zt_progress_cb callback;
    void* user;
    bool stopped = false;
    bool ask(const char* stage, int64_t done, int64_t total) {
        if (!stopped && callback && !callback(stage, done, total, user)) stopped = true;
        return !stopped;
    }
    void operator()(const char* stage, int64_t done, int64_t total) {
        if (!ask(stage, done, total)) throw Error(ZT_CANCELLED, "Cancelled");
    }
};

// Clears the piece callback when a stage ends, also after an exception.
struct Pieces {
    explicit Pieces(std::function<bool(float)> f) { zt_on_piece = std::move(f); }
    ~Pieces() { zt_on_piece = nullptr; }
};

struct Net {
    trellis::Model m;
    Net(const char* path, const char* arch, bool gpu) {
        check(path, arch);
        m = trellis::Model::load(path, gpu ? 0 : -1);
    }
    ~Net() { m.free(); }
    Net(const Net&) = delete;
    Net& operator=(const Net&) = delete;

    // The engine trusts its files, so look at the header before handing one over.
    static void check(const char* path, const char* arch) {
        ggml_context* meta = nullptr;
        gguf_init_params p{true, &meta};
        std::unique_ptr<gguf_context, decltype(&gguf_free)> g(path ? gguf_init_from_file(path, p) : nullptr, gguf_free);
        std::unique_ptr<ggml_context, decltype(&ggml_free)> hold(meta, ggml_free);
        if (!g) throw Error(ZT_LOAD_FAILED, "A model file could not be read. It may be incomplete; download it again.");
        const int64_t key = gguf_find_key(g.get(), "general.architecture");
        const std::string have = key >= 0 && gguf_get_kv_type(g.get(), key) == GGUF_TYPE_STRING ? gguf_get_val_str(g.get(), key) : "";
        if (have != arch) throw Error(ZT_LOAD_FAILED, "Expected a “" + std::string(arch) + "” file, but got “" + have + "”.");
        size_t end = 0;
        for (int64_t i = 0; i < gguf_get_n_tensors(g.get()); ++i) end = std::max(end, gguf_get_tensor_offset(g.get(), i) + gguf_get_tensor_size(g.get(), i));
        FILE* f = std::fopen(path, "rb");
        const bool whole = f && fseeko(f, 0, SEEK_END) == 0 && (size_t)ftello(f) >= gguf_get_data_offset(g.get()) + end;
        if (f) std::fclose(f);
        if (!whole) throw Error(ZT_LOAD_FAILED, "A model file is incomplete. Download it again.");
    }
};

int threads(int requested) {
    if (requested > 0) return std::min(requested, 16);
    return std::max(1, std::min(4, (int)std::thread::hardware_concurrency() / 2));
}

bool cpu_ok() {
#ifdef __APPLE__
    for (const char* feature : {"hw.optional.arm.FEAT_DotProd", "hw.optional.arm.FEAT_FP16"}) {
        int value = 0;
        size_t size = sizeof value;
        if (sysctlbyname(feature, &value, &size, nullptr, 0) != 0 || value == 0) return false;
    }
#endif
    return true;
}

// Crops to the subject with a 10% margin, on black.
std::vector<unsigned char> cut_out(const zt_request& r, int& size) {
    const int W = r.width, H = r.height;
    int x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (int y = 0; y < H; ++y)
        for (int x = 0; x < W; ++x)
            if (r.rgba[((size_t)y * W + x) * 4 + 3] > 204) {
                x0 = std::min(x0, x); y0 = std::min(y0, y);
                x1 = std::max(x1, x); y1 = std::max(y1, y);
            }
    if (x1 < 0) throw Error(ZT_INVALID, "The picture is empty after removing the background.");
    const int cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, half = (int)((std::max(x1 - x0, y1 - y0) / 2 + 1) * 1.10f);
    size = 2 * half;
    std::vector<unsigned char> out((size_t)size * size * 4, 0);
    for (int y = 0; y < size; ++y)
        for (int x = 0; x < size; ++x) {
            const int sx = cx - half + x, sy = cy - half + y;
            if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
            const uint8_t* s = r.rgba + ((size_t)sy * W + sx) * 4;
            unsigned char* d = &out[((size_t)y * size + x) * 4];
            for (int c = 0; c < 3; ++c) d[c] = (unsigned char)(s[c] * (s[3] / 255.0f));
            d[3] = s[3];
        }
    return out;
}

struct Sampler {
    Ticker& tick;
    std::mt19937 rng;
    std::normal_distribution<float> normal{0.f, 1.f};

    Floats noise(size_t n) {
        Floats v(n);
        for (float& x : v) x = normal(rng);
        return v;
    }

    // Runs one flow network. `side` holds extra input channels that stay fixed (the shape, for the texture).
    Floats run(const char* stage, trellis::DitRunner& net, int tokens, int channels, const Floats* side, const Floats& cond, const trellis::SamplerParams& sp) {
        const Floats none(cond.size(), 0.f);
        const bool guided = sp.guidance_strength != 1.0f;
        int step = 0, pass = 0;
        float last = -1;
        // A step has two passes while guidance is on.
        const auto passes = [&] { const float t = last / 1000.f; return guided && sp.gi0 <= t && t <= sp.gi1 ? 2 : 1; };
        Pieces pieces([&](float share) {
            const float inside = std::min(1.f, (pass - 1 + share) / passes());
            return tick.ask(stage, (int64_t)((std::max(1, step) - 1 + inside) * 100), (int64_t)sp.steps * 100);
        });
        const trellis::FlowFwd forward = [&](const Floats& x, float t, const trellis::FlowCond& c) {
            if (t != last) { ++step; pass = 0; last = t; }
            ++pass;
            if (!side) return net.forward(x, t, c);
            const size_t extra = side->size() / tokens;
            Floats both(((size_t)channels + extra) * tokens);
            for (int n = 0; n < tokens; ++n) {
                std::copy_n(&x[(size_t)n * channels], channels, &both[n * (channels + extra)]);
                std::copy_n(&(*side)[n * extra], extra, &both[n * (channels + extra) + channels]);
            }
            return net.forward(both, t, c);
        };
        Floats out = trellis::sample_flow(forward, noise((size_t)channels * tokens), trellis::FlowCond(cond.data()), trellis::FlowCond(none.data()), sp);
        for (float v : out) if (!std::isfinite(v)) throw Error(ZT_FAILED, "The calculation gave invalid numbers.");
        return out;
    }
};

trellis::SamplerParams sampling(int steps, float strength, float rescale, float to, float shift) {
    trellis::SamplerParams p;
    p.steps = steps;
    p.guidance_strength = strength;
    p.guidance_rescale = rescale;
    p.gi0 = 0.6f;
    p.gi1 = to;
    p.rescale_t = shift;
    return p;
}

trellis::DiTParams network(int in, int out) {
    trellis::DiTParams p;
    p.in_ch = in;
    p.out_ch = out;
    p.d_cond = 1024;
    return p;
}

Floats scaled(Floats v, const float* mean, const float* deviation) {
    for (size_t i = 0; i < v.size(); ++i) v[i] = v[i] * deviation[i % kLatent] + mean[i % kLatent];
    return v;
}

void make(const zt_request& r, Ticker& tick, zt_info* info) {
    const int steps = r.steps > 0 ? std::min(r.steps, 50) : 12;
    const bool textured = r.texture_flow && r.texture_decoder;
    trellis::g_cpu_threads = threads(r.threads);
    for (const char* p : {r.image_encoder, r.structure_flow, r.structure_decoder, r.shape_flow, r.shape_decoder})
        if (!p) throw Error(ZT_INVALID, "A part of the 3D model is missing.");
    Sampler sampler{tick, std::mt19937(r.seed)};

    tick("reading picture", 0, 1);
    Floats cond;
    {
        int size = 0;
        const auto picture = cut_out(r, size);
        const Floats pixels = trellis::normalize_cutout(picture, size, kRes);
        Net net(r.image_encoder, "dinov3-vitl16", r.gpu);
        Pieces pieces([&](float share) { return tick.ask("reading picture", (int64_t)(share * 100), 100); });
        cond = trellis::dinov3_encode(net.m, pixels, kRes);
    }
    const int cond_tokens = (int)(cond.size() / 1024);

    // Rough blocks: which parts of a 32x32x32 grid are filled.
    Coords coords;
    {
        Floats z;
        {
            tick("structure", 0, steps * 100);
            Net net(r.structure_flow, "trellis2-ss-flow", r.gpu);
            std::unique_ptr<trellis::DitRunner> run(trellis::make_dense_runner(net.m, network(8, 8), 16, cond_tokens));
            z = sampler.run("structure", *run, 4096, 8, nullptr, cond, sampling(steps, 7.5f, 0.7f, 1.0f, 5.0f));
        }
        Floats grid(z.size());
        for (int c = 0; c < 8; ++c)
            for (int i = 0; i < 4096; ++i) grid[(size_t)c * 4096 + i] = z[c + 8 * (size_t)i];
        Net net(r.structure_decoder, "trellis2-ss-dec", r.gpu);
        Pieces pieces([&](float) { return tick.ask("structure", steps * 100, steps * 100); });
        coords = trellis::ss_coords(trellis::ss_decode(net.m, grid), 64, kLatent);
    }
    if (coords.empty()) throw Error(ZT_FAILED, "No solid shape was found in this picture. Try one clear object on a plain background, or another seed.");

    const int tokens = (int)coords.size();
    Floats shape;
    {
        tick("shape", 0, steps * 100);
        Net net(r.shape_flow, "trellis2-slat-flow", r.gpu);
        std::unique_ptr<trellis::DitRunner> run(trellis::make_sparse_runner(net.m, network(32, 32), coords, cond_tokens));
        shape = sampler.run("shape", *run, tokens, 32, nullptr, cond, sampling(steps, 7.5f, 0.5f, 1.0f, 3.0f));
    }

    trellis::ShapeOut fine;
    trellis::Mesh mesh;
    {
        tick("decoding shape", 0, 0);
        Net net(r.shape_decoder, "trellis2-shape-dec", r.gpu);
        Pieces pieces([&](float) { return tick.ask("decoding shape", 0, 0); });
        fine = trellis::shape_decode(net.m, scaled(shape, kShapeMean, kShapeStd), coords, kRes);
    }
    mesh = trellis::dual_grid_to_mesh(fine);
    Floats().swap(fine.feats7);
    if (mesh.faces.empty()) throw Error(ZT_FAILED, "The model has no surface. Try another picture or seed.");

    Floats material;  // per voxel: colour, metallic, roughness, alpha
    if (textured) {
        Floats latent;
        {
            tick("colour", 0, steps * 100);
            Net net(r.texture_flow, "trellis2-slat-flow", r.gpu);
            std::unique_ptr<trellis::DitRunner> run(trellis::make_sparse_runner(net.m, network(64, 32), coords, cond_tokens));
            latent = sampler.run("colour", *run, tokens, 32, &shape, cond, sampling(steps, 1.0f, 0.0f, 0.9f, 3.0f));
        }
        tick("decoding colour", 0, 0);
        Net net(r.texture_decoder, "trellis2-tex-dec", r.gpu);
        Pieces pieces([&](float) { return tick.ask("decoding colour", 0, 0); });
        material = trellis::tex_decode(net.m, scaled(std::move(latent), kTexMean, kTexStd), coords, fine.subs);
        for (float& v : material) v = std::min(1.f, std::max(0.f, v * 0.5f + 0.5f));
    }
    std::vector<std::vector<uint8_t>>().swap(fine.subs);

    // Clean, closed surface with fewer triangles.
    const float weld = 1.0f / (kRes * 8.0f);
    tick("surface", 0, 5);
    trellis::fill_holes(mesh.verts, mesh.faces, 3e-2f);
    trellis::weld_vertices(mesh.verts, mesh.faces, nullptr, weld);
    trellis::fill_small_holes(mesh.faces);
    tick("surface", 1, 5);
    const trellis::TriBvh tree = trellis::TriBvh::build(mesh.verts.data(), mesh.V(), mesh.faces.data(), mesh.F());
    trellis::Mesh closed = trellis::remesh_narrow_band_dc(mesh.verts.data(), mesh.V(), mesh.faces.data(), mesh.F(), tree, kRes, 1);
    const bool remeshed = closed.F() > 0;
    if (remeshed) {
        trellis::clean_mesh(closed.V(), closed.faces);
        trellis::drop_small_components(closed.verts, closed.faces, 0.02f);
    } else {
        closed = mesh;
    }
    tick("surface", 2, 5);
    Floats verts;
    std::vector<int32_t> faces;
    trellis::decimate_qem(closed.verts, closed.V(), closed.faces, closed.F(), r.triangles > 0 ? r.triangles : 100000, verts, faces);
    closed = {};
    trellis::weld_vertices(verts, faces, nullptr, weld);
    trellis::fill_small_holes(faces);
    trellis::drop_small_components(verts, faces, 0.03f);
    const int V = (int)(verts.size() / 3), F = (int)(faces.size() / 3);
    if (F == 0) throw Error(ZT_FAILED, "The model has no surface. Try another picture or seed.");

    tick("surface", 3, 5);
    bool written = false;
    if (textured) {
        const trellis::VoxelPbr voxels{&fine.coords, &material, kRes, &tree};
        const int T = r.texture_size > 0 ? std::min(r.texture_size, 4096) : 1024;
        trellis::BakedMesh baked = trellis::uv_bake(verts, V, faces, F, {}, T, &voxels);
        if (!baked.ok()) baked = trellis::uv_chart_project(verts, V, faces, F, {}, T, &voxels);
        if (!baked.ok()) throw Error(ZT_FAILED, "The texture could not be made.");
        tick("surface", 4, 5);
        written = trellis::write_glb_textured(r.output_glb, baked.verts.data(), (int64_t)baked.verts.size() / 3, baked.uv.data(), baked.faces.data(),
                                              (int64_t)baked.faces.size() / 3, baked.base.data(), baked.mr.data(), baked.T, !remeshed, r.seed, nullptr, false);
        if (info) *info = {(int)(baked.verts.size() / 3), (int)(baked.faces.size() / 3)};
    } else {
        written = trellis::write_glb(r.output_glb, verts.data(), V, faces.data(), F, nullptr, r.seed);
        if (info) *info = {V, F};
    }
    if (!written) {
        std::remove(r.output_glb);
        throw Error(ZT_FAILED, "The 3D file could not be written. Is the storage full?");
    }
}

}  // namespace

const char* zt_last_error(void) { return g_error.c_str(); }
const char* zt_engine_version(void) { return "trellis.cpp " ZT_COMMIT; }

zt_status zt_make_mesh(const zt_request* r, zt_progress_cb progress, void* user, zt_info* info) {
    Ticker tick{progress, user};
    const auto fail = [&](zt_status s, const std::string& m) {
        // Stopping a calculation surfaces as an engine error; report what really happened.
        g_error = tick.stopped ? "Cancelled" : m;
        return tick.stopped ? ZT_CANCELLED : s;
    };
    if (!r || !r->rgba || r->width <= 0 || r->height <= 0 || !r->output_glb) return fail(ZT_INVALID, "Invalid 3D request.");
    if (!cpu_ok()) return fail(ZT_INVALID, "GGUF 3D models need an A13, M1 or newer chip.");
    try {
        make(*r, tick, info);
        return ZT_OK;
    } catch (const Error& e) {
        return fail(e.status, e.what());
    } catch (const std::bad_alloc&) {
        return fail(ZT_OUT_OF_MEMORY, "Not enough memory.");
    } catch (const std::exception& e) {
        const std::string m = e.what();
        return fail(m.find("alloc") != std::string::npos ? ZT_OUT_OF_MEMORY : ZT_FAILED, m);
    }
}
