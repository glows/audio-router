use std::path::PathBuf;

fn crate_dir() -> PathBuf {
    let manifest = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    match std::fs::read_to_string(format!("{manifest}/nsh-source-dir")) {
        Ok(dir) => {
            println!("cargo:rerun-if-changed=nsh-source-dir");
            PathBuf::from(dir.trim())
        }
        Err(_) => PathBuf::from(manifest),
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    {
        let src = crate_dir().join("src/macos_audio.m");
        println!("cargo:rerun-if-changed={}", src.display());

        cc::Build::new()
            .file(&src)
            .flag("-fobjc-arc")
            .flag("-Wno-deprecated-declarations")
            .compile("audiorouter_macos");

        println!("cargo:rustc-link-lib=framework=CoreAudio");
        println!("cargo:rustc-link-lib=framework=AudioToolbox");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=AppKit");
    }
}
