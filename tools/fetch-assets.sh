#!/bin/sh
# git에 넣지 않은 자산(BIM 모델, ns-3 V16 결과, BIM 장애물 행렬)을 S3에서 내려받는다.
# 사용: sh tools/fetch-assets.sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
BUCKET=s3://agopher-bim-site-042515988650
aws s3 sync "$BUCKET/v16/assets/" "$ROOT/v16/assets/" --only-show-errors
mkdir -p "$ROOT/v17"
cp -Rc "$ROOT/v16/assets" "$ROOT/v17/assets" 2>/dev/null || cp -R "$ROOT/v16/assets" "$ROOT/v17/assets"
echo "assets ready: v16/assets, v17/assets"
