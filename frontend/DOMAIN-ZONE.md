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

## 配置 DNS 记录

### 常见用法

| 记录 | 主机示例 | 值 |
| --- | --- | --- |
| A | `api` | IPv4 地址 |
| AAAA | `api.dev` | IPv6 地址 |
| CNAME | `blog` | 完整域名，例如 `pages.example.org` |
| TXT | `_dnslink` | `dnslink=/ipfs/<CID>`，请换成实际发布的内容标识符 |
| MX | `@` | 完整邮件服务器域名，优先级 0–65535 |
| SRV | `_chat._tcp` | `10 5 443 api.lezi.loc`，依次填写优先级、权重、端口、目标 |
| HTTPS | `@` | `1 . alpn="h2,h3" port=443`，只发布服务参数，不会签发证书 |
| CAA | `@` | `0 issue "letsencrypt.org"` |
| DNAME | `old` | `new.lezi.loc`，将 `api.old.lezi.loc` 映射到 `api.new.lezi.loc`，保留 `old.lezi.loc` 本身 |

### 支持的类型

编辑器为以下 54 种类型提供常规输入格式、示例和回读。多字段值用空格分隔，含空格或空字符串的字段用双引号。记录目标按完整域名处理，末尾的点可省略。主机一栏填相对前缀或根域 `@`。

| 分类 | 类型 |
| --- | --- |
| 常用 | A、AAAA、CNAME、TXT、MX、NS、SRV、CAA、PTR |
| 网站与服务 | HTTPS、SVCB、URI、NAPTR、DNAME、SOA |
| 安全与密钥 | TLSA、SSHFP、SMIMEA、DS、DNSKEY、CDS、CDNSKEY、CERT、OPENPGPKEY、DHCID、NSEC3PARAM、ZONEMD |
| 邮件与主机 | SPF、RP、HINFO、AFSDB、KX、RT、PX、MINFO、MB、MG、MR、MD、MF |
| 网络与标识 | EUI48、EUI64、L32、L64、NID、LP、X25、ISDN、GPOS、NSAP-PTR、TALINK、KEY、DLV、TA |

另有 40 个按名称列出的原始 RDATA 选项，包括 LOC、RRSIG、NSEC、NSEC3、IPSECKEY 和 WALLET。选择后会自动填入编号。高级用户还可以选择「自定义 TYPE」，按 [IANA 类型表](https://www.iana.org/assignments/dns-parameters/)填入其他或私有类型编号，使用十六进制原始 RDATA 或 [RFC 3597](https://www.rfc-editor.org/rfc/rfc3597.html) 文本。例如类型 `65401` 的四字节数据可以写成 `deadbeef` 或 `\# 4 deadbeef`。只填记录值，不能包含报文头、TTL、RDLENGTH 或压缩指针。原始模式无法核验所有专用格式，需自行确认数据语义。保留编号及控制或查询类型 0、41、128、249–255、65535 不能发布。

### 容量与解析规则

- 每个注册域名最多 24 条记录。单条链上数据最多 2,048 字节，合计最多 12,288 字节。记录越长，写入所需 Gas 越多。TTL 为 30–300 秒，同一主机同类型的 TTL 应一致。
- `*` 和 `*.dev` 用于泛解析。已有名称优先。例如 `blog` 已有 TXT 时，查询它的 A 不会回退到 `*`。如果 `api.dev` 已存在，`dev` 也算已有名称，`other.dev` 需要 `*.dev` 才会命中泛解析。子域随根域管理，不能单独转让。
- TXT 自动分为不超过 255 字节的字符串，仍只占一条记录。SPF、DKIM、DMARC 请按原文填写 TXT，无需逐段加引号。拒收邮件可使用一条优先级为 0、目标为 `.` 的 MX。
- 同一主机的 CNAME 独占该名称。DNAME 只映射下级域名。SOA 只允许一条且只能设在根域。NS 和 SOA 可查询，不会把解析服务转交其他服务器。PTR 只在 NodeLoc 命名空间回答，不会修改公网 IP 的反向解析。
- DNSSEC 相关记录用于发布已有数据，服务不自动签名、建立信任链或执行 DNSSEC 验证。配置邮件记录也不会使公共互联网自动识别 `.loc`。
- [HTTPS / SVCB](https://www.rfc-editor.org/rfc/rfc9460.html) 支持 mandatory、alpn、no-default-alpn、port、ipv4hint、ech、ipv6hint、dohpath、ohttp。其他参数可按 `keyNNNN=0x十六进制` 填写。HTTPS 记录和网关跳转分别配置。

## 注册、迁移与有效期

- 新的 `.loc` 点击「抢注」即自动注册为 NFT。合约在一次交易中按原注册费注册域名并铸造 ERC-721，另需网络手续费，仍须按期续费。
- 注册或迁移铸造成功后，页面会通过 EIP-747 `wallet_watchAsset`（ERC721）请求钱包自动添加该 NFT；「我的域名」的 NFT 卡片也有「添加到钱包」按钮。不支持的钱包需在 NFT 页手动添加合约地址和 Token ID。单个 NFT 的图片来自合约 `tokenURI`；集合图标由钱包自身的索引器决定，合约未实现 `contractURI`，钱包未收录本链时集合图标可能为空，不影响 NFT 本身。
- 已有域名可以保持 V1，也可在「我的」选择[分步迁移](../contracts/domain-nft/README.md)。授权过的钱包会自动重连，进入页面不会自动转移域名。每一步都由持有人确认。
- 通过 NFT 合约续费会同步延长当前有效配置。转让给另一个钱包时，原绑定失效，即使 NFT 转回也不会恢复。过期 NFT 无权管理新租期。
- **V1 的限制**。直接在 V1 续费后，要在原到期日前重新保存解析，并取消后重新设置主域名。V1 没有转让计数器，域名转出后旧设置会失效，但原有效期内转回同一钱包时，未被覆盖的设置可能恢复。永久身份名也有这一限制。直接转让前建议清除不再使用的记录和主域名。

## 运营者启用步骤

新版 `NodeLocDomainNFT` 构造时自动创建 `NodeLocZone`。如已部署只支持五种记录的早期版本，必须使用本版本合约才能写入扩展类型，已有链上配置不会自动迁移。两份合约都未经独立审计。此前不带 `zone()` 的 NFT 合约无法通过本版核验。如果旧部署已有持有人，应保留原管理入口并另行安排迁移，换地址不会搬迁资产。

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
