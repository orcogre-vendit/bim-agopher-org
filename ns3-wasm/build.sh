#!/bin/sh
# ns-3(wasm) 빌드 후 화면이 쓰는 위치(v17/ns3)에 복사한다. 사용: sh ns3-wasm/build.sh
# NS3_WASM_DEBUG=1 이면 진단 옵션(-sASSERTIONS, 함수 이름)을 켠다.
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
sh "$HERE/configure.sh" > "$HERE/configure.log" 2>&1
cmake --build "$HERE/build" --target scratch_gopher-building-sim-v17 scratch_gopher-building-sim-bim-v2 -j 8 > "$HERE/build.log" 2>&1
OUT="$HERE/ns-3-dev/build/scratch"
mkdir -p "$HERE/../v17/ns3" "$HERE/dist"
cp "$OUT/ns3.48-gopher-building-sim-v17.js" "$HERE/../v17/ns3/ns3-gopher-v17.mjs"
cp "$OUT/ns3.48-gopher-building-sim-v17.wasm" "$HERE/../v17/ns3/"
cp "$OUT/ns3.48-gopher-building-sim-bim-v2.js" "$HERE/dist/ns3-gopher.mjs"
cp "$OUT/ns3.48-gopher-building-sim-bim-v2.wasm" "$HERE/dist/"
ls -l "$HERE/../v17/ns3"
