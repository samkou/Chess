# Build the fast Rust simulator (sim-rs) if cargo is available.
#   sh sim/build-rust.sh
# The JavaScript simulator still works; the build scripts use the Rust binary
# when it exists.
set -e
cd "$(dirname "$0")/.."
if ! command -v cargo >/dev/null 2>&1; then
  if [ -x "$HOME/.cargo/bin/cargo" ]; then
    PATH="$HOME/.cargo/bin:$PATH"
  else
    echo "cargo not found; install Rust from https://rustup.rs" >&2
    exit 1
  fi
fi
cargo build --release --manifest-path sim-rs/Cargo.toml
echo "built sim-rs/target/release/swiss-sim"
