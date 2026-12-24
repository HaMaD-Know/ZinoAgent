// swift-tools-version: 5.9
import PackageDescription

// ZinoAgent native plugins. Capacitor's CLI adds this package to ios/App/CapApp-SPM automatically
// (it is a local npm dependency with a `capacitor.ios` entry) and registers every @objc plugin class.
//
// `Frameworks/llama.xcframework` is built from llama.cpp (pinned tag) by
// scripts/build-llama-xcframework.sh — locally on a Mac or in GitHub Actions.
// `Frameworks/ZinoGen.xcframework` (GGUF images, video, 3D) comes from native/zinogen through
// scripts/build-zinogen-xcframework.sh, and so does `Frameworks/ZinoTrellis.xcframework`
// (TRELLIS.2 3D) from native/zinotrellis.
let package = Package(
    name: "ZinoNative",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "ZinoNative", targets: ["ZinoNativePlugins"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0"),
        .package(url: "https://github.com/apple/ml-stable-diffusion.git", exact: "1.1.1"),
        .package(url: "https://github.com/weichsel/ZIPFoundation.git", from: "0.9.19")
    ],
    targets: [
        .binaryTarget(name: "llama", path: "Frameworks/llama.xcframework"),
        .binaryTarget(name: "ZinoGen", path: "Frameworks/ZinoGen.xcframework"),
        .binaryTarget(name: "ZinoTrellis", path: "Frameworks/ZinoTrellis.xcframework"),
        .target(
            name: "ZinoNativePlugins",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "StableDiffusion", package: "ml-stable-diffusion"),
                .product(name: "ZIPFoundation", package: "ZIPFoundation"),
                "llama",
                "ZinoGen",
                "ZinoTrellis"
            ],
            path: "ios/Sources/ZinoNativePlugins",
            linkerSettings: [
                .linkedLibrary("sqlite3"),
                .linkedLibrary("c++"),
                .linkedFramework("Metal"),
                .linkedFramework("Accelerate")
            ]
        )
    ]
)
