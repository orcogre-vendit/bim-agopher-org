#!/bin/sh
# ns-3.48 + LoRaWAN + V16 시뮬레이터를 Emscripten(wasm)용으로 구성한다.
# ns-3의 TypeId 등록은 정적 초기화에 의존하므로 정적 라이브러리를 통째로 링크한다(--whole-archive).
# 사용: sh ns3-wasm/configure.sh   (ns-3 소스는 ns3-wasm/ns-3-dev 에 있어야 한다)
set -eu
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC_PROJECT=${NS3_V16_PROJECT:-"$HERE/../../gopher-web-v16-standalone/ns3-v16"}

if [ ! -d "$HERE/ns-3-dev/src" ]; then
  rsync -a --exclude build --exclude cmake-cache --exclude .git \
    --exclude 'scratch/gopher-building-sim-bim-v2.cc' \
    "$SRC_PROJECT/third_party/ns-3-dev/" "$HERE/ns-3-dev/"
fi
cp "$SRC_PROJECT/simulator/gopher-building-sim-bim-v2.cc" "$HERE/ns-3-dev/scratch/"
# V17: V16 시뮬레이터에 자가회복 시험 모드(--mode=selfheal)를 더한 것. 이 저장소에서 관리한다.
cp "$HERE/src/gopher-building-sim-v17.cc" "$HERE/ns-3-dev/scratch/"

emcmake cmake -S "$HERE/ns-3-dev" -B "$HERE/build" -G "Unix Makefiles" \
  -DCMAKE_BUILD_TYPE=Release \
  -DNS3_ENABLED_MODULES=lorawan \
  -DNS3_EXAMPLES=OFF -DNS3_TESTS=OFF \
  -DNS3_STATIC=ON \
  -DNS3_PYTHON_BINDINGS=OFF \
  -DNS3_NATIVE_OPTIMIZATIONS=OFF \
  -DNS3_PRECOMPILE_HEADERS=OFF \
  -DNS3_WARNINGS_AS_ERRORS=OFF \
  -DNS3_GSL=OFF -DNS3_GTK3=OFF -DNS3_SQLITE=OFF -DNS3_MPI=OFF \
  -DNS3_LOG=OFF -DNS3_ASSERT=OFF \
  -DCMAKE_CXX_STANDARD_LIBRARIES="-Wl,--no-whole-archive" \
  -DCMAKE_EXE_LINKER_FLAGS="-Wl,--whole-archive -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sINVOKE_RUN=0 -sALLOW_MEMORY_GROWTH=1 -sENVIRONMENT=web,worker,node -sEXIT_RUNTIME=0 -sSTACK_SIZE=8388608 ${NS3_WASM_DEBUG:+-sASSERTIONS=1 --profiling-funcs}"
