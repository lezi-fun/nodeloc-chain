# NodeLoc fork 版 geth（奖励与 LWMA）

挖矿必须使用本 fork 版 geth：官方 core-geth 的区块奖励规则与本网络
不一致，高度 28000 后旧版挖出的块会被网络拒绝。

## 奖励规则

- 区块奖励：高度 **6500** 前 2 NLOC/块，6500 起 **0.02 NLOC/块**，
  **28000 起 0.1 NLOC/块**（v0.2.1；2026-12-15 决定涨幅，12-16 激活高度由 33000 提前到 28000）。
- 矿工注意：高度 28000 前必须升级到 v0.2.1，旧版在 28000 后挖出的块会被拒绝。
- 叔块奖励是静态奖励的比例，随静态奖励同比例下降。
- 仅对 chainId 20261212 生效；激活前历史区块奖励不变。

## 实现

- 基座：core-geth 1.12.24-unstable，commit 4720ac33055e8e5482ce2fb6c5ff800aad8a5889
- 改动文件：`params/types/ctypes/ethash_reward.go`（新增 NodeLoc 常量 +
  `EthashBlockReward` 内高度门控覆盖）；新增单元测试
  `params/mutations/rewards_nodeloc_test.go`。
- 当前完整补丁为 `nodeloc-fork.patch`，包含奖励和难度规则。旧版 `nodeloc-reward.patch` 仅供查阅奖励改动，请勿叠加应用。
- 构建：Go 1.24.5，`CGO_ENABLED=1 go build ./cmd/geth`
  （CGO_ENABLED=0 会因 evmc 包失败）。

## 二进制

GitHub Release 提供 linux/amd64 二进制 `geth-nodeloc.gz`（gzip 压缩），
动态链接 glibc，需 GLIBC ≥ 2.35（Ubuntu 22.04 及以上可用）。

sha256（解压后 geth-nodeloc）：
`60ad39244f7556b4a4419099cedad2ee18ac606c855a9b607bcb284d20b0399d`（v0.2.1）

用法见仓库根目录 README 的挖矿章节。

## v0.3.0 LWMA 难度算法（高度 55000 激活）

- 难度算法由 EIP-100 换为 LWMA-30：窗口 30 块、目标 12 秒、
  solvetime 钳制 [1,120] 秒、单块调整钳制 +10%/-10%。
- 紧急降难度：出块间隔 >120 秒时难度按 120/实际间隔额外下调，
  单块最多降 90%（下限父难度 10%），防大矿工退出后链长时间卡住。
- 高度 55000 前历史块仍按旧算法验证；55000 后旧版挖出的块会被拒绝，
  矿工必须提前升级。
- 改动文件：`consensus/ethash/consensus.go`（LWMA 实现）、
  `params/types/ctypes/ethash_reward.go`（激活高度常量）、
  `consensus/ethash/lwma_nodeloc_test.go`（单元测试）。
- 完整补丁：`nodeloc-fork.patch`（含奖励规则，可 `git apply` 到基座 commit）。
- sha256（解压后 geth-nodeloc，v0.3.0）：
  `4c7fe3c6cd342c6eb6eeff3f6c788cacb6f6dcbd32c8cb8e93c70a91e1d5b63d`
- Windows 一键包 `NodeLoc-Miner-Windows-v0.3.0.zip` sha256：
  `2b98f3083bcc6c11079c8e49c9a8ba97e677fbb5d9bded3ee85169e5dd926deb`

## v0.3.1 LWMA 批量验头修复

v0.3.0 的批量验头可能查不到同一批次中尚未写入数据库的祖先，导致从第三个头开始错误回退到 EIP-100。当前源码会按哈希和高度查找同批次更早的祖先，再查本地链。chainId 20261212 从候选高度 55000 起使用 LWMA，窗口需要父块在内的 31 个头。

若仍然缺少祖先，Ethash 引擎的 `CalcDifficulty` 返回 `nil`，`Prepare` 和验头路径返回 `consensus.ErrUnknownAncestor`。应补齐历史后重试。激活高度、难度公式和奖励不变。v0.3.1 发布包包含本次修复，矿工与节点请升级；激活高度、难度公式和奖励不变。

### 构建与回归测试

从干净的 core-geth 基座根目录执行，假设 NodeLoc 仓库在同级目录。使用 Go 1.24 和 CGO。

```bash
set -eu
NLOC="$(cd ../nodeloc-chain && pwd)"
test "$(git rev-parse HEAD)" = 4720ac33055e8e5482ce2fb6c5ff800aad8a5889
git apply --check --whitespace=error "$NLOC/release/nodeloc-fork.patch"
git apply --whitespace=error "$NLOC/release/nodeloc-fork.patch"
export CGO_ENABLED=1 NODELOC_GENESIS="$NLOC/genesis.json"
go test -count=1 -run '^Test(LWMA|NodeLoc)' ./consensus/ethash ./params/mutations
go test -race -count=1 -run '^TestLWMA' ./consensus/ethash
go test -count=1 -v "$NLOC/tests/lwma_headerchain_test.go"
go build -o ./build/bin/geth ./cmd/geth
```

离线回归测试使用 54966 至 55001 的真实出块间隔和难度，其他头字段由测试构造。分别以 1、2、3 个头为一批，检查 54999、55000、55001 既接受正确难度，也拒绝另一算法的值。该测试跳过 PoW 封印校验。

- sha256（解压后 geth-nodeloc，v0.3.1，Linux amd64，GLIBC ≥ 2.34）：
  `83e7a1b3607d7fb15734136ccc950026aa14f702dc389298e15302a233c41b54`
- Windows 一键包 `NodeLoc-Miner-Windows-v0.3.1.zip` sha256：
  `3bd8030dbb2a12e95ba873a53c4135c5f7a7ef809ad275d1c8c3986f4ec3c24f`
