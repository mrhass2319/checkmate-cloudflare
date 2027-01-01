#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."

[ "$#" -eq 0 ] || [ "$#" -eq 2 ] || {
    echo "Usage: sh probe/release/build.sh [amd64|arm64 glibc|musl]" >&2
    exit 2
}

build() {
    docker buildx build \
        --platform "linux/$1" \
        --build-arg "LIBC=$2" \
        --target release \
        --output type=local,dest=probe/dist/releases \
        --file probe/Dockerfile.release .
}

if [ "$#" -eq 2 ]; then
    case "$1/$2" in
        amd64/glibc|arm64/glibc|amd64/musl|arm64/musl) build "$1" "$2" ;;
        *) echo "Unsupported architecture/libc: $1/$2" >&2; exit 2 ;;
    esac
else
    for arch in amd64 arm64; do
        for libc in glibc musl; do
            build "$arch" "$libc"
        done
    done
fi
