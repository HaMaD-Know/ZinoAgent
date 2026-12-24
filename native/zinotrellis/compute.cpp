// Replaces trellis.cpp's src/trellis_debug.cpp. Every calculation of the engine passes through
// compute_graph(). Running it in pieces keeps each GPU job short (iPadOS stops jobs that hold the
// GPU for too long) and lets Cancel work in the middle of a step.
#include "compute.h"
#include "trellis_debug.h"

#include "ggml-backend.h"
#include "ggml-impl.h"

std::function<bool(float)> zt_on_piece;

namespace trellis {

bool verbose() { return false; }
void set_verbose(bool) {}
ScopedTimer::ScopedTimer(std::string label) : label_(std::move(label)), t0_(std::chrono::steady_clock::now()) {}
ScopedTimer::~ScopedTimer() = default;
double ScopedTimer::ms() const { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0_).count(); }
void log_graph(const char*, const ggml_cgraph*) {}

ggml_status compute_graph(ggml_backend_t backend, ggml_cgraph* graph, const char*) {
    constexpr int kPiece = 150;  // about one transformer block
    const int n = ggml_graph_n_nodes(graph);
    for (int i = 0; i < n; i += kPiece) {
        if (zt_on_piece && !zt_on_piece((float)i / n)) return GGML_STATUS_ABORTED;
        ggml_cgraph piece = ggml_graph_view(graph, i, std::min(n, i + kPiece));
        const ggml_status s = ggml_backend_graph_compute(backend, &piece);
        if (s != GGML_STATUS_SUCCESS) return s;
    }
    return GGML_STATUS_SUCCESS;
}

ggml_status compute_graph_sched(ggml_backend_sched_t sched, ggml_cgraph* graph, const char*) {
    return ggml_backend_sched_graph_compute(sched, graph);
}

}  // namespace trellis
