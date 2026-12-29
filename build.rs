use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "windows" {
        return;
    }
    println!("cargo:rerun-if-changed=joyshift.ico");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let script = out.join("joyshift.rc");
    fs::write(&script, "1 ICON \"joyshift.ico\"\n").unwrap();
    let resource = if env::var("CARGO_CFG_TARGET_ENV").unwrap() == "msvc" {
        let file = out.join("joyshift.res");
        let status = Command::new("rc.exe")
            .args(["/nologo", "/fo"])
            .arg(&file)
            .arg(&script)
            .status()
            .expect("Windows SDK resource compiler");
        assert!(status.success());
        file
    } else {
        let file = out.join("joyshift.o");
        let status = Command::new("x86_64-w64-mingw32-windres")
            .arg(&script)
            .arg(&file)
            .status()
            .expect("MinGW resource compiler");
        assert!(status.success());
        file
    };
    println!("cargo:rustc-link-arg={}", resource.display());
}
