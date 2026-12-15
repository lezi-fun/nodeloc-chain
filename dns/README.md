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
  已注册缓存 300 秒、未注册缓存 30 秒。
- 其他域名：转发 1.1.1.1 / 8.8.8.8 并行竞速取先回的
  （种子机实测中位延迟约 5ms / 9ms），结果缓存
  （尊重 TTL，封顶 300 秒），过期后 600 秒内先返回旧值
  后台刷新（stale-while-revalidate）。
- 防滥用：每源 IP 限速 50 查询/秒、拒绝 ANY 查询、UDP 响应
  截断 512 字节引导 TCP、响应大小与并发上限、本地后缀
  （.local/.lan/.onion 等）不转发。日志只记周期统计，
  不记查询内容。
