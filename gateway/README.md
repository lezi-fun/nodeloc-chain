# NodeLoc 域名解析网关

零依赖 Python（仅标准库）小服务，把链上域名映射成可访问的网页地址：

- `alice_nl.nloc.cc` → 解析 `alice.nodeloc`（身份名，下划线区分）
- `alice.nloc.cc` → 解析 `alice.loc`（抢注名）
- 兼容旧形式 `alice.nodeloc.lezi.chat` / `alice.loc.lezi.chat`；根域与 www 显示说明页

默认查注册合约得到持有者，再查 Resolver 合约的主页链接记录
（`getRecord(uint8, string)`，0 = `.nodeloc`、1 = `.loc`；仅当记录
设置者仍为当前持有者时才返回）。有有效链接则 302 跳转（正文注明
目标由域名主人设置）；已注册但没设置链接、未认领、未注册、已过期
则返回中文状态页并引导到域名管理页。链接只接受 http/https，
`javascript:`、`data:`、带账号密码、含控制字符/空格/反斜杠或非
ASCII 的记录会被忽略（中文域名请用 punycode，路径请百分号编码）。
查询结果有约 15 秒内存缓存，防刷 RPC；`GET /healthz` 为健康检查。

## 运行

```bash
python3 gateway.py
# 或指定参数：
RPC_URL=http://127.0.0.1:8545 RESOLVER_ADDRESS=0x... python3 gateway.py
```

本地测试（用 `.localhost` 后缀或伪造 Host 头）：

```bash
curl -H 'Host: alice.nloc.cc' http://127.0.0.1:18081/
curl -H 'Host: alice.nodeloc.localhost' http://127.0.0.1:18081/
curl http://127.0.0.1:18081/healthz
```

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `RPC_URL` | `http://127.0.0.1:8545` | 节点 JSON-RPC 地址，建议本机节点 |
| `REGISTRAR_ADDRESS` | 现行注册合约 | 注册合约地址 |
| `RESOLVER_ADDRESS` | 见下文 | Resolver 合约地址，显式留空只显示状态页 |
| `DOMAIN_NFT_ADDRESS` | 空 | 已核验的新版 NodeLocDomainNFT 主合约地址，用于识别持有人和读取链上解析 |
| `BIND` / `PORT` | `127.0.0.1` / `18081` | 监听地址与端口 |
| `NAMES_URL` | `https://nloc.cc/names` | 状态页引导去的域名管理页 |
| `EXPLORER_URL` | `https://explorer2.nloc.cc` | 持有者地址链接的区块浏览器 |

## systemd 示例

```ini
[Unit]
Description=NodeLoc domain gateway
After=network.target

[Service]
User=nodeloc
WorkingDirectory=/opt/nodeloc-gateway
ExecStart=/usr/bin/python3 /opt/nodeloc-gateway/gateway.py
Environment=RPC_URL=http://127.0.0.1:8545
Environment=RESOLVER_ADDRESS=0x10f01e288c4bbb4937b048cdc114df23b720aa8b
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

默认使用 `contracts/deployment-resolver.json` 中的注册和解析合约。自定义注册合约需要显式配置配套的解析合约。设置 `RESOLVER_ADDRESS=` 可关闭跳转。升级时请检查旧服务配置是否仍指定了空值或全零占位地址。

只在服务端缓存查询结果约 15 秒。状态页携带完整域名返回管理页，便于直接设置对应后缀的跳转。默认 V1 模式下由域名页将 Web3 链接转换为 HTTPS 地址后上链。

启用[链上解析](../frontend/DOMAIN-ZONE.md)时，`DOMAIN_NFT_ADDRESS` 与管理页使用同一主合约地址。保留相对于 `gateway.py` 的 `../dns/zone_records.py`。启动时检查 V1 合约和 `zone()` 的关联，配置不匹配则退出。网关通过 `inspect` 查询持有人，将原始 IPFS、IPNS 或 Arweave 指针转为 HTTPS 地址。选择「跟随 DNS」时只跳转至根域的公网 IP，不代理请求。没有设置上述方式时仍读取原 Resolver。

## Caddy 通配符示例

DNS 先加通配符记录 `*.nloc.cc`（及根域、www）
指向服务器。通配符证书必须走 DNS-01 挑战（需要对应 DNS 服务商的
Caddy 插件），示例：

```caddyfile
nloc.cc, www.nloc.cc, *.nloc.cc {
	tls {
		dns <dns-provider> <api-token>
	}
	reverse_proxy 127.0.0.1:18081
}
```

`reverse_proxy` 默认透传原始 `Host` 头，网关靠它区分域名，
不要改写 Host。
