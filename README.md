# NodeLoc 社区链

NodeLoc 论坛社区的实验链：Ethash PoW 挖矿 + EVM，链上有 Web3 域名。
底座是 [core-geth](https://github.com/etclabscore/core-geth)（Ethereum Classic 客户端），
挖矿使用本仓库发布的 fork 版 geth（见 `release/`）。

> **免责声明**：这是社区实验/测试链。代币 NLOC 计划与 NodeLoc 社区能量
> 1:1 等值，但背书与兑换机制尚未落地，**不承诺兑换、不承诺收益**。
> 难度与奖励参数可能调整，不要投入真钱。


## 链参数

| 参数 | 值 |
|---|---|
| 链名 | NodeLoc |
| 代币 | NLOC |
| chainId / networkId | 20261212 |
| 共识 | Ethash PoW，区块奖励 0.02 NLOC/块 |
| RPC | https://rpc.nloc.cc |
| 一键添加网络 | https://nloc.cc/add（在钱包浏览器打开） |
| 域名认领/抢注 | https://nloc.cc/names |
| 区块浏览器 | https://explorer.nloc.cc |
| 代币图标 | https://nloc.cc/icon.png（SVG 版 /icon.svg） |
| 种子节点 enode | `enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303` |
| 域名注册合约 | `0xbbb6ced77842c01a820cc04c698723166ca3889c` |
| 域名解析合约 | `0x10f01e288c4bbb4937b048cdc114df23b720aa8b` |
| 域名解析网关 | `名字.nloc.cc`（.loc）/ `名字_nl.nloc.cc`（.nodeloc） |

添加网络最简单：在钱包（MetaMask/OKX/Trust/TokenPocket 等）内置浏览器打开
一键添加页点按钮。手动添加：网络名 NodeLoc，RPC 填上表地址，
链 ID 20261212，货币符号 NLOC。

## 挖矿

任何人都可以跑节点挖矿，奖励 0.02 NLOC/块直接进你的钱包。

### 准备

> **奖励规则**：区块奖励在**高度 6500** 从 2 降到 0.02 NLOC/块。
> 挖矿**必须使用本仓库发布的 fork 版 geth**（release/），
> 官方 core-geth 的奖励规则不一致，激活后挖出的块会被网络拒绝/分叉。

1. 下载本仓库发布的 fork 版 geth（release/，基于 core-geth 1.12.24-unstable
   commit 4720ac3，仅改奖励规则，补丁见 release/nodeloc-reward.patch）
   （选对应平台的 release 包，解压得到 `geth` 二进制）。
2. 硬件要求：首次挖矿要生成约 1GB 的 Ethash DAG（需几分钟），
   建议至少 2GB 内存、几 GB 磁盘。公网节点请放行 30303 tcp+udp。

### 步骤

```bash
# 1. 用本仓库的 genesis.json 初始化数据目录
geth --datadir ./nodeloc-data init genesis.json

# 2. 建自己的钱包（记好密码，keystore 在 nodeloc-data/keystore/）
geth --datadir ./nodeloc-data account new
# 输出的地址就是你的挖矿收款地址

# 3. 启动并挖矿（地址换成你的，threads 按 CPU 核数调）
geth --datadir ./nodeloc-data \
  --networkid 20261212 --port 30303 --maxpeers 50 \
  --bootnodes "enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303" \
  --mine --miner.threads 1 --miner.etherbase 0x你的地址
```

或者用仓库里的脚本（参数化，地址必填）：

```bash
ETHERBASE=0x你的地址 THREADS=2 ./mine.sh
# 或 ./mine.sh 0x你的地址 2
```

注意事项：

- DAG 生成期间不出块，属正常现象；生成完开始挖矿后，
  可在区块浏览器搜你的地址看奖励到账。
- RPC 不要直接暴露公网；需要的话只绑 127.0.0.1 或套反代限流，
  且只开 eth/net/web3，不要开 personal/miner/admin。
- 只想跑节点不挖矿：去掉 `--mine --miner.*` 即可（`./start-node.sh`）。

## Web3 域名

两个独立命名空间，规则由注册合约 `contracts/NodeLocRegistrar.sol` 执行：

- **`xxx.nodeloc` 身份名**：按 NodeLoc 论坛用户名一对一分配，本人免费认领
  （需管理员签发的 EIP-712 凭证，绑定名字与认领钱包），认领后可转让，永久有效。
  例：论坛用户 alice 认领 `alice.nodeloc`。
- **`xxx.loc` 抢注名**：先到先得，付费注册进社区金库，可转让，
  有效期 365 天可续费。价格按长度：3 字符 1000 / 4 字符 500 / 5+ 字符 100 NLOC。
  与 `.nodeloc` 独立，`alice.loc` 和 `alice.nodeloc` 可以是不同的人。

认领/抢注/转让/续费都在 https://nloc.cc/names 操作（钱包浏览器打开）。

### 域名解析与主页链接

持有域名后，可在域名页给域名设置一条主页链接（http/https 网址，
记录存在独立的解析合约 `contracts/NodeLocResolver.sol`，仅当前持有者可设置，
转让或 `.loc` 过期后旧记录自动失效）。设置后访问
`名字.nloc.cc`（.loc）或 `名字_nl.nloc.cc`（.nodeloc）会跳转到该网址；
未设置时显示域名状态页（持有者、到期时间与设置引导）。
跳转目标由域名持有者自行设置，请自行核对目标网址。

## 目录说明

| 路径 | 内容 |
|---|---|
| `genesis.json` | 创世文件（chainId 20261212，London 前全部 EIP 激活） |
| `mine.sh` / `start-node.sh` | 参数化挖矿/节点启动脚本 |
| `join.md` | 加入说明（链参数 + 挖矿步骤的简版） |
| `contracts/` | 域名注册/解析合约、测试与部署脚本 |
| `gateway/` | 域名解析网关（零依赖 Python，按 Host 查链上记录跳转） |
| `explorer/` | 轻量区块浏览器（零依赖 Python + SQLite 索引） |
| `web/` | 一键添加网络页、域名页、代币图标 |

合约编译注意：链只激活到 London，solc 必须加 `--evm-version paris`，
否则字节码含 PUSH0 会部署失败。细节见 `contracts/README.md`。

## 社区金库

社区金库地址 `0x32348431b942d93Bc05a731881679Fd1854B322a`，种子节点挖矿奖励直接进入金库，用于能量储备、社区激励与开发运维。

### 创世预分配与链上去向

`genesis.json` 的 `alloc` 记录链启动时的分配，不是社区金库的当前地址。
[原预分配地址](https://explorer.nloc.cc/address/0x7705433742bdf1d1c46c50d0060a29e05eb3ebd6)在创世时获配 **1,000,000 NLOC**，在下列交易完成后查到的余额为 **0 NLOC**。
接入现有链请保留原始创世文件；修改预分配会改变创世块哈希。

| 区块 | 链上资金流向 | 实际交易金额 | 交易哈希 |
|---:|---|---:|---|
| 365 | 预分配地址 → 中转地址 `0x74063c4f…ef69aa` | 1,000,727.99997899 NLOC | [`0xddfbd66a…52afc2`](https://explorer.nloc.cc/tx/0xddfbd66a9e8114123d360561f222b10523249401a5f69d225b7ddf0b2852afc2) |
| 4,831 | 中转地址 → `0x758841fa…91434e` | 252,163.49999999 NLOC | [`0xb382576d…5610ed`](https://explorer.nloc.cc/tx/0xb382576d4d25d622efe0ea138319001ece27691faa242f6b118bcb8b385610ed) |
| 5,386 | 中转地址 → 销毁地址 `0x0000…dead` | 500,000 NLOC | [`0xf4177630…9a2caa`](https://explorer.nloc.cc/tx/0xf4177630f8765008ad5c3b0e14c669016d1122f41ea7e5cf62b719062a9a2caa) |
| 5,390 | `0x758841fa…91434e` → 销毁地址 `0x0000…dead` | 252,163.49997479 NLOC | [`0xe4de3949…4196b1`](https://explorer.nloc.cc/tx/0xe4de394918c8fcacd1786b8ae962d3e0bcd82b580ef4b87bf49bb6dc044196b1) |
| 5,987 | 中转地址 → 社区金库 `0x32348431…4b322a` | 256,590 NLOC | [`0x4eca1236…eaec82`](https://explorer.nloc.cc/tx/0x4eca123672059655ca94e153b0ac80b2f3dc355be5970fc9115b6028f7eaec82) |

表中金额按核对时区块浏览器显示的精度列出，最多保留 8 位小数。两笔转入销毁地址的交易合计约 **752,163.49997479 NLOC**。
预分配地址和中转地址也有挖矿及其他收支，所以这些实际转账金额不是创世 100 万 NLOC 的精确拆分。
