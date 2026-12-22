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
| 共识 | Ethash PoW，区块奖励 0.1 NLOC/块（高度 28000 起；此前 0.02） |
| RPC | https://rpc.nloc.cc |
| 一键添加网络 | https://nloc.cc/add（在钱包浏览器打开） |
| 域名认领/抢注 | https://nloc.cc/names |
| 区块浏览器 | https://explorer.nloc.cc |
| 代币图标 | https://nloc.cc/icon.png（SVG 版 /icon.svg） |
| 备用节点 enode | `enode://71379df3f6b8a89f47f7d2f0c232dabaa3e194623e1d0f6c1dc640362a3281bf060ca2f08f8d4623f59fcf0656dd73b2e8e14e6586e3c00b83ea7f0061d311d9@185.116.88.40:30303` |
| 种子节点 enode | `enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303` |
| 域名注册合约 | `0xbbb6ced77842c01a820cc04c698723166ca3889c` |
| 域名解析合约 | `0x10f01e288c4bbb4937b048cdc114df23b720aa8b` |
| 域名解析网关 | `名字.nloc.cc`（.loc）/ `名字_nl.nloc.cc`（.nodeloc） |
| 公共 DNS 服务器 | `156.254.7.27`、`185.116.88.40`（见下「公共 DNS」） |

添加网络最简单：在钱包（MetaMask/OKX/Trust/TokenPocket 等）内置浏览器打开
一键添加页点按钮。手动添加：网络名 NodeLoc，RPC 填上表地址，
链 ID 20261212，货币符号 NLOC。

## 挖矿

任何人都可以跑节点挖矿，奖励 0.1 NLOC/块直接进你的钱包（高度 28000 起）。

**Windows 用户**：下载 GitHub Release v0.3.1 的
`NodeLoc-Miner-Windows-v0.3.1.zip`，解压后双击 `start-mining.bat`，
填钱包地址即可挖矿（自动初始化、连双节点、显示算力/高度/余额）。
exe 未做代码签名，SmartScreen 拦截时点「更多信息 → 仍要运行」，
杀毒误报请把文件夹加白名单，细节见包内 README.txt。

### 准备

> **奖励规则**：区块奖励高度 6500 前 2 NLOC/块，6500 起 0.02 NLOC/块，
> **高度 28000 起涨到 0.1 NLOC/块**。挖矿**必须使用本仓库发布的 fork 版 geth**
> （release/，v0.3.1 含 LWMA 难度算法，高度 55000 激活；28000 起奖励 0.1）；旧版 fork geth 和官方 core-geth
> 在高度 28000 后挖出的块会被网络拒绝/分叉，矿工请提前升级。

1. 下载本仓库发布的 fork 版 geth（release/，基于 core-geth 1.12.24-unstable
   commit 4720ac3，奖励和 LWMA 的完整源码补丁见 [release/](release/README.md)）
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
  --bootnodes "enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303,enode://71379df3f6b8a89f47f7d2f0c232dabaa3e194623e1d0f6c1dc640362a3281bf060ca2f08f8d4623f59fcf0656dd73b2e8e14e6586e3c00b83ea7f0061d311d9@185.116.88.40:30303" \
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
  （在域名页连接钱包后用 NodeLoc 登录自助认领，后端签发 EIP-712 凭证绑定名字与认领钱包；也兼容管理员凭证粘贴认领），认领后可转让，永久有效。
  例：论坛用户 alice 认领 `alice.nodeloc`。
- **`xxx.loc` 抢注名**：先到先得，付费注册进社区金库，可转让，
  有效期 365 天可续费。价格按长度：3 字符 1000 / 4 字符 500 / 5+ 字符 100 NLOC。
  与 `.nodeloc` 独立，`alice.loc` 和 `alice.nodeloc` 可以是不同的人。

认领/抢注/转让/续费都在 https://nloc.cc/names 操作（钱包浏览器打开）。

### 域名解析与主页链接

首页输入 `lezi.loc` 或 `lezi`，回车打开 `https://lezi.nloc.cc/`。输入 `lezi.nodeloc` 则访问 `https://lezi_nl.nloc.cc/`。选择「查询 / 管理」可直接打开对应后缀的编辑页。

导航栏「我的」对应 `/names?view=mine`。页面优先恢复已授权的钱包，手动断开后会暂停自动连接。点域名卡片上的「管理 · 设置跳转」可以编辑或清除链接、转让域名或给 `.loc` 续费。节点限制历史日志时，可以直接输入完整域名查询。购买成功后自动打开编辑框。

编辑框也支持 `ipfs://`、`ipns://`、`ar://`。页面会预览 HTTPS 网关地址。V1 模式保存转换后的网址，启用新版解析后可直接将原始 Web3 地址写入链上。不要填写带密钥或访问令牌的链接。

可选的 [ERC-721 域名迁移](contracts/domain-nft/README.md) 默认关闭。启用后，打开「我的」检测到旧域名时会询问持有者是否迁移。选择「暂不迁移」可继续用原合约管理。

持有域名后，可在域名页给域名设置一条主页链接（http/https 网址，
记录存在独立的解析合约 `contracts/NodeLocResolver.sol`，仅当前持有者可设置，
转让或 `.loc` 过期后旧记录自动失效）。设置后访问
`名字.nloc.cc`（.loc）或 `名字_nl.nloc.cc`（.nodeloc）会跳转到该网址；
未设置时显示域名状态页（持有者、到期时间与设置引导）。
跳转目标由域名持有者自行设置，请自行核对目标网址。

### Web3 主页、子域名和钱包主域名

启用[链上解析](frontend/DOMAIN-ZONE.md)后，在「我的」选择「Web3 · DNS · 主域名」。可以为 `lezi.loc` 设置 IPFS、IPNS 或 Arweave 主页，为 `api.lezi.loc` 配置 A 记录，并在区块浏览器显示钱包主域名。旧域名也可使用，无需先迁移成 NFT。

DNS 管理支持 54 种常规输入格式、40 种按名称选择的原始记录和自定义 TYPE。可设置 `*.lezi.loc` 泛解析、SRV、CAA、HTTPS、长 TXT 等，详见[记录类型和示例](frontend/DOMAIN-ZONE.md#配置-dns-记录)。

网关按所选方式跳转。选择「Web3」时优先打开链上内容，选择「跟随 DNS」时跳转到根域公网 IP。直接使用 NodeLoc DNS 时，根域地址记录优先于网关。

### 公共 DNS

我们提供两台公共 DNS 服务器，地址 **`156.254.7.27`** 和 **`185.116.88.40`**，可互为备用。
把设备或路由器的 DNS 改成这个地址后：

- `名字.loc` / `名字.nodeloc` 按链上注册记录解析，
  浏览器直接打开 `http://名字.loc` 即可（未注册返回 NXDOMAIN）
- 普通域名正常转发解析，可作为唯一 DNS 使用

注意：`.loc` / `.nodeloc` 不是 ICANN 后缀，公共 CA 不签发证书，
直达访问只能用 HTTP；需要 HTTPS 请用网关形式
`名字.nloc.cc` / `名字_nl.nloc.cc`。
DNS 服务端源码在 `dns/`，可自行部署。

## 目录说明

| 路径 | 内容 |
|---|---|
| `genesis.json` | 创世文件（chainId 20261212，London 前全部 EIP 激活） |
| `mine.sh` / `start-node.sh` | 参数化挖矿/节点启动脚本 |
| `join.md` | 加入说明（链参数 + 挖矿步骤的简版） |
| `contracts/` | 域名注册/解析合约、测试与部署脚本 |
| [`frontend/`](frontend/README.md) | Next.js 16 + React 19 版官网、域名管理、浏览器和网关，含独立索引器 |
| `gateway/` | 域名解析网关（零依赖 Python，按 Host 查链上记录跳转） |
| `explorer/` | 轻量区块浏览器（零依赖 Python + SQLite 索引） |
| `web/` | 一键添加网络页、域名页、代币图标 |
| `dns/` | 公共 DNS 服务器（.loc/.nodeloc 链上解析 + 普通域名转发） |

合约编译注意：链只激活到 London，solc 必须加 `--evm-version paris`，
否则字节码含 PUSH0 会部署失败。细节见 `contracts/README.md`。

## 社区金库

社区金库地址 `0x32348431b942d93Bc05a731881679Fd1854B322a`，种子节点挖矿奖励直接进入金库，用于能量储备、社区激励与开发运维。
