# 为 .loc 和 .nodeloc 设置 Web3 主页与 DNS

以 `lezi.loc` 为例，想让主页打开 Web3 内容，同时让服务器有独立地址，推荐把 **Web3 内容放在根域，A 记录放在 `api` 子域**。这样通过网关和 NodeLoc DNS 打开主页时结果一致，`api.lezi.loc` 则直连你的服务器。

本功能需要运营者先启用本版本合约。启用后，普通 V1 域名和 NFT 域名都可以设置解析。原注册合约、解析合约和创世文件不变。

## 在「我的」设置

1. 使用持有域名的钱包打开「我的」，在域名卡片上选「Web3 · DNS · 主域名」。找不到卡片时，用完整域名查询，或打开 `/names?view=mine&name=lezi.loc`。
2. 选择「Web3」，填入已发布的 `ipfs://<CID>/`、`ipns://<名称>/` 或 `ar://<交易 ID>`。检查网关预览。域名服务只保存内容指针，上传、更新和持久保存内容由发布者负责。
3. 按需添加记录，例如主机填 `api`、类型选 A、值填服务器 IPv4、TTL 填 60。点击「保存解析」，核对钱包里的交易。所有数据公开可见，请勿填入密钥或访问令牌。
4. 需要钱包反向解析时，单独点击「设为主域名」并确认。区块浏览器核验当前持有人后，在钱包地址旁显示域名，搜索完整域名可找到持有人。一个钱包只选择一个主域名，随时可取消。

网关方式与整组 DNS 记录在同一笔交易中保存。有人从别处先保存时，旧版本会被拒绝，请重新打开并核对。网关缓存约 15 秒，DNS 服务端缓存最多 30 秒，客户端还会按 TTL 缓存。

## 两种入口

| 网关方式 | 打开 `https://lezi.nloc.cc/` 时的结果 |
| --- | --- |
| Web3 | 链上保留原始 URI。IPFS 和 IPNS 经 `https://dweb.link/`，Arweave 经 `https://arweave.net/` 打开。即使配置了根域 A 也优先使用该 URI。 |
| 跟随 DNS | 从主机 `@` 按顺序选首个可用的公网 A，其次为公网 AAAA，302 到 `http://IPv4/` 或 `http://[IPv6]/`。只读链上地址记录，不追踪 CNAME。 |
| 主页链接 | 使用原 Resolver 保存的 HTTP(S) 链接。没有链接时展示域名状态页。切回此模式后，在普通跳转编辑框修改网址。 |

「跟随 DNS」会改变浏览器地址，网关不会请求目标服务器。目标必须支持通过 IP 访问，依赖域名 Host 的虚拟主机可能显示别的网站。需要 HTTPS 时推荐 Web3 或直接填写可用的 HTTPS 网址。切换模式会替换当前 Web3 指针，原 Resolver 链接仍保留。

**直接使用 NodeLoc DNS** 时，`lezi.loc` 的根域 A、AAAA 或 CNAME 优先。只有未设置这三类根域记录时，根域 A 查询才返回网关 IP。根域只配 TXT 或 MX 不影响该默认值。子域名通过 NodeLoc DNS 解析，网关没有为每个子域分配独立的 HTTPS 入口。普通公共递归 DNS 不会自动识别这两个后缀。

| 记录 | 主机示例 | 值 |
| --- | --- | --- |
| A | `api` | IPv4 地址 |
| AAAA | `api.dev` | IPv6 地址 |
| CNAME | `blog` | 完整域名，例如 `pages.example.org` |
| TXT | `_dnslink` | 1–255 字节文本 |
| MX | `@` | 完整邮件服务器域名，优先级 0–65535 |

每个注册域名最多 24 条记录。用 `@` 表示根域，子域只填相对前缀。TTL 取 30–300 秒，同一主机同类型要一致。同一主机已有 CNAME 时不能再添加其他记录。子域随根域管理，不能单独转让。

## 注册、迁移与有效期

- 新的 `.loc` 可以选「注册为 NFT」。合约在一次交易中按原注册费注册域名并铸造 ERC-721，另需网络手续费，仍须按期续费。
- 已有域名可以保持 V1，也可在「我的」选择[分步迁移](../contracts/domain-nft/README.md)。授权过的钱包会自动重连，进入页面不会自动转移域名。每一步都由持有人确认。
- 通过 NFT 合约续费会同步延长当前有效配置。转让给另一个钱包或解封回 V1 时，原绑定失效，即使 NFT 转回也不会恢复。过期 NFT 无权管理新租期。
- **V1 的限制**。直接在 V1 续费后，要在原到期日前重新保存解析，并取消后重新设置主域名。V1 没有转让计数器，域名转出后旧设置会失效，但原有效期内转回同一钱包时，未被覆盖的设置可能恢复。永久身份名也有这一限制。直接转让前建议清除不再使用的记录和主域名。

## 运营者启用步骤

新版 `NodeLocDomainNFT` 构造时自动创建 `NodeLocZone`。两份合约都未经独立审计。此前不带 `zone()` 的 NFT 合约无法通过本版核验。如果旧部署已有持有人，应保留原管理入口并另行安排迁移，换地址不会搬迁资产。

1. 按[合约说明](../contracts/domain-nft/README.md)编译并检查 `build/deployment.json`，在隔离链测试后再由部署钱包确认。核对链 ID `20261212` 和两份 V1 地址。构建只生成未签名参数。
2. 在 `contracts/domain-nft/` 运行 `npm run configure -- <NFT地址>`，将占位符换成部署结果。它会比对两个合约的运行时代码、关联地址及接口，输出解析合约地址。后续所有配置均填写 **NFT 主合约地址**。
3. 在 `frontend/` 构建前配置 `NEXT_PUBLIC_DOMAIN_NFT_ADDRESS`。Next.js 网关、浏览器服务、Python 网关和 DNS 进程使用相同的 `DOMAIN_NFT_ADDRESS`，指定各自能访问的 `RPC_URL`。浏览器直读 RPC 另用 `NEXT_PUBLIC_RPC_URL`。这些地址都不需要私钥。
4. 保留 `contracts/domain-nft/` 的依赖，在 `frontend/` 运行 `npm ci` 和 `npm run build`，构建会重新核验合约。发布并重启相关服务。Python 网关和 DNS 需要仓库原目录结构中的 `dns/zone_records.py`。只发布旧版静态 HTML 不会提供新的解析编辑器。
5. 分别检查网关响应的 `Location`、NodeLoc DNS 查询结果和区块浏览器域名搜索。需要恢复 V1 模式时，移除上述 NFT 环境变量，重新构建并重启。已铸造的 NFT 仍在链上，应保留可管理它们的入口。

## 本地回归

从仓库根目录开始，使用 Node.js 22.13+ 和 Python 3。保持默认环境配置，测试会创建临时链和临时数据库，无需真实钱包。

```sh
node --test tests/domains.test.js
python3 -m unittest discover -s dns
python3 -m unittest discover -s gateway
python3 -m unittest discover -s explorer
cd contracts/domain-nft
npm ci --ignore-scripts
npm run build
npm test
cd ../../frontend
npm ci
npm test
npm run build
npm run test:integration
npm run test:stack
npm run test:chain
```

`test:stack` 在同一条本地链上核对两个网关、DNS 和区块浏览器。它不会跟随外部 HTTP 跳转或验证内容是否已发布。
