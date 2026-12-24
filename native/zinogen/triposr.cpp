// Image -> 3D: a ggml port of TripoSR (MIT, Stability AI and Tripo AI,
// https://github.com/VAST-AI-Research/TripoSR) that reads the published TripoSR GGUF files.
//
// picture -> DINO ViT-B/16 -> 16-block transformer over triplane tokens -> 3 feature planes
//         -> small MLP sampled on a grid -> marching cubes -> vertex colours -> GLB
#include "common.h"
#include "mc_tables.h"

#include "ggml-alloc.h"
#include "ggml-backend.h"
#include "ggml-cpu.h"
#include "ggml.h"
#include "gguf.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <functional>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {

constexpr int kImage = 512, kPatch = 16, kGrid = kImage / kPatch;  // 32 x 32 patches
constexpr int kVit = 768, kVitHeads = 12, kVitLayers = 12, kVitFf = 3072, kPosSide = 14;
constexpr int kDim = 1024, kHeads = 16, kBlocks = 16;
constexpr int kPlane = 32, kPlaneUp = 64, kPlaneCh = 40, kTokens = 3 * kPlane * kPlane;
constexpr int kMlp = 64, kMlpHidden = 8;  // hidden 64x64 layers after the first one
constexpr float kDensityBias = -1.0f, kThreshold = 25.0f, kRadius = 0.87f;

struct Error : std::runtime_error {
    zg_status status;
    Error(zg_status s, const std::string& m) : std::runtime_error(m), status(s) {}
};

using Floats = std::vector<float>;

void parallel(int n, int threads, const std::function<void(int, int)>& body) {
    threads = std::max(1, std::min(threads, n));
    std::vector<std::thread> pool;
    for (int t = 1; t < threads; ++t) pool.emplace_back(body, (int)((int64_t)n * t / threads), (int)((int64_t)n * (t + 1) / threads));
    body(0, n / threads);
    for (auto& t : pool) t.join();
}

// ---------- model file ----------

class Model {
public:
    Model(const char* path, bool gpu, int threads) {
        if (ggml_tensor_overhead() != 32 + sizeof(ggml_tensor)) throw Error(ZG_FAILED, "ZinoGen was built with mismatched ggml settings.");
        file_.reset(std::fopen(path, "rb"));
        if (!file_) throw Error(ZG_LOAD_FAILED, "The model file could not be opened.");
        ggml_context* meta = nullptr;
        gguf_.reset(gguf_init_from_file(path, {/*no_alloc=*/true, &meta}));
        meta_.reset(meta);
        if (!gguf_ || !meta_) throw Error(ZG_LOAD_FAILED, "This is not a readable GGUF file.");
        const int64_t k = gguf_find_key(gguf_.get(), "general.architecture");
        const std::string arch = k >= 0 && gguf_get_kv_type(gguf_.get(), k) == GGUF_TYPE_STRING ? gguf_get_val_str(gguf_.get(), k) : "";
        if (arch != "triposr") throw Error(ZG_LOAD_FAILED, "Expected a TripoSR model, but this file says “" + (arch.empty() ? "unknown" : arch) + "”.");

        if (gpu) {
            ggml_backend_t g = ggml_backend_init_by_type(GGML_BACKEND_DEVICE_TYPE_GPU, nullptr);
            if (!g) g = ggml_backend_init_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU, nullptr);
            if (!g) throw Error(ZG_INVALID, "No GPU is available. Turn the GPU option off to run on the CPU.");
            backends_.push_back(g);
        }
        ggml_backend_t cpu = ggml_backend_init_by_type(GGML_BACKEND_DEVICE_TYPE_CPU, nullptr);
        if (!cpu) throw Error(ZG_FAILED, "The CPU backend is missing.");
        ggml_backend_cpu_set_n_threads(cpu, threads);
        backends_.push_back(cpu);
        sched_ = ggml_backend_sched_new(backends_.data(), nullptr, (int)backends_.size(), 4096, false, true);
        weights_ctx_.reset(ggml_init({ggml_tensor_overhead() * 1024, nullptr, true}));
        if (!sched_ || !weights_ctx_) throw Error(ZG_OUT_OF_MEMORY, "Not enough memory to start.");
    }

    ~Model() {
        if (sched_) ggml_backend_sched_free(sched_);
        if (buffer_) ggml_backend_buffer_free(buffer_);
        for (auto* b : backends_) ggml_backend_free(b);
    }
    Model(const Model&) = delete;
    Model& operator=(const Model&) = delete;

    // Reads a tensor as 32-bit floats. The shape is checked because model files are untrusted.
    Floats floats(const std::string& name, std::initializer_list<int64_t> shape) {
        const ggml_tensor* t = find(name, shape);
        std::vector<uint8_t> raw = read(name, t);
        Floats out(ggml_nelements(t));
        if (t->type == GGML_TYPE_F32) {
            std::memcpy(out.data(), raw.data(), raw.size());
        } else {
            const auto* tr = ggml_get_type_traits(t->type);
            if (!tr->to_float) throw Error(ZG_LOAD_FAILED, "Unsupported number format in " + name);
            tr->to_float(raw.data(), out.data(), (int64_t)out.size());
        }
        return out;
    }

    // Declares a weight that lives on the compute device. Matrices keep their quantisation.
    ggml_tensor* weight(const std::string& name, std::initializer_list<int64_t> shape) {
        const ggml_tensor* src = find(name, shape);
        const bool matrix = shape.size() == 2 && (ggml_is_quantized(src->type) || src->type == GGML_TYPE_F16);
        std::vector<int64_t> ne(shape);
        ggml_tensor* t = ggml_new_tensor(weights_ctx_.get(), matrix ? src->type : GGML_TYPE_F32, (int)ne.size(), ne.data());
        ggml_set_name(t, name.c_str());
        pending_.push_back({t, matrix ? Floats{} : floats(name, shape), name});
        return t;
    }
    ggml_tensor* constant(Floats data, std::initializer_list<int64_t> shape) {
        std::vector<int64_t> ne(shape);
        ggml_tensor* t = ggml_new_tensor(weights_ctx_.get(), GGML_TYPE_F32, (int)ne.size(), ne.data());
        pending_.push_back({t, std::move(data), ""});
        return t;
    }
    // Space that is filled later with set().
    ggml_tensor* reserve(std::initializer_list<int64_t> shape) {
        std::vector<int64_t> ne(shape);
        return ggml_new_tensor(weights_ctx_.get(), GGML_TYPE_F32, (int)ne.size(), ne.data());
    }

    void upload(const std::function<void(int64_t, int64_t)>& tick) {
        buffer_ = ggml_backend_alloc_ctx_tensors(weights_ctx_.get(), backends_.front());
        if (!buffer_) throw Error(ZG_OUT_OF_MEMORY, "Not enough memory for the 3D model.");
        ggml_backend_buffer_set_usage(buffer_, GGML_BACKEND_BUFFER_USAGE_WEIGHTS);
        int64_t i = 0;
        for (auto& p : pending_) {
            if (p.data.empty()) {
                const std::vector<uint8_t> raw = read(p.source, ggml_get_tensor(meta_.get(), p.source.c_str()));
                ggml_backend_tensor_set(p.tensor, raw.data(), 0, raw.size());
            } else {
                ggml_backend_tensor_set(p.tensor, p.data.data(), 0, p.data.size() * sizeof(float));
            }
            Floats().swap(p.data);
            if (++i % 32 == 0) tick(i, (int64_t)pending_.size());
        }
        pending_.clear();
    }

    ggml_backend_sched_t sched() { return sched_; }

private:
    struct Pending {
        ggml_tensor* tensor;
        Floats data;
        std::string source;
    };
    struct FileClose { void operator()(FILE* f) const { std::fclose(f); } };
    struct GgufFree { void operator()(gguf_context* g) const { gguf_free(g); } };
    struct CtxFree { void operator()(ggml_context* c) const { ggml_free(c); } };

    const ggml_tensor* find(const std::string& name, std::initializer_list<int64_t> shape) {
        const ggml_tensor* t = ggml_get_tensor(meta_.get(), name.c_str());
        if (!t) throw Error(ZG_LOAD_FAILED, "The model file is missing “" + name + "”.");
        int d = 0;
        for (int64_t n : shape)
            if (t->ne[d++] != n) throw Error(ZG_LOAD_FAILED, "“" + name + "” has an unexpected size.");
        for (; d < GGML_MAX_DIMS; ++d)
            if (t->ne[d] != 1) throw Error(ZG_LOAD_FAILED, "“" + name + "” has an unexpected size.");
        return t;
    }
    std::vector<uint8_t> read(const std::string& name, const ggml_tensor* t) {
        std::vector<uint8_t> raw(ggml_nbytes(t));
        const int64_t id = gguf_find_tensor(gguf_.get(), name.c_str());
        const size_t at = gguf_get_data_offset(gguf_.get()) + gguf_get_tensor_offset(gguf_.get(), id);
        if (fseeko(file_.get(), (off_t)at, SEEK_SET) != 0 || std::fread(raw.data(), 1, raw.size(), file_.get()) != raw.size())
            throw Error(ZG_LOAD_FAILED, "The model file is incomplete. Download it again.");
        return raw;
    }

    std::unique_ptr<FILE, FileClose> file_;
    std::unique_ptr<gguf_context, GgufFree> gguf_;
    std::unique_ptr<ggml_context, CtxFree> meta_, weights_ctx_;
    std::vector<ggml_backend_t> backends_;
    ggml_backend_sched_t sched_ = nullptr;
    ggml_backend_buffer_t buffer_ = nullptr;
    std::vector<Pending> pending_;
};

// One compute graph. Inputs must be set before every run(): their memory is reused.
class Graph {
public:
    explicit Graph(Model& m) : sched_(m.sched()) {
        ctx = ggml_init({ggml_tensor_overhead() * 4096 + ggml_graph_overhead_custom(4096, false), nullptr, true});
        if (!ctx) throw Error(ZG_OUT_OF_MEMORY, "Not enough memory.");
    }
    ~Graph() {
        ggml_backend_sched_reset(sched_);
        ggml_free(ctx);
    }
    Graph(const Graph&) = delete;
    Graph& operator=(const Graph&) = delete;

    ggml_tensor* input(int64_t a, int64_t b, int64_t c = 1) {
        ggml_tensor* t = ggml_new_tensor_3d(ctx, GGML_TYPE_F32, a, b, c);
        ggml_set_input(t);
        return t;
    }
    void finish(ggml_tensor* out) {
        out_ = out;
        ggml_set_output(out);
        graph_ = ggml_new_graph_custom(ctx, 4096, false);
        ggml_build_forward_expand(graph_, out);
        ggml_backend_sched_reset(sched_);
        if (!ggml_backend_sched_alloc_graph(sched_, graph_)) throw Error(ZG_OUT_OF_MEMORY, "Not enough memory for this step.");
    }
    static void set(ggml_tensor* t, const float* data) { ggml_backend_tensor_set(t, data, 0, ggml_nbytes(t)); }
    void run(float* out) {
        if (ggml_backend_sched_graph_compute(sched_, graph_) != GGML_STATUS_SUCCESS)
            throw Error(ZG_FAILED, "The device stopped the calculation. Try again, or turn the GPU option off.");
        ggml_backend_tensor_get(out_, out, 0, ggml_nbytes(out_));
    }

    ggml_context* ctx = nullptr;

private:
    ggml_backend_sched_t sched_;
    ggml_cgraph* graph_ = nullptr;
    ggml_tensor* out_ = nullptr;
};

// ---------- layers ----------

struct Linear {
    ggml_tensor *w = nullptr, *b = nullptr;
    ggml_tensor* operator()(ggml_context* c, ggml_tensor* x) const {
        x = ggml_mul_mat(c, w, x);
        return b ? ggml_add(c, x, b) : x;
    }
};
struct Norm {
    ggml_tensor *w = nullptr, *b = nullptr;
    float eps = 1e-5f;
    ggml_tensor* operator()(ggml_context* c, ggml_tensor* x) const { return ggml_add(c, ggml_mul(c, ggml_norm(c, x, eps), w), b); }
};
struct Attention {
    Linear q, k, v, out;
    int heads = 1;
    ggml_tensor* operator()(ggml_context* c, ggml_tensor* x, ggml_tensor* cond) const {
        auto split = [&](ggml_tensor* t) {
            return ggml_permute(c, ggml_reshape_3d(c, t, t->ne[0] / heads, heads, t->ne[1]), 0, 2, 1, 3);
        };
        ggml_tensor* Q = split(q(c, x));
        ggml_tensor* K = split(k(c, cond));
        ggml_tensor* V = split(v(c, cond));
        ggml_tensor* y = ggml_flash_attn_ext(c, Q, K, V, nullptr, 1.0f / std::sqrt((float)Q->ne[0]), 0.0f, 0.0f);
        ggml_prec_set_acc(y, GGML_PREC_F32);
        return out(c, ggml_reshape_2d(c, y, y->ne[0] * y->ne[1], y->ne[2]));
    }
};

Linear linear(Model& m, const std::string& n, int in, int out, bool bias = true) {
    return {m.weight(n + ".weight", {in, out}), bias ? m.weight(n + ".bias", {out}) : nullptr};
}
Norm norm(Model& m, const std::string& n, int dim, float eps) { return {m.weight(n + ".weight", {dim}), m.weight(n + ".bias", {dim}), eps}; }

struct VitLayer {
    Norm before, after;
    Attention attn;
    Linear up, down;
};
struct Block {
    Norm n1, n2, n3;
    Attention self, cross;
    Linear up, down;
};

struct Net {
    Linear patch;
    ggml_tensor *cls = nullptr, *pos = nullptr;
    std::vector<VitLayer> vit;
    Norm vit_norm;
    Linear proj_in, proj_out;
    std::vector<Block> blocks;
    ggml_tensor *residual = nullptr, *upsample = nullptr;
    std::vector<Linear> mlp;       // the 64 -> 64 layers and the final 64 -> 4 one
    ggml_tensor* plane_yz = nullptr;
    Floats start;                  // normalised learned tokens [1024, 3072]
    Floats up_bias;                // [40]
    Floats first_w, first_b;       // first MLP layer, applied on the CPU: [120, 64] and [64]
};

// Position embeddings resized 14x14 -> 32x32 the way the original did it: bicubic (a = -0.75)
// with the "+0.1" scale used by the transformers release TripoSR was trained with.
Floats resize_positions(const Floats& pos) {
    Floats out((size_t)kVit * (kGrid * kGrid + 1));
    std::copy(pos.begin(), pos.begin() + kVit, out.begin());
    const float step = (float)kPosSide / (kGrid + 0.1f), a = -0.75f;
    int at[kGrid][4];
    float w[kGrid][4];
    for (int i = 0; i < kGrid; ++i) {
        const float x = (i + 0.5f) * step - 0.5f;
        const int f = (int)std::floor(x);
        const float t = x - f;
        auto near = [&](float d) { return ((a + 2) * d - (a + 3)) * d * d + 1; };
        auto far = [&](float d) { return ((a * d - 5 * a) * d + 8 * a) * d - 4 * a; };
        const float ws[4] = {far(t + 1), near(t), near(1 - t), far(2 - t)};
        for (int k = 0; k < 4; ++k) {
            at[i][k] = std::min(kPosSide - 1, std::max(0, f - 1 + k));
            w[i][k] = ws[k];
        }
    }
    for (int y = 0; y < kGrid; ++y)
        for (int x = 0; x < kGrid; ++x) {
            float* d = &out[(size_t)(1 + y * kGrid + x) * kVit];
            for (int j = 0; j < 4; ++j)
                for (int i = 0; i < 4; ++i) {
                    const float k = w[y][j] * w[x][i];
                    const float* s = &pos[(size_t)(1 + at[y][j] * kPosSide + at[x][i]) * kVit];
                    for (int c = 0; c < kVit; ++c) d[c] += k * s[c];
                }
        }
    return out;
}

Net load(Model& m, int resolution) {
    Net n;
    const std::string v = "image_tokenizer.model.", b = "backbone.";
    n.patch.w = m.constant(m.floats(v + "embeddings.patch_embeddings.projection.weight", {kPatch, kPatch, 3, kVit}), {kPatch * kPatch * 3, kVit});
    n.patch.b = m.weight(v + "embeddings.patch_embeddings.projection.bias", {kVit});
    n.cls = m.constant(m.floats(v + "embeddings.cls_token", {kVit}), {kVit, 1});
    n.pos = m.constant(resize_positions(m.floats(v + "embeddings.position_embeddings", {kVit, kPosSide * kPosSide + 1})), {kVit, kGrid * kGrid + 1});
    for (int i = 0; i < kVitLayers; ++i) {
        const std::string l = v + "encoder.layer." + std::to_string(i) + ".";
        VitLayer x;
        x.before = norm(m, l + "layernorm_before", kVit, 1e-12f);
        x.after = norm(m, l + "layernorm_after", kVit, 1e-12f);
        x.attn = {linear(m, l + "attention.attention.query", kVit, kVit), linear(m, l + "attention.attention.key", kVit, kVit),
                  linear(m, l + "attention.attention.value", kVit, kVit), linear(m, l + "attention.output.dense", kVit, kVit), kVitHeads};
        x.up = linear(m, l + "intermediate.dense", kVit, kVitFf);
        x.down = linear(m, l + "output.dense", kVitFf, kVit);
        n.vit.push_back(x);
    }
    n.vit_norm = norm(m, v + "layernorm", kVit, 1e-12f);

    n.proj_in = linear(m, b + "proj_in", kDim, kDim);
    n.proj_out = linear(m, b + "proj_out", kDim, kDim);
    for (int i = 0; i < kBlocks; ++i) {
        const std::string l = b + "transformer_blocks." + std::to_string(i) + ".";
        auto attn = [&](const std::string& a, int cond) {
            return Attention{linear(m, l + a + ".to_q", kDim, kDim, false), linear(m, l + a + ".to_k", cond, kDim, false),
                             linear(m, l + a + ".to_v", cond, kDim, false), linear(m, l + a + ".to_out.0", kDim, kDim), kHeads};
        };
        Block x;
        x.n1 = norm(m, l + "norm1", kDim, 1e-5f);
        x.n2 = norm(m, l + "norm2", kDim, 1e-5f);
        x.n3 = norm(m, l + "norm3", kDim, 1e-5f);
        x.self = attn("attn1", kDim);
        x.cross = attn("attn2", kVit);
        x.up = linear(m, l + "ff.net.0.proj", kDim, kDim * 8);
        x.down = linear(m, l + "ff.net.2", kDim * 4, kDim);
        n.blocks.push_back(x);
    }

    // The transformer starts from learned tokens, so their group norm (32 groups) is a constant.
    const Floats emb = m.floats("tokenizer.embeddings", {kPlane, kPlane, kDim, 3});
    const Floats gw = m.floats(b + "norm.weight", {kDim}), gb = m.floats(b + "norm.bias", {kDim});
    Floats raw((size_t)kDim * kTokens);
    const int per_plane = kPlane * kPlane;
    for (int p = 0; p < 3; ++p)
        for (int c = 0; c < kDim; ++c)
            for (int i = 0; i < per_plane; ++i) raw[(size_t)(p * per_plane + i) * kDim + c] = emb[((size_t)p * kDim + c) * per_plane + i];
    n.start.resize(raw.size());
    const int group = kDim / 32;
    for (int g = 0; g < 32; ++g) {
        double sum = 0, sq = 0;
        for (int t = 0; t < kTokens; ++t)
            for (int c = g * group; c < (g + 1) * group; ++c) sum += raw[(size_t)t * kDim + c];
        const double mean = sum / ((double)group * kTokens);
        for (int t = 0; t < kTokens; ++t)
            for (int c = g * group; c < (g + 1) * group; ++c) sq += std::pow(raw[(size_t)t * kDim + c] - mean, 2);
        const double inv = 1.0 / std::sqrt(sq / ((double)group * kTokens) + 1e-6);
        for (int t = 0; t < kTokens; ++t)
            for (int c = g * group; c < (g + 1) * group; ++c)
                n.start[(size_t)t * kDim + c] = (float)((raw[(size_t)t * kDim + c] - mean) * inv) * gw[c] + gb[c];
    }
    n.residual = m.constant(std::move(raw), {kDim, kTokens});

    // Transposed convolution with kernel = stride = 2: each token becomes 2 x 2 texels linearly.
    const Floats up = m.floats("post_processor.upsample.weight", {2, 2, kPlaneCh, kDim});
    Floats upt(up.size());
    const int texels = 4 * kPlaneCh;
    for (int c = 0; c < kDim; ++c)
        for (int o = 0; o < texels; ++o) upt[(size_t)o * kDim + c] = up[(size_t)c * texels + o];
    n.upsample = m.constant(std::move(upt), {kDim, texels});
    n.up_bias = m.floats("post_processor.upsample.bias", {kPlaneCh});

    n.first_w = m.floats("decoder.layers.0.weight", {3 * kPlaneCh, kMlp});
    n.first_b = m.floats("decoder.layers.0.bias", {kMlp});
    for (int i = 1; i <= kMlpHidden + 1; ++i) {
        const std::string l = "decoder.layers." + std::to_string(i * 2);
        const int out = i > kMlpHidden ? 4 : kMlp;
        n.mlp.push_back({m.constant(m.floats(l + ".weight", {kMlp, out}), {kMlp, out}), m.weight(l + ".bias", {out})});
    }
    n.plane_yz = m.reserve({kMlp, resolution, resolution});
    return n;
}

// ---------- picture ----------

// Centres the cut-out subject on grey and resizes to 512 x 512, like the original run.py.
Floats prepare(const zg_mesh_request& r) {
    const int W = r.width, H = r.height;
    const uint8_t* px = r.rgba;
    int x1 = W, y1 = H, x2 = -1, y2 = -1;
    bool transparent = false;
    for (int y = 0; y < H; ++y)
        for (int x = 0; x < W; ++x) {
            const int a = px[((size_t)y * W + x) * 4 + 3];
            if (a < 255) transparent = true;
            if (a > 0) {
                x1 = std::min(x1, x); x2 = std::max(x2, x);
                y1 = std::min(y1, y); y2 = std::max(y2, y);
            }
        }
    if (x2 < 0) throw Error(ZG_INVALID, "The picture is empty: no subject was found.");
    int cw = W, ch = H;
    float ratio = 1.0f;
    if (transparent) {
        cw = std::max(1, x2 - x1);
        ch = std::max(1, y2 - y1);
        ratio = r.foreground_ratio > 0 ? std::min(1.0f, std::max(0.3f, r.foreground_ratio)) : 0.85f;
    } else {
        x1 = y1 = 0;
    }
    const int inner = std::max(cw, ch), side = (int)(inner / ratio), pad = (side - inner) / 2;
    const int ox = pad + (inner - cw) / 2, oy = pad + (inner - ch) / 2;
    Floats sq((size_t)side * side * 3, 0.5f);
    for (int y = 0; y < ch; ++y)
        for (int x = 0; x < cw; ++x) {
            const uint8_t* s = &px[((size_t)(y1 + y) * W + x1 + x) * 4];
            const float a = s[3] / 255.0f;
            float* d = &sq[((size_t)(oy + y) * side + ox + x) * 3];
            for (int c = 0; c < 3; ++c) d[c] = s[c] / 255.0f * a + 0.5f * (1 - a);
        }

    // Antialiased bilinear resize (triangle filter), one axis at a time.
    const float scale = (float)side / kImage, support = std::max(1.0f, scale);
    std::vector<int> from(kImage);
    std::vector<Floats> ws(kImage);
    for (int i = 0; i < kImage; ++i) {
        const float center = (i + 0.5f) * scale;
        const int lo = std::max(0, (int)(center - support + 0.5f)), hi = std::min(side, (int)(center + support + 0.5f));
        from[i] = lo;
        float sum = 0;
        for (int k = lo; k < hi; ++k) {
            ws[i].push_back(std::max(0.0f, 1 - std::fabs((k + 0.5f - center) / support)));
            sum += ws[i].back();
        }
        for (float& w : ws[i]) w /= sum;
    }
    Floats mid((size_t)side * kImage * 3), out((size_t)kImage * kImage * 3);
    for (int y = 0; y < side; ++y)
        for (int x = 0; x < kImage; ++x)
            for (size_t k = 0; k < ws[x].size(); ++k)
                for (int c = 0; c < 3; ++c) mid[((size_t)y * kImage + x) * 3 + c] += ws[x][k] * sq[((size_t)y * side + from[x] + k) * 3 + c];
    for (int y = 0; y < kImage; ++y)
        for (size_t k = 0; k < ws[y].size(); ++k)
            for (int x = 0; x < kImage * 3; ++x) out[(size_t)y * kImage * 3 + x] += ws[y][k] * mid[(size_t)(from[y] + k) * kImage * 3 + x];
    return out;
}

// ---------- network ----------

Floats encode_image(Model& m, const Net& n, const Floats& rgb) {
    static const float mean[3] = {0.485f, 0.456f, 0.406f}, dev[3] = {0.229f, 0.224f, 0.225f};
    const int len = kPatch * kPatch * 3;
    Floats patches((size_t)len * kGrid * kGrid);
    for (int y = 0; y < kImage; ++y)
        for (int x = 0; x < kImage; ++x)
            for (int c = 0; c < 3; ++c) {
                const size_t p = (size_t)(y / kPatch) * kGrid + x / kPatch;
                patches[p * len + ((size_t)c * kPatch + y % kPatch) * kPatch + x % kPatch] = (rgb[((size_t)y * kImage + x) * 3 + c] - mean[c]) / dev[c];
            }
    Graph g(m);
    ggml_context* c = g.ctx;
    ggml_tensor* in = g.input(len, kGrid * kGrid);
    ggml_tensor* x = ggml_add(c, ggml_concat(c, n.cls, n.patch(c, in), 1), n.pos);
    for (const VitLayer& l : n.vit) {
        ggml_tensor* h = l.before(c, x);
        x = ggml_add(c, x, l.attn(c, h, h));
        x = ggml_add(c, x, l.down(c, ggml_gelu_erf(c, l.up(c, l.after(c, x)))));
    }
    g.finish(n.vit_norm(c, x));
    Graph::set(in, patches.data());
    Floats out((size_t)kVit * (kGrid * kGrid + 1));
    g.run(out.data());
    return out;
}

// Runs blocks [from, to). Short groups keep each GPU submission small and let the user cancel.
void run_blocks(Model& m, const Net& n, const Floats& cond, Floats& x, int from, int to) {
    Graph g(m);
    ggml_context* c = g.ctx;
    ggml_tensor* in = g.input(kDim, kTokens);
    ggml_tensor* e = g.input(kVit, kGrid * kGrid + 1);
    ggml_tensor* h = from == 0 ? n.proj_in(c, in) : in;
    for (int i = from; i < to; ++i) {
        const Block& b = n.blocks[i];
        ggml_tensor* s = b.n1(c, h);
        h = ggml_add(c, h, b.self(c, s, s));
        h = ggml_add(c, h, b.cross(c, b.n2(c, h), e));
        ggml_tensor* u = b.up(c, b.n3(c, h));
        const int64_t half = u->ne[0] / 2;
        ggml_tensor* value = ggml_cont(c, ggml_view_2d(c, u, half, u->ne[1], u->nb[1], 0));
        ggml_tensor* gate = ggml_cont(c, ggml_view_2d(c, u, half, u->ne[1], u->nb[1], half * ggml_element_size(u)));
        h = ggml_add(c, h, b.down(c, ggml_mul(c, value, ggml_gelu_erf(c, gate))));
    }
    if (to == kBlocks) h = ggml_mul_mat(c, n.upsample, ggml_add(c, n.proj_out(c, h), n.residual));
    g.finish(h);
    Graph::set(in, x.data());
    Graph::set(e, cond.data());
    x.resize(ggml_nelements(h));
    g.run(x.data());
}

// The three planes after the first MLP layer. That layer is linear, so applying it to texels
// before interpolation gives the same numbers as applying it to every sampled point.
struct Planes {
    Floats texel[3];  // [64 channels, 64, 64]

    Planes(const Net& n, const Floats& up, int threads) {
        for (int p = 0; p < 3; ++p) {
            texel[p].assign((size_t)kPlaneUp * kPlaneUp * kMlp, 0.0f);
            parallel(kPlaneUp, threads, [&, p](int a, int b) {
                for (int y = a; y < b; ++y)
                    for (int x = 0; x < kPlaneUp; ++x) {
                        const float* t = &up[((size_t)(p * kPlane + y / 2) * kPlane + x / 2) * 4 * kPlaneCh];
                        float* d = &texel[p][((size_t)y * kPlaneUp + x) * kMlp];
                        for (int o = 0; o < kPlaneCh; ++o) {
                            const float f = t[o * 4 + (y % 2) * 2 + x % 2] + n.up_bias[o];
                            for (int k = 0; k < kMlp; ++k) d[k] += f * n.first_w[(size_t)k * 3 * kPlaneCh + p * kPlaneCh + o];
                        }
                    }
            });
        }
    }

    // Adds the bilinear sample at (u, v) in [-1, 1]; outside the plane counts as zero.
    void add(int p, float u, float v, float* out) const {
        const float x = ((u + 1) * kPlaneUp - 1) / 2, y = ((v + 1) * kPlaneUp - 1) / 2;
        const int x0 = (int)std::floor(x), y0 = (int)std::floor(y);
        for (int j = 0; j < 2; ++j)
            for (int i = 0; i < 2; ++i) {
                const int xi = x0 + i, yj = y0 + j;
                if (xi < 0 || yj < 0 || xi >= kPlaneUp || yj >= kPlaneUp) continue;
                const float w = (i ? x - x0 : 1 - (x - x0)) * (j ? y - y0 : 1 - (y - y0));
                const float* s = &texel[p][((size_t)yj * kPlaneUp + xi) * kMlp];
                for (int k = 0; k < kMlp; ++k) out[k] += w * s[k];
            }
    }
};

ggml_tensor* mlp(ggml_context* c, const Net& n, ggml_tensor* x) {
    x = ggml_silu(c, x);
    for (size_t i = 0; i < n.mlp.size(); ++i) {
        x = n.mlp[i](c, x);
        if (i + 1 < n.mlp.size()) x = ggml_silu(c, x);
    }
    return x;
}

using Tick = std::function<void(const char*, int64_t, int64_t)>;

// density(x, y, z) - threshold on an R^3 grid, x slowest.
Floats density_grid(Model& m, const Net& n, const Planes& planes, int R, int threads, const Tick& tick) {
    auto coord = [R](int i) { return 2.0f * i / (R - 1) - 1.0f; };
    const size_t slab = (size_t)R * R * kMlp;
    Floats xy(slab), xz(slab), yz(slab);
    parallel(R, threads, [&](int a, int b) {
        for (int i = a; i < b; ++i)
            for (int j = 0; j < R; ++j) {
                const size_t at = ((size_t)i * R + j) * kMlp;
                planes.add(0, coord(i), coord(j), &xy[at]);
                planes.add(1, coord(i), coord(j), &xz[at]);
                planes.add(2, coord(i), coord(j), &yz[at]);
                for (int k = 0; k < kMlp; ++k) yz[at + k] += n.first_b[k];
            }
    });
    Graph::set(n.plane_yz, yz.data());

    Graph g(m);
    ggml_context* c = g.ctx;
    ggml_tensor* a = g.input(kMlp, 1, R);  // xy, varies with y
    ggml_tensor* b = g.input(kMlp, R);     // xz, varies with z
    ggml_tensor* x = ggml_add(c, ggml_add(c, n.plane_yz, a), b);
    ggml_tensor* out = mlp(c, n, ggml_reshape_2d(c, x, kMlp, (int64_t)R * R));
    g.finish(out);

    Floats grid((size_t)R * R * R), res((size_t)R * R * 4);
    for (int i = 0; i < R; ++i) {
        Graph::set(a, &xy[(size_t)i * R * kMlp]);
        Graph::set(b, &xz[(size_t)i * R * kMlp]);
        g.run(res.data());
        float* d = &grid[(size_t)i * R * R];
        for (int k = 0; k < R * R; ++k) d[k] = std::exp(res[(size_t)k * 4] + kDensityBias) - kThreshold;
        if (i % 4 == 3) tick("surface", i + 1, R);
    }
    return grid;
}

// ---------- mesh ----------

struct Mesh {
    Floats pos;  // grid units while building, then metres
    Floats normal, colour;
    std::vector<uint32_t> index;
};

// Marching cubes with shared vertices; inside is > 0 and faces point outwards.
Mesh surface(const Floats& f, int R) {
    static const int corner[8][3] = {{0, 0, 0}, {1, 0, 0}, {1, 1, 0}, {0, 1, 0}, {0, 0, 1}, {1, 0, 1}, {1, 1, 1}, {0, 1, 1}};
    static const int edge[12][2] = {{0, 1}, {1, 2}, {3, 2}, {0, 3}, {4, 5}, {5, 6}, {7, 6}, {4, 7}, {0, 4}, {1, 5}, {2, 6}, {3, 7}};
    Mesh m;
    auto at = [&](int x, int y, int z) { return f[((size_t)x * R + y) * R + z]; };
    // Vertex ids of the edges that start in the current and the next x layer.
    std::vector<int64_t> ids[2];
    ids[0].assign((size_t)R * R * 3, -1);
    ids[1] = ids[0];
    for (int x = 0; x + 1 < R; ++x) {
        for (int y = 0; y + 1 < R; ++y)
            for (int z = 0; z + 1 < R; ++z) {
                float v[8];
                int code = 0;
                for (int k = 0; k < 8; ++k) {
                    v[k] = at(x + corner[k][0], y + corner[k][1], z + corner[k][2]);
                    if (v[k] < 0) code |= 1 << k;
                }
                if (code == 0 || code == 255) continue;
                const signed char* tri = kTriTable[code];
                for (int t = 0; tri[t] >= 0; t += 3) {
                    uint32_t id[3];
                    for (int k = 0; k < 3; ++k) {
                        const int *a = corner[edge[(int)tri[t + k]][0]], *b = corner[edge[(int)tri[t + k]][1]];
                        const int axis = a[0] != b[0] ? 0 : a[1] != b[1] ? 1 : 2;
                        int64_t& slot = ids[a[0]][((size_t)(y + a[1]) * R + z + a[2]) * 3 + axis];
                        if (slot < 0) {
                            slot = (int64_t)m.pos.size() / 3;
                            const float va = v[edge[(int)tri[t + k]][0]], vb = v[edge[(int)tri[t + k]][1]];
                            float p[3] = {(float)(x + a[0]), (float)(y + a[1]), (float)(z + a[2])};
                            p[axis] += va / (va - vb);
                            m.pos.insert(m.pos.end(), p, p + 3);
                        }
                        id[k] = (uint32_t)slot;
                    }
                    m.index.insert(m.index.end(), {id[0], id[1], id[2]});
                }
            }
        std::swap(ids[0], ids[1]);
        std::fill(ids[1].begin(), ids[1].end(), -1);
    }
    return m;
}

void colour(Model& m, const Net& n, const Planes& planes, Mesh& mesh, int R, int threads, const Tick& tick) {
    const int total = (int)(mesh.pos.size() / 3), batch = 32768;
    mesh.colour.resize(mesh.pos.size());
    Graph g(m);
    ggml_tensor* in = g.input(kMlp, batch);
    g.finish(mlp(g.ctx, n, in));
    Floats x((size_t)kMlp * batch), out((size_t)4 * batch);
    for (int at = 0; at < total; at += batch) {
        const int count = std::min(batch, total - at);
        parallel(count, threads, [&](int a, int b) {
            for (int i = a; i < b; ++i) {
                float* d = &x[(size_t)i * kMlp];
                std::copy(n.first_b.begin(), n.first_b.end(), d);
                float q[3];
                for (int k = 0; k < 3; ++k) q[k] = 2 * mesh.pos[(size_t)(at + i) * 3 + k] / (R - 1) - 1;
                planes.add(0, q[0], q[1], d);
                planes.add(1, q[0], q[2], d);
                planes.add(2, q[1], q[2], d);
            }
        });
        Graph::set(in, x.data());
        g.run(out.data());
        for (int i = 0; i < count; ++i)
            for (int k = 0; k < 3; ++k) mesh.colour[(size_t)(at + i) * 3 + k] = 1 / (1 + std::exp(-out[(size_t)i * 4 + 1 + k]));
        tick("colour", at + count, total);
    }
}

// Scales to model units and turns TripoSR's z-up, front = +x into glTF's y-up, front = +z.
void orient(Mesh& m, int R) {
    const size_t n = m.pos.size() / 3;
    for (size_t i = 0; i < n; ++i) {
        float* p = &m.pos[i * 3];
        const float x = p[0], y = p[1], z = p[2];
        auto s = [R](float v) { return (2 * v / (R - 1) - 1) * kRadius; };
        p[0] = s(y); p[1] = s(z); p[2] = s(x);
    }
    m.normal.assign(m.pos.size(), 0.0f);
    for (size_t t = 0; t < m.index.size(); t += 3) {
        const float *a = &m.pos[m.index[t] * 3], *b = &m.pos[m.index[t + 1] * 3], *c = &m.pos[m.index[t + 2] * 3];
        const float u[3] = {b[0] - a[0], b[1] - a[1], b[2] - a[2]}, v[3] = {c[0] - a[0], c[1] - a[1], c[2] - a[2]};
        const float nn[3] = {u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
        for (int k = 0; k < 3; ++k)
            for (int d = 0; d < 3; ++d) m.normal[m.index[t + k] * 3 + d] += nn[d];
    }
    for (size_t i = 0; i < n; ++i) {
        float* q = &m.normal[i * 3];
        const float len = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]);
        if (len > 1e-20f) for (int d = 0; d < 3; ++d) q[d] /= len;
        else q[1] = 1;
    }
}

void write_glb(const Mesh& m, const char* path) {
    const uint32_t nv = (uint32_t)(m.pos.size() / 3), ni = (uint32_t)m.index.size();
    std::vector<uint16_t> col((size_t)nv * 4, 65535);
    for (size_t i = 0; i < nv; ++i)
        for (int k = 0; k < 3; ++k) {
            // glTF vertex colours are linear; the network predicts sRGB.
            const float s = m.colour[i * 3 + k];
            const float l = s <= 0.04045f ? s / 12.92f : std::pow((s + 0.055f) / 1.055f, 2.4f);
            col[i * 4 + k] = (uint16_t)std::lround(std::min(1.0f, std::max(0.0f, l)) * 65535);
        }
    float lo[3] = {1e9f, 1e9f, 1e9f}, hi[3] = {-1e9f, -1e9f, -1e9f};
    for (size_t i = 0; i < m.pos.size(); ++i) {
        lo[i % 3] = std::min(lo[i % 3], m.pos[i]);
        hi[i % 3] = std::max(hi[i % 3], m.pos[i]);
    }
    const uint32_t bp = nv * 12, bn = nv * 12, bc = nv * 8, bi = ni * 4, bin = bp + bn + bc + bi;
    char json[2048];
    std::snprintf(json, sizeof json,
        "{\"asset\":{\"version\":\"2.0\",\"generator\":\"ZinoAgent TripoSR\"},\"scene\":0,\"scenes\":[{\"nodes\":[0]}],"
        "\"nodes\":[{\"mesh\":0,\"name\":\"Model\"}],"
        "\"meshes\":[{\"primitives\":[{\"attributes\":{\"POSITION\":0,\"NORMAL\":1,\"COLOR_0\":2},\"indices\":3,\"material\":0}]}],"
        "\"materials\":[{\"name\":\"Surface\",\"doubleSided\":true,\"pbrMetallicRoughness\":{\"metallicFactor\":0,\"roughnessFactor\":0.9}}],"
        "\"buffers\":[{\"byteLength\":%u}],"
        "\"bufferViews\":[{\"buffer\":0,\"byteOffset\":0,\"byteLength\":%u,\"target\":34962},{\"buffer\":0,\"byteOffset\":%u,\"byteLength\":%u,\"target\":34962},"
        "{\"buffer\":0,\"byteOffset\":%u,\"byteLength\":%u,\"target\":34962},{\"buffer\":0,\"byteOffset\":%u,\"byteLength\":%u,\"target\":34963}],"
        "\"accessors\":[{\"bufferView\":0,\"componentType\":5126,\"count\":%u,\"type\":\"VEC3\",\"min\":[%.6f,%.6f,%.6f],\"max\":[%.6f,%.6f,%.6f]},"
        "{\"bufferView\":1,\"componentType\":5126,\"count\":%u,\"type\":\"VEC3\"},"
        "{\"bufferView\":2,\"componentType\":5123,\"normalized\":true,\"count\":%u,\"type\":\"VEC4\"},"
        "{\"bufferView\":3,\"componentType\":5125,\"count\":%u,\"type\":\"SCALAR\"}]}",
        bin, bp, bp, bn, bp + bn, bc, bp + bn + bc, bi, nv, lo[0], lo[1], lo[2], hi[0], hi[1], hi[2], nv, nv, ni);
    std::string j(json);
    while (j.size() % 4) j += ' ';
    const uint32_t head[5] = {0x46546C67, 2, (uint32_t)(28 + j.size() + bin), (uint32_t)j.size(), 0x4E4F534A}, chunk[2] = {bin, 0x004E4942};
    FILE* f = std::fopen(path, "wb");
    if (!f) throw Error(ZG_FAILED, "The 3D file could not be created.");
    bool ok = std::fwrite(head, 1, sizeof head, f) == sizeof head && std::fwrite(j.data(), 1, j.size(), f) == j.size() &&
              std::fwrite(chunk, 1, sizeof chunk, f) == sizeof chunk && std::fwrite(m.pos.data(), 1, bp, f) == bp &&
              std::fwrite(m.normal.data(), 1, bn, f) == bn && std::fwrite(col.data(), 1, bc, f) == bc && std::fwrite(m.index.data(), 1, bi, f) == bi;
    ok = std::fclose(f) == 0 && ok;
    if (!ok) {
        std::remove(path);
        throw Error(ZG_FAILED, "The 3D file could not be written. Is the storage full?");
    }
}

}  // namespace

zg_status zg_make_mesh(const zg_mesh_request* r, zg_progress_cb progress, void* user, zg_mesh_info* info) {
    if (!zg_cpu_ok()) return ZG_INVALID;
    try {
        if (!r || !r->model_path || !r->rgba || !r->output_glb || r->width <= 0 || r->height <= 0) throw Error(ZG_INVALID, "Invalid 3D request.");
        const int R = r->resolution ? r->resolution : 256, threads = zg_threads(r->threads);
        if (R < 64 || R > 320) throw Error(ZG_INVALID, "The 3D detail must be between 64 and 320.");
        const Tick tick = [&](const char* stage, int64_t done, int64_t total) {
            if (progress && !progress(stage, done, total, user)) throw Error(ZG_CANCELLED, "Cancelled");
        };
        tick("loading", 0, 0);
        const Floats picture = prepare(*r);
        Mesh mesh;
        {
            Model model(r->model_path, r->gpu, threads);
            const Net net = load(model, R);
            model.upload([&](int64_t a, int64_t b) { tick("loading", a, b); });
            tick("reading picture", 0, 1);
            const Floats cond = encode_image(model, net, picture);
            Floats x = net.start;
            for (int i = 0; i < kBlocks; i += 4) {
                tick("shape", i, kBlocks);
                run_blocks(model, net, cond, x, i, i + 4);
            }
            const Planes planes(net, x, threads);
            tick("surface", 0, R);
            {
                const Floats grid = density_grid(model, net, planes, R, threads, tick);
                mesh = surface(grid, R);
            }
            if (mesh.index.empty()) throw Error(ZG_FAILED, "No solid shape was found in this picture. Try one clear object on a plain background.");
            colour(model, net, planes, mesh, R, threads, tick);
        }
        orient(mesh, R);
        write_glb(mesh, r->output_glb);
        if (info) *info = {(int)(mesh.pos.size() / 3), (int)(mesh.index.size() / 3)};
        return ZG_OK;
    } catch (const Error& e) {
        zg_set_error(e.what());
        return e.status;
    } catch (const std::bad_alloc&) {
        zg_set_error("Not enough memory.");
        return ZG_OUT_OF_MEMORY;
    } catch (const std::exception& e) {
        zg_set_error(e.what());
        return ZG_FAILED;
    }
}
