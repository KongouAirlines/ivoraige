// SPDX-License-Identifier: MIT
fn main() {
    // Setup and the CLI must run on a clean Windows installation before any
    // optional components exist. Keep the system UCRT, link the VC runtime in.
    static_vcruntime::metabuild();

    #[cfg(all(windows, target_env = "msvc"))]
    {
        let target = std::env::var("TARGET").unwrap();
        if target.ends_with("-windows-msvc") {
            windows_resources(&target);
        }
    }
}

#[cfg(all(windows, target_env = "msvc"))]
fn windows_resources(target: &str) {
    use std::{env, fs, path::PathBuf};

    println!("cargo:rerun-if-changed=windows/entry.rc");
    println!("cargo:rerun-if-changed=../desktop/icons/icon.ico");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let rc = find_msvc_tools::find_tool(target, "rc.exe")
        .expect("Install the Windows SDK with the MSVC build tools");
    let version = env!("CARGO_PKG_VERSION");
    let numeric = concat!(
        env!("CARGO_PKG_VERSION_MAJOR"),
        ",",
        env!("CARGO_PKG_VERSION_MINOR"),
        ",",
        env!("CARGO_PKG_VERSION_PATCH"),
    );

    // Link each resource only into the intended executable, not Slint or tests.
    for (bin, description) in [
        ("ivoraige", "ivoraige"),
        ("ivoraige-cli", "ivoraige CLI"),
        #[cfg(feature = "maintenance")]
        ("ivoraige-maintenance", "ivoraige Maintenance"),
    ] {
        let source = out.join(format!("{bin}.rc"));
        let resource = out.join(format!("{bin}.res"));
        let contents = format!(
            include_str!("windows/entry.rc"),
            bin = bin,
            description = description,
            version = version,
            numeric = numeric,
        );
        fs::write(&source, contents).unwrap();
        let status = rc
            .to_command()
            .args(["/nologo", "/fo"])
            .arg(&resource)
            .arg(&source)
            .status()
            .expect("Run the Windows SDK resource compiler");
        assert!(status.success(), "Could not embed resources for {bin}");
        println!("cargo:rustc-link-arg-bin={bin}={}", resource.display());
    }
}
