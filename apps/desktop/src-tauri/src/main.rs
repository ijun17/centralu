#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if centralu_lib::is_keeper(&args) {
        std::process::exit(centralu_lib::run_keeper(&args));
    }
    centralu_lib::run()
}
