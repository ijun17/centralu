#[cfg(unix)]
fn main() {
    let args: Vec<String> = std::env::args().collect();
    std::process::exit(centralu_keeper_core::keeper::server::run(&args));
}

#[cfg(not(unix))]
fn main() {
    eprintln!("the keeper needs a unix socket and is not available on this platform");
    std::process::exit(2);
}
