// SPDX-License-Identifier: MIT
#![cfg_attr(windows, windows_subsystem = "windows")]

#[path = "../components.rs"]
mod components;
#[cfg(windows)]
#[path = "../maintenance/mod.rs"]
mod maintenance;

fn main() {
    #[cfg(windows)]
    {
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        let result = std::env::current_exe()
            .map_err(|_| maintenance::Failure::Location)
            .and_then(|exe| maintenance::run(&exe, &args));
        if let Err(reason) = result {
            eprintln!("ivoraige maintenance: {reason:?}");
            std::process::exit(reason as i32);
        }
    }
    #[cfg(not(windows))]
    std::process::exit(2);
}
