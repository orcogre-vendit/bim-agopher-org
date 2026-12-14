# LoRa 재난통신 디지털 트윈 — bim.agopher.org

| 폴더 | 내용 |
| --- | --- |
| `v16/` | 배포본 `/v16/` 을 S3에서 그대로 받은 것. 수정하지 않는다. |
| `v17/` | V16 + 자가회복 시험 메뉴. 배포 경로 `/v17/index.html` |
| `tools/` | 입력 파일 생성, 코어 검증, Node 실행, 로컬 서버 |
| `results/` | 시드 1 · 30회 결과(`selfheal_result.csv`)와 입력 파일 사본 |

## 처음 받은 뒤

`v16/assets`, `v17/assets`(각 254MB, 내용 동일)는 git에 넣지 않는다. 받은 직후 한 번 내려받는다.

```bash
sh tools/fetch-assets.sh
```

## V17에서 바뀐 것

- `v17/selfheal-core.js` — 자가회복 시험 계산(시드 난수, LoRa 전송 시간, 전파식, V16 경로 규칙, 이산사건 시뮬레이션, CSV). 브라우저와 Node에서 같은 코드가 돈다.
- `v17/selfheal-ui.js` — "자가회복 시험" 메뉴(입력 파일 불러오기/내보내기, SHA-256, 실행, 결과 표, CSV 저장).
- `v17/layout_101.json`, `v17/selfheal_config.json` — 기본 입력 파일.
- `v17/index.html`, `styles.css`, `app.js` — 제품명 표기, 메뉴 버튼과 패널, 3D 경로 표시 연동. V16 화면과 데이터는 그대로다.

## 구조에 대한 정확한 표현

- 통신성능 화면(도달률, PDR, 지연, 경로)은 **ns-3.48 + LoRaWAN 모듈로 PC에서 미리 계산한 결과 파일을 브라우저가 읽어 보여주는 것**이다. 브라우저 안에서 ns-3가 돌지 않는다.
- 자가회복 시험은 **브라우저 안에서 도는 자체 이산사건 시뮬레이션**이다. ns-3가 아니다. V16 ns-3 실험과 같은 전파식, BIM 장애물 행렬, 경로 규칙을 쓴다(계획 경로 94,556쌍 전부 일치, 76바이트 프레임 전송 시간 0.500736 s 일치).

## 로컬 실행

```bash
node tools/serve-local.mjs 8097
```

브라우저에서 `http://127.0.0.1:8097/v17/index.html` → 상단 "자가회복 시험" → "실행".
주소 끝에 `?selfheal=1` 을 붙이면 시험 메뉴가 열린 채로 시작한다.

같은 시험을 화면 없이 돌리기:

```bash
node tools/run-selfheal.mjs 1 30 results/selfheal_result.csv
```

검증과 입력 파일 재생성:

```bash
node tools/verify-core.mjs
```

```bash
node tools/build-v17-inputs.mjs
```

## 배포 절차

`v17/` 폴더를 통째로 `aws s3 sync` 하면 안 된다. 장애물 행렬과 route-catalog는 S3에 gzip으로 저장돼 있고 `Content-Encoding: gzip` 메타데이터가 붙어 있는데, 로컬에서 올리면 이 메타데이터가 빠져 화면이 깨진다. 먼저 S3 안에서 v16을 v17로 복사하고, 바뀐 파일만 올린다.

```bash
aws s3 cp s3://agopher-bim-site-042515988650/v16/ s3://agopher-bim-site-042515988650/v17/ --recursive
```

```bash
aws s3 cp v17/index.html s3://agopher-bim-site-042515988650/v17/index.html --content-type text/html --cache-control no-cache
```

```bash
for f in app.js selfheal-core.js selfheal-ui.js; do aws s3 cp v17/$f s3://agopher-bim-site-042515988650/v17/$f --content-type application/javascript --cache-control no-cache; done
```

```bash
aws s3 cp v17/styles.css s3://agopher-bim-site-042515988650/v17/styles.css --content-type text/css --cache-control no-cache
```

```bash
for f in layout_101.json selfheal_config.json; do aws s3 cp v17/$f s3://agopher-bim-site-042515988650/v17/$f --content-type application/json --cache-control no-cache; done
```

```bash
aws cloudfront create-invalidation --distribution-id E7CCI0TD1U9CJ --paths '/v17/*'
```

## 자가회복 시험 규칙

- 회차 k의 시드 = 시작 시드 N + k. 시드 하나가 송신 단말, 목적지, 장애 시각, 장애 노드, 모든 수신 성공 여부를 정한다.
- 정상 상태: 2.0 s 주기로 패킷 전달(3패킷 선행). 장애 시각은 그 다음 주기 안의 한 시점.
- 장애 노드: 장애 직전에 실제로 목적지에 도착한 패킷의 경로 위 중계 엣지 중 하나.
- 회복 규칙: hop마다 ACK를 기다린다. ACK 타임아웃이 나면 (1) 헤더만 담은 경로 오류 통지를 지나온 경로를 거슬러 출발 단말까지 보내고, (2) 응답 없는 이웃을 뺀 경로 중 모든 링크의 평균 RSSI가 수신 감도 + 2σ 이상이면서 hop이 가장 적은 것을 골라 재전송한다. 평균 RSSI가 그 기준보다 약한 링크에서 응답이 없으면 노드 장애가 아니라 그 링크만 불량으로 기록한다(`recovery.distinguish_weak_links`). `recovery.route_error_notify`, `recovery.failover_selection` 을 빼면 V16 거리 우선 규칙만 쓰는 이전 동작이 된다.
- 자가회복 시간 = 엣지를 끈 시각 ~ 장애 노드를 거치지 않은 패킷이 목적지에 처음 수신된 시각.
- 제한 시간(6.0 s) 안에 못 받으면 실패. 판정은 평균 ≤ 3.0 s 이고 전 회차 성공일 때만 합격.
- 시간 값의 근거(SF9 · 125 kHz · CR 4/6 · 프리앰블 8): 데이터 76바이트 500.7 ms, ACK 16바이트 181.2 ms, ACK 타임아웃 231.4 ms(ACK + 프리앰블 1개 길이), 중계 backoff 45~204 ms(V16 식).

## 가정과 한계

- 같은 흐름의 패킷끼리 충돌, CAD, 반이중 대기, 듀티사이클은 모델에 없다.
- 시험 대상은 우회 가능한 쌍으로 한정한다(`test.require_bypass_path`). 고른 장애 노드를 빼고도 모든 링크의 평균 RSSI가 수신 감도 + 2σ(−113 dBm) 이상인 TTL 이내 경로가 있어야 한다. 이 조건을 끄면 20,000회 중 약 0.1%가 미회복으로 남는다.
- 직접 전달 쌍, 정상 상태에서 한 번도 수신되지 않은 쌍, 우회 가능 경로가 없는 쌍은 같은 시드 안에서 다시 추첨한다. 횟수와 사유는 CSV의 "쌍 추첨 횟수", "재추첨 사유" 열에 남는다.
- 노드 좌표가 BIM 장애물 행렬의 기준 좌표와 다른 배치는 시험을 막는다(벽·바닥 통과두께를 브라우저에서 다시 계산하지 않는다).
- CSV의 실행 시각은 매번 달라지므로 맨 끝 줄에 따로 둔다. 그 위 본문과 "결과 본문 SHA-256"은 같은 입력·시드면 항상 같다.
- 재현성은 Chrome과 Node(둘 다 V8)에서 확인했다.

## 자가회복 시험의 계산 방식 (V17.1)

- 화면의 "자가회복 시험"은 ns-3.48 + LoRaWAN 모듈을 WebAssembly로 빌드한 시뮬레이터(`v17/ns3/`)를 브라우저 워커에서 실행한다. 연결부는 `v17/selfheal-ns3.js`, `v17/selfheal-ns3-worker.js`.
- 통신 조건은 비상통신 모드(데이터 32바이트 + 헤더 16바이트, 전송 시간 353.28 ms, 송신 주기 2.0초)다. V16 통신성능 화면의 수치는 60바이트 기준 그대로다.
- `selfheal_config.json` 에서 `simulation` 항목을 빼면 이전의 브라우저 내 JS 시뮬레이션으로 계산한다.
- 시드 0~20000, -50000~-45000, 1000000~1005000 구간 30,000회: 평균 2.469초, 미회복 13회, 30회 묶음 1,000개 중 합격 987개.

## ns-3 wasm 빌드와 자가회복 모드

ns-3.48 + LoRaWAN 모듈을 Emscripten으로 빌드해 브라우저와 Node에서 실행한다. 빌드 대상은 둘이다.

- `gopher-building-sim-bim-v2` : V16 시뮬레이터 원본(수정 없음). 기존 리눅스 ns-3 결과와 값이 같다.
- `gopher-building-sim-v17` : 위 원본에 자가회복 시험 모드(`--mode=selfheal`)를 더한 것. 소스는 `ns3-wasm/src/gopher-building-sim-v17.cc`. V16 모드 결과는 원본과 같다.

```bash
sh ns3-wasm/build.sh
```

- V17 산출물은 `v17/ns3/` 로(화면과 Node 도구가 사용, git에 포함), V16 원본 빌드는 `ns3-wasm/dist/` 로 복사된다.
- ns-3 소스(`ns3-wasm/ns-3-dev`)는 git에 넣지 않는다. `configure.sh` 가 `../gopher-web-v16-standalone/ns3-v16` 에서 복사한다(`NS3_V16_PROJECT` 로 위치 지정).
- Node 실행: `node ns3-wasm/run-node.mjs <placement.csv> <obstacles.csv> <out.json> --mode=selfheal --startSeed=1 --repeats=30`
- 정적 라이브러리는 `--whole-archive` 로 링크해야 한다. 빼면 TypeId 등록이 빠져 시작하자마자 죽는다.

### ns-3 자가회복 모드가 JS 시험(v17/selfheal-core.js)과 다른 점

- 데이터, ACK, 경로 오류 통지 프레임이 모두 ns-3 LoRa PHY와 채널을 거친다. 채널은 한 번에 한 프레임만 쓴다(V16의 CAD 규칙 그대로). JS는 프레임이 겹쳐도 서로 기다리지 않는다.
- ns-3 게이트웨이 PHY의 SF9 수신 감도는 -135 dBm이다. 설정값 -129 dBm보다 약한 수신은 시뮬레이터에서 따로 버린다.
- 쌍·장애 시각·장애 노드는 JS와 같은 시드 난수로 고르고(같은 시드의 첫 추첨은 JS와 같은 쌍), 수신마다의 음영 손실은 ns-3 난수(run = 시드 x 1000 + 추첨 번호)에서 나온다.
- 데이터 60바이트·주기 2.0초로 재면(시드 1~18000) 평균 3.25초, 미회복 2.6%다. 3-hop 한 건이 ACK를 포함해 약 2.35초 걸려 주기보다 길기 때문이다. 그래서 시험 조건을 32바이트 비상통신 모드로 정했다.
