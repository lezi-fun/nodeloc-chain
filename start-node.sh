#!/bin/bash
# NodeLoc 链节点（不挖矿，只同步）。挖矿请用 mine.sh。
# 环境变量：GETH（默认 geth）、DATADIR（默认 ./nodeloc-data）、PORT（默认 30303）
set -e
cd "$(dirname "$0")"

GETH="${GETH:-geth}"
DATADIR="${DATADIR:-./nodeloc-data}"
PORT="${PORT:-30303}"
BOOTNODES="${BOOTNODES:-enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303}"

if [ ! -d "$DATADIR/geth" ]; then
  "$GETH" --datadir "$DATADIR" init genesis.json
fi

exec "$GETH" \
  --datadir "$DATADIR" \
  --networkid 20261212 \
  --port "$PORT" \
  --maxpeers 50 \
  --bootnodes "$BOOTNODES" \
  --http --http.addr 127.0.0.1 --http.port 8545 \
  --http.api eth,net,web3 \
  --cache 512
