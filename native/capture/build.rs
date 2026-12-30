use std::{env, path::PathBuf, process::Command};
fn main() {
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "macos" {
        return;
    }
    println!("cargo:rerun-if-changed=apple.m");
    let obj = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("apple.o");
    let mut clang = Command::new("xcrun");
    clang
        .args([
            "clang",
            "-arch",
            match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
                "aarch64" => "arm64",
                "x86_64" => "x86_64",
                _ => panic!("unsupported architecture"),
            },
            "-mmacosx-version-min=14.0",
            "-O2",
            "-Wall",
            "-Werror",
            "-fobjc-arc",
            "-fblocks",
            "-c",
            "apple.m",
            "-o",
        ])
        .arg(&obj);
    assert!(clang.status().unwrap().success());
    println!("cargo:rustc-link-arg={}", obj.display());
    for f in [
        "AppKit",
        "Foundation",
        "CoreFoundation",
        "CoreVideo",
        "CoreMedia",
        "VideoToolbox",
        "ScreenCaptureKit",
    ] {
        println!("cargo:rustc-link-lib=framework={f}")
    }
}
