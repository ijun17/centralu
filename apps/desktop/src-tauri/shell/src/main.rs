#[cfg(unix)]
fn main() {
    let argv: Vec<String> = std::env::args().collect();
    std::process::exit(centralu_shell::main_with(&argv));
}

#[cfg(not(unix))]
fn main() {
    eprintln!("centralu-shell runs on macOS only");
    std::process::exit(2);
}
