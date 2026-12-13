# NodeLoc DNS 服务器

让设备能直接解析链上域名：浏览器里打 `furry.loc` / `alice.nodeloc`
就能打开（HTTP）。

## 用法

把设备的 DNS 服务器设置为：

```
156.254.7.27
```

然后访问 `http://<名字>.loc` 或 `http://<名字>.nodeloc`，
已注册/已认领的域名会打开状态页，设置了主页链接的会自动跳转。

## 重要限制

- **不能当唯一 DNS 用**：本服务器只回答 `.loc` / `.nodeloc`，
  其他域名一律 REFUSED。把设备 DNS 只设成它，普通网站会全部
  解析失败。适合的用法：路由器/本地 DNS 转发规则把 `.loc`、
  `.nodeloc` 后缀转发到本服务器，其余走正常 DNS；或临时改
  DNS 体验一下再改回来。
- **只有 HTTP，没有 HTTPS**：`.loc` / `.nodeloc` 不是 ICANN
  后缀，拿不到公共 CA 的证书，浏览器打 https 会报证书错误。
  需要 HTTPS 的正式入口是网关形式：`alice.nloc.cc`
  （alice.loc）/ `alice_nl.nloc.cc`（alice.nodeloc）。
- 未注册/已过期的域名返回 NXDOMAIN。

## 实现

零依赖 Python（`nodeloc_dns.py`），UDP+TCP 53。查询时查链上
注册合约（resolveLoc/locExpiry / resolveIdentity），60 秒缓存，
每源 IP 限速，不做递归解析（防开放解析器放大攻击）。
