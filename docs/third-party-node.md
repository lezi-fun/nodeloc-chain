# 第三方节点加入指南

欢迎用自己的服务器为 NodeLoc 社区链提供节点服务。这是社区实验链，
**不承诺任何收益**：挖矿奖励是链上规则（高度 28000 起 0.1 NLOC/块），
NLOC 与社区能量的兑换机制尚未落地，不要投入真钱。

bootnode 只是入网引导：任何全节点都可以作 bootnode，不要求是种子节点。
官方 bootnodes 列表（两个都填，任一存活即可入网）：

```
enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303
enode://71379df3f6b8a89f47f7d2f0c232dabaa3e194623e1d0f6c1dc640362a3281bf060ca2f08f8d4623f59fcf0656dd73b2e8e14e6586e3c00b83ea7f0061d311d9@185.116.88.40:30303
```

注意：备用节点所在机房 NAT 未映射 UDP 30303，纯 bootnode 发现可能连不上它；
若种子不可用，直连备用节点同步有两种方式：

- 临时直连（重启失效）：控制台执行 `admin.addPeer("<备用enode>")`。
- 持久直连：把备用 enode 写进 config.toml 的 `[Node.P2P] StaticNodes`，
  启动时加 `--config config.toml`：

```toml
[Node.P2P]
StaticNodes = ["enode://71379df3f6b8a89f47f7d2f0c232dabaa3e194623e1d0f6c1dc640362a3281bf060ca2f08f8d4623f59fcf0656dd73b2e8e14e6586e3c00b83ea7f0061d311d9@185.116.88.40:30303"]
```

不要用 `static-nodes.json`：v0.3.0 所用 Core-Geth 已废弃该文件，
启动时只报 `The static-nodes.json file is deprecated and ignored` 并忽略其内容，
照旧教程放这个文件不会直连任何节点。

备用节点独立引导已实测（2026-12-16）：临时节点关发现、只配上述
StaticNodes 备用 enode，成功连上备用节点并同步到链头。

## 角色一：挖矿/全节点

- 要求：2 核以上、内存 ≥2GB（Ethash DAG 约 1GB）、磁盘 ≥10GB、公网 IP，
  放行 30303 tcp+udp（UDP 不通会导致发现失败，只能靠 static peer）。
- 必须用本仓库 fork 版 geth（`release/`），官方 core-geth 奖励规则不一致会被拒块。
  release binary 需 glibc ≥2.38（Ubuntu 24.04+）；旧系统请按 `release/` 补丁自行编译。
- 启动见 README「挖矿」或 `./mine.sh <你的地址> <线程数>`，bootnodes 默认已含官方两个。
- 安全：RPC 不要暴露公网；需要的话只绑 127.0.0.1 或套反代限流。

## 角色二：公开 RPC

- 全节点同步后，geth HTTP 只绑本机，前置反代（Caddy/nginx）对外提供 HTTPS。
- **只开 `eth,net,web3`**，绝不开 `personal,miner,admin,debug,txpool`。
- 反代层限流（单 IP 速率/并发）、限制请求体大小、只允许 POST；
  `--http.corsdomain` 按需收紧，`--http.vhosts` 填你的域名。
- 建议独立子域名（如 `rpc.example.com`），证书用 Let's Encrypt。

## 角色三：公共 DNS

- 部署仓库 `dns/` 的 nodeloc-dns，指向你自己的全节点 RPC（127.0.0.1:8545）。
- 需要公网 53 tcp+udp；与已有权威 DNS 共存时用 dnsdist 按后缀分流
  （`.loc`/`.nodeloc` 转 nodeloc-dns，其余转发 1.1.1.1/8.8.8.8）。
- 开放解析器有放大/滥用风险：保留限速（默认 50 qps/IP）、拒 ANY、响应截断；
  dnsdist 层 drop AXFR/IXFR，避免权威区被整区拉走。

## 角色四：浏览器/网关镜像

- 部署 `frontend/`（Next.js，Node ≥22.13），环境变量指向你自己的 RPC，
  `DOMAIN_NFT_ADDRESS` 与官方一致（见 frontend/DOMAIN-ZONE.md）。
- indexer 独立进程建自己的索引库；内存建议 web 768MB + indexer 384MB 上限。
- 对外域名自备证书；网关通配符需要通配符证书。

## 提交进官方列表

把你的 enode 和/或 RPC/DNS/浏览器地址通过 PR 提交到本仓库
（改 README 链参数表与 join.md，bootnodes 列表追加你的 enode），
PR 说明里写清：服务器地区、带宽、计划在线时长、联系方式。
维护者会验证连通性与同步高度后合并。节点长期离线会被移出列表。
