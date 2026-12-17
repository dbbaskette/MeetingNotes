# Sourced only in a disposable Apple silicon Kiln guest. Keep the pinned
# toolchain outside the source tree and leave the Golden Image untouched.
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo "Apple silicon macOS required" >&2; exit 1; }
tools_root="$(mktemp -d /tmp/meetingnotes-tools.XXXXXX)"
export PATH="$tools_root/bin:$PATH"

curl --retry 3 -fsSL https://nodejs.org/dist/v22.24.0/node-v22.24.0-darwin-arm64.tar.gz -o "$tools_root/node.tar.gz"
echo "3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b  $tools_root/node.tar.gz" | shasum -a 256 -c -
tar -xzf "$tools_root/node.tar.gz" -C "$tools_root" --strip-components=1

# Extract only the binary from each pinned npm tarball. No installer scripts.
install_media_tool() {
  local name="$1" version="$2" checksum="$3" archive="$tools_root/$1.tgz"
  curl --retry 3 -fsSL "https://registry.npmjs.org/@$name-installer/darwin-arm64/-/darwin-arm64-$version.tgz" -o "$archive"
  if [[ "$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)" != "$checksum" ]]; then
    echo "$name checksum mismatch" >&2
    exit 1
  fi
  tar -xzf "$archive" -C "$tools_root/bin" --strip-components=1 "package/$name"
  chmod +x "$tools_root/bin/$name"
  "$tools_root/bin/$name" -version | sed -n '1p'
}
install_media_tool ffprobe 5.0.1 'vwNCNjokH8hfkbl6m95zICHwkSzhEvDC3GVBcUp5HX8+4wsX10SP3B+bGur7XUzTIZ4cQpgJmEIAx6TUwRepMg=='
install_media_tool ffmpeg 4.1.5 'hYqTiP63mXz7wSQfuqfFwfLOfwwFChUedeCVKkBtl/cliaTM7/ePI9bVzfZ2c+dWu3TqCwLDRWNSJ5pqZl8otA=='
