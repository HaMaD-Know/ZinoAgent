#include "common.h"

#include "ggml-backend.h"

#include <algorithm>
#include <thread>
#ifdef __APPLE__
#include <sys/sysctl.h>
#endif

static thread_local std::string g_error;

void zg_set_error(const std::string& message) { g_error = message; }
const char* zg_last_error(void) { return g_error.c_str(); }

int zg_threads(int requested) {
    if (requested > 0) return std::min(requested, 16);
    // Leave some cores for the app; the slow efficiency cores only hold the others back.
    return std::max(1, std::min(4, (int)std::thread::hardware_concurrency() / 2));
}

bool zg_has_gpu(void) {
    return ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU) || ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU);
}

bool zg_cpu_ok() {
#ifdef __APPLE__
    for (const char* feature : {"hw.optional.arm.FEAT_DotProd", "hw.optional.arm.FEAT_FP16"}) {
        int value = 0;
        size_t size = sizeof value;
        if (sysctlbyname(feature, &value, &size, nullptr, 0) != 0 || value == 0) {
            zg_set_error("GGUF image, video and 3D models need an A13, M1 or newer chip.");
            return false;
        }
    }
#endif
    return true;
}
