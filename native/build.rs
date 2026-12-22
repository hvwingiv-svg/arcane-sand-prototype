use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=cpp/fast_kernels.cpp");
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let target = env::var("TARGET").unwrap_or_default();
    let obj_path = out_dir.join("fast_kernels.o");

    if target.contains("wasm32") {
        let ndk_clangpp = "/opt/android-sdk/ndk/26.3.11579264/toolchains/llvm/prebuilt/linux-x86_64/bin/clang++";
        let status = Command::new(ndk_clangpp)
            .args([
                "--target=wasm32-unknown-unknown",
                "-O3",
                "-std=c++17",
                "-ffreestanding",
                "-fno-exceptions",
                "-fno-rtti",
                "-nostdlib",
                "-c",
                "cpp/fast_kernels.cpp",
                "-o",
            ])
            .arg(&obj_path)
            .status()
            .expect("failed to invoke clang++ for wasm32");
        assert!(status.success(), "wasm32 C++ kernel compilation failed");
        println!("cargo:rustc-link-arg={}", obj_path.display());
    } else {
        let status = Command::new("clang++")
            .args([
                "-O3",
                "-std=c++17",
                "-fPIC",
                "-fno-exceptions",
                "-fno-rtti",
                "-c",
                "cpp/fast_kernels.cpp",
                "-o",
            ])
            .arg(&obj_path)
            .status()
            .expect("failed to invoke clang++");
        assert!(status.success(), "native C++ kernel compilation failed");
        let lib_path = out_dir.join("libfast_kernels.a");
        let ar = Command::new("ar")
            .args(["rcs"])
            .arg(&lib_path)
            .arg(&obj_path)
            .status()
            .expect("failed to invoke ar");
        assert!(ar.success(), "ar failed");
        println!("cargo:rustc-link-search=native={}", out_dir.display());
        println!("cargo:rustc-link-lib=static=fast_kernels");
    }
}
