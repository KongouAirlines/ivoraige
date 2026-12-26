// SPDX-License-Identifier: MIT
// A console executable keeps native argument boundaries, TTYs and redirected
// streams intact. Direct stdio clients never need a shell or graphical entry.
#[path = "../active.rs"]
mod active;
use std::{
    env,
    process::{self, Command, Stdio},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn run() -> Result<i32> {
    let exe = env::current_exe()?;
    let active = active::read(exe.parent().ok_or("Missing installation")?)?;
    let app = active.root.join("app");
    let status = Command::new(active.root.join("node.exe"))
        .arg(app.join("src/cli.mjs"))
        .args(env::args_os().skip(1))
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_COMPILE_CACHE")
        .env_remove("IVORAIGE_STORE")
        .env("IVORAIGE_DATA_DIR", active.data)
        .env("IVORAIGE_APP_ROOT", app)
        .env(
            "IVORAIGE_INSTALL_REVISION",
            active.receipt["revision"]
                .as_str()
                .ok_or("Missing revision")?,
        )
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()?;
    Ok(status.code().unwrap_or(1))
}

fn main() {
    match run() {
        Ok(code) => process::exit(code),
        Err(error) => {
            eprintln!("Could not start the installed CLI. Check or repair ivoraige. {error}");
            process::exit(1);
        }
    }
}
