// SPDX-License-Identifier: MIT
#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() {
    std::process::exit(ivoraige_setup::run(ivoraige_setup::Entry::Gui));
}
