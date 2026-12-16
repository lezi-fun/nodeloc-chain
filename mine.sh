#!/bin/bash
# NodeLoc 链挖矿脚本（core-geth, Ethash PoW，奖励 0.02 NLOC/块）
#
# 用法：
#   ./mine.sh 0x你的钱包地址 [线程数]
#   ETHERBASE=0x你的钱包地址 THREADS=2 ./mine.sh
#
# 环境变量：
#   GETH       geth 二进制路径（默认 geth，需 core-geth）
#   DATADIR    数据目录（默认 ./nodeloc-data）
#   PORT       P2P 端口（默认 30303，公网节点请放行 tcp+udp）
#   BOOTNODES  种子节点 enode（默认官方种子节点）
set -e
cd "$(dirname "$0")"

ETHERBASE="${1:-$ETHERBASE}"
THREADS="${2:-${THREADS:-1}}"
GETH="${GETH:-geth}"
DATADIR="${DATADIR:-./nodeloc-data}"
PORT="${PORT:-30303}"
BOOTNODES="${BOOTNODES:-enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303,enode://71379df3f6b8a89f47f7d2f0c232dabaa3e194623e1d0f6c1dc640362a3281bf060ca2f08f8d4623f59fcf0656dd73b2e8e14e6586e3c00b83ea7f0061d311d9@185.116.88.40:30303}"

if [ -z "$ETHERBASE" ]; then
  echo "用法: ./mine.sh 0x你的钱包地址 [线程数]" >&2
  echo "没有钱包先建一个: $GETH --datadir $DATADIR account new" >&2
  exit 1
fi

if [ ! -d "$DATADIR/geth" ]; then
  echo "初始化数据目录 $DATADIR ..."
  "$GETH" --datadir "$DATADIR" init genesis.json
fi

echo "开始挖矿：etherbase=$ETHERBASE threads=$THREADS"
echo "首次挖矿要生成约 1GB Ethash DAG，需几分钟，属正常现象。"
exec "$GETH" \
  --datadir "$DATADIR" \
  --networkid 20261212 \
  --port "$PORT" \
  --maxpeers 50 \
  --bootnodes "$BOOTNODES" \
  --mine --miner.threads "$THREADS" \
  --miner.etherbase "$ETHERBASE" \
  --miner.extradata NodeLoc \
  --cache 512
