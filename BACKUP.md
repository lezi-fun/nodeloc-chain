# NodeLoc 链数据备份与恢复

## 备份机制（2026-12-16 上线）

- **拉取方**：备用节点，每日 03:30
  Asia/Shanghai（+0–10 分钟随机延迟）由 `nodeloc-chain-backup.timer`
  触发 `/usr/local/bin/nodeloc-chain-backup.sh`。
- **数据源**：种子节点
  `/opt/nodeloc-chain`。zy 持有专用密钥
  `/root/.ssh/nodeloc-backup_ed25519`，种子侧 `authorized_keys` 对该
  密钥做了 `restrict,from="<备用节点内网IP>",command="rrsync -ro
  /opt/nodeloc-chain"` 限制：只能从 zy 只读拉取该目录，不能登录、
  不能写、不能读其他路径。
- **内容**：`data/`（chaindata 等）、`genesis.json`、种子 `bin/geth`。
  故意排除：`keystore/`、`geth/jwtsecret`（密钥不复制）、
  `geth/nodekey`（节点身份，恢复时新生成，避免与种子重名）、
  LOCK/ipc、`nodes/`、`blobpool/`、pending 交易。
- **一致性**：chaindata 是从运行中的 geth 两遍 rsync 的，非原子
  快照，head state 可能缺失。脚本因此把副本以读写方式打开
  （无 peer、独立端口），让 geth 自行修复/回退到 snap pivot，
  再导出 `chain-export.rlp`（0..修复前高度）。任一步失败则不
  生成新包、保留旧包，`systemctl status nodeloc-chain-backup`
  可见失败。
- **产物**：`/opt/nodeloc-backup/nodeloc-chain-YYYYMMDD-HHMM.tar.gz`
  + 同名 `.sha256`，保留最近 3 份。包内 `meta.txt` 记录时间、
  高度、导出范围与校验用的 geth 版本。
- 注意：种子 geth 是 noble 构建（需 glibc 2.38），在 zy（jammy，
  glibc 2.35）上跑不了；校验用 zy 本地 `/opt/nodeloc-chain/bin/geth`。
  包内种子二进制供在 noble 级机器上恢复时用。

## 恢复步骤

### 路径 A：导入导出文件（推荐，最干净）

```bash
mkdir -p /opt/nodeloc-chain/data
tar -xzf nodeloc-chain-YYYYMMDD-HHMM.tar.gz -C /tmp/restore
geth --datadir /opt/nodeloc-chain/data init /tmp/restore/genesis.json
geth --datadir /opt/nodeloc-chain/data import /tmp/restore/chain-export.rlp
chown -R nodeloc:nodeloc /opt/nodeloc-chain/data
# 然后按正常 unit 启动 geth，连上种子/其他 peer 补齐导出高度之后的块
```

导入只含区块，不含状态；启动后靠 snap/full sync 从 peer 补状态，
链还小（2026-12 约 2.6 万块），很快。

### 路径 B：直接用 chaindata 副本

```bash
tar -xzf nodeloc-chain-YYYYMMDD-HHMM.tar.gz -C /tmp/restore
cp -a /tmp/restore/data /opt/nodeloc-chain/data
chown -R nodeloc:nodeloc /opt/nodeloc-chain/data
# 启动 geth：head state 缺失时会自动回退到 snap pivot（meta.txt
# 的 post_repair_rpc 即回退高度），再从 peer 同步到最新
```

### 恢复后检查

```bash
curl -s -X POST -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
  http://127.0.0.1:8545
# 与种子高度对比；再查 furry.loc 解析 / nloc.cc 状态页
```

密钥提醒：备份不含 keystore/金库助记词。挖矿 etherbase 指向
金库地址不需要私钥；部署钱包等密钥另行保管，不在本备份内。
