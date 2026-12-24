# Third-party software in the native engines

| Part | Used for | Licence |
|---|---|---|
| [llama.cpp / ggml](https://github.com/ggml-org/llama.cpp) | offline chat | MIT |
| [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) with its ggml fork | GGUF images and video | MIT |
| [TripoSR](https://github.com/VAST-AI-Research/TripoSR) (Stability AI, Tripo AI) | network design followed by `native/zinogen/triposr.cpp` | MIT |
| [trellis.cpp](https://github.com/pwilkin/trellis.cpp) with its ggml fork, xatlas, meshoptimizer and stb | TRELLIS.2 picture → 3D | MIT (stb: MIT or public domain) |
| [three.js](https://github.com/mrdoob/three.js) | 3D viewer; marching-cubes table in `native/zinogen/mc_tables.h` | MIT |
| [ml-stable-diffusion](https://github.com/apple/ml-stable-diffusion) (Apple) | Core ML images | MIT |

Models are not part of the app. Each one has its own licence, shown in the catalog before you download it. TRELLIS.2 is MIT, but its image encoder (DINOv3) is under Meta's DINOv3 License.
