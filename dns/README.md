# NodeLoc DNS 服务器

让设备能直接解析链上域名：浏览器里打 `furry.loc` / `alice.nodeloc`
就能打开（HTTP）。普通域名会转发到公共 DNS，所以可以当设备
的唯一 DNS 用。

## 用法

把设备的 DNS 服务器设置为：

```
156.254.7.27
```

然后访问 `http://<名字>.loc` 或 `http://<名字>.nodeloc`，
已注册/已认领的域名会打开状态页，设置了主页链接的会自动跳转。
普通网站（example.com 等）照常解析，不受影响。

## 可选的链上 DNS

将 `nodeloc_dns.py` 和 `zone_records.py` 放在同一目录。按[部署指南](../frontend/DOMAIN-ZONE.md)核验合约，设置 `DOMAIN_NFT_ADDRESS` 为 NFT 主合约地址，并配置 `RPC_URL` 后重启。启动时会校验链 ID、原注册合约和解析合约的关联。

支持子域名、泛解析、DNAME 重写、长 TXT、常见资源记录和自定义数字类型。新增类型以无压缩 RDATA 保存，详情见[类型表与限制](../frontend/DOMAIN-ZONE.md#支持的类型)。服务端缓存最多 30 秒，记录 TTL 还会受租期限制。根域没有 A、AAAA 或 CNAME 时，A 查询默认返回 `GATEWAY_IP`。未配置主合约时沿用原有的根域解析。

域名配置按所有者地址和租期生效。允许查询 NS、SOA 和 DNSSEC 数据，不提供外部 NS 委派、区域传送、自动签名或信任链验证。

## 重要限制

- **只有 HTTP，没有 HTTPS**：`.loc` / `.nodeloc` 不是 ICANN
  后缀，拿不到公共 CA 的证书，浏览器打 https 会报证书错误。
  需要 HTTPS 的正式入口是网关形式：`alice.nloc.cc`
  （alice.loc）/ `alice_nl.nloc.cc`（alice.nodeloc）。
- 未注册/已过期的 `.loc` / `.nodeloc` 域名返回 NXDOMAIN。
- 这是社区实验服务，无可用性保证；解析结果经公共 DNS 转发，
  请勿把重要业务的唯一解析押在它上面。

## 实现

零依赖 Python（`nodeloc_dns.py`），UDP+TCP 53。

- `.loc` / `.nodeloc`：查链上注册合约
  （resolveLoc/locExpiry 并行查询 / resolveIdentity），
  默认 V1 模式下已注册缓存 300 秒、未注册缓存 30 秒。
- 其他域名：转发 1.1.1.1 / 8.8.8.8 并行竞速取先回的
  （种子机实测中位延迟约 5ms / 9ms），结果缓存
  （尊重 TTL，封顶 300 秒），过期后 600 秒内先返回旧值
  后台刷新（stale-while-revalidate）。
- 防滥用：每源 IP 限速 50 查询/秒、拒绝 ANY 查询、UDP 响应
  截断 512 字节引导 TCP、响应大小与并发上限、本地后缀
  （.local/.lan/.onion 等）不转发。日志只记周期统计，
  不记查询内容。

## 冗余节点（2026-12-16 上线）

除种子 charlie（156.254.7.27）外，备用节点（备用节点，185.116.88.40）
也可作设备 DNS，行为一致：

```
185.116.88.40
```

备用节点 上 dnsdist 占公网 + Tailscale 53 分流：`feok.uk` →
PowerDNS 权威（127.0.0.1:5300，DNSSEC 在线签名不变）；
`.loc` / `.nodeloc` 与其他域名 → 本机 nodeloc-dns
（127.0.0.1:5353，查本机 geth 127.0.0.1:8545，其他域名转发
1.1.1.1 / 8.8.8.8）。与种子差别：种子其他域名经 pdns-recursor
（5354）转发，备用节点 直接由 nodeloc-dns 转发。dnsdist 层 drop
AXFR/IXFR（pdns 的 allow-axfr-ips 只信 127.0.0.0/8，经 dnsdist
转发后源地址会变成 127.0.0.1，必须在边缘拦）。

链数据备份见仓库根目录 BACKUP.md。
