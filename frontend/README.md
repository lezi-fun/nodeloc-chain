# NodeLoc 官网、域名与区块浏览器

Next.js 16.5.1、React 19.3.1。页面使用 React 组件，沿用原站的 SVG、CSS、布局和 URL。官网、添加网络和域名管理使用 App Router。区块浏览器与网关使用 Pages Router 的服务端渲染，以保留原来的 HTTP 状态码、搜索重定向和 JSON 接口。默认部署只需要 Node.js、可持久化的本地磁盘和一个可访问的 NodeLoc RPC。

## 本地启动

推荐 Node.js 24，最低版本 22.13。以下命令从仓库根目录开始。

```sh
cd frontend
npm ci
npm run dev
```

打开 [首页](http://localhost:3000/)、[添加网络](http://localhost:3000/add)、[域名查询](http://localhost:3000/names?name=lezi.loc)、[我的域名](http://localhost:3000/names?view=mine) 或 [区块浏览器](http://localhost:3000/explorer)。默认导航仍指向原站域名。如需让官网和浏览器在本地相互跳转，启动前将 `.env.example` 复制为 `.env.local`。首页「访问」仍会打开对应的公开网关，「查询 / 管理」留在本地。

浏览器默认读取独立的 `frontend/data/explorer.db`。没有索引时，页面显示空列表。要连续同步区块，在另一个终端运行以下命令，确保本机 8545 端口运行的是 NodeLoc 节点，或把 `RPC_URL` 指向你的节点。

```sh
cd frontend
npm run indexer
```

前端和索引进程会读取 `.env.local`。两个进程应使用相同的 `DB_PATH` 和 `RPC_URL`。索引器校验链 ID、父哈希和交易回执，支持断点续传和重组。RPC 落后时会等待节点追上。服务端失去 RPC 连接时仍可展示已索引的区块与交易，网关返回 502。

## 对应网址

| 功能 | 路径或主机 |
| --- | --- |
| 主页、添加网络、域名 | `/`、`/add`、`/names`，兼容原来的三个 HTML 文件名 |
| 个人管理、指定域名 | `/names?view=mine`、`/names?view=mine&name=lezi.loc` |
| 浏览器概览 | `explorer.nloc.cc/`，本地可用 `/explorer` 或 `explorer.localhost:3000/` |
| 列表与详情 | `/blocks`、`/block/高度或哈希`、`/txs`、`/tx/哈希`、`/address/地址` |
| 搜索与接口 | `/search?q=...`、`/api/status`、`/api/overview`、`/healthz` |
| 域名网关 | `lezi.nloc.cc` 解析 `lezi.loc`，`lezi_nl.nloc.cc` 解析 `lezi.nodeloc` |
| 兼容入口 | `lezi.loc.lezi.chat`、`lezi.nodeloc.lezi.chat` 和已配置 DNS 的直连域名 |

概览每 15 秒按需更新。原版 `/api/overview` 继续返回 HTML 片段，React 用 `?format=data` 获取结构化数据。网关按 Host 查链，记录最多缓存 15 秒，跳转使用 302。下面的命令可以在本地检查网关响应，不会跟随跳转。

```sh
curl --head -H 'Host: lezi.nloc.cc' http://127.0.0.1:3000/
```

## 生产环境与切换

在 `frontend/` 中运行。不要把本地导航示例中的 localhost 链接带入生产构建。

生产站（nloc.cc）的 NFT 合约已部署，**每台生产源站构建时必须带 `NEXT_PUBLIC_DOMAIN_NFT_ADDRESS`**。把它持久化写在各源站的 `frontend/.env.production`（已被 `.gitignore` 忽略，不要提交该文件）：

```sh
echo 'NEXT_PUBLIC_DOMAIN_NFT_ADDRESS=0x11e131876006C63b44a2869dfAF7C482b4ce61C9' > .env.production
npm ci
npm run build
grep -ri 11e131876006c63b44a2869dfaf7c482b4ce61c9 .next/static   # 必须有命中
npm start -- -H 127.0.0.1 -p 3000
```

`NEXT_PUBLIC_*` 在构建时写入静态 JS，只在运行时设置 `DOMAIN_NFT_ADDRESS`（如 systemd 环境变量）不会启用浏览器端的 NFT 迁移：前端包里的 NFT 地址为空，迁移入口被隐藏，页面显示「NFT 迁移尚未启用」。同步/部署前端时不要删除或覆盖源站的 `.env.production`。

- 反向代理将官网、浏览器和网关请求连同原始 `Host` 转发到该服务，包括静态资源和 API。保留 `rpc.nloc.cc` 的独立节点上游。通配符 DNS 和 HTTPS 证书由原有代理管理。
- 试运行可以直接使用默认独立数据库。复用原 Python 浏览器索引时，先备份数据库并保留 WAL 中的已提交数据。可用 SQLite 的备份功能复制至单独目录，再将两个进程的 `DB_PATH` 指向该副本。每个数据库只启动一个索引器。原 Python 服务仍在写同一库时，无需启动 Node 索引器。
- 在切换代理前对比新旧 `/api/status` 的高度和交易数，并抽查区块、交易、地址与网关。原来的 [web](../web)、[explorer](../explorer)、[gateway](../gateway) 保留，可以单独切换或回退。此项目不修改 DNS、创世文件、钱包或链上合约。
- `src/app`、`src/pages` 为路由入口，`src/explorer` 为浏览器组件，`src/server` 处理 RPC、SQLite 与网关，`scripts/indexer.js` 是独立写入进程。样式和图标位于 `public/`。

### 配置

| 变量 | 用途与默认值 |
| --- | --- |
| `RPC_URL` | 服务端、索引器和网关的节点，默认 `http://127.0.0.1:8545` |
| `DB_PATH` | SQLite 文件，默认 `./data/explorer.db`，生产环境建议设置持久化绝对路径 |
| `SITE_ROLE` | 留空按 Host 分流，也可为专用实例指定 `explorer` 或 `gateway` |
| `NEXT_PUBLIC_RPC_URL` | 域名页面读取用的公开 RPC，默认 `https://rpc.nloc.cc` |
| `NEXT_PUBLIC_SITE_URL`、`NEXT_PUBLIC_EXPLORER_URL` | 官网与浏览器链接，默认分别为 `https://nloc.cc`、`https://explorer.nloc.cc`，不带结尾斜杠 |
| `NAMES_URL`、`EXPLORER_URL` | 网关的管理页和浏览器链接，默认 `https://nloc.cc/names`、`https://explorer.nloc.cc` |
| `NEXT_PUBLIC_REGISTRAR_ADDRESS`、`NEXT_PUBLIC_RESOLVER_ADDRESS` | 默认使用仓库已部署的 V1 注册和解析合约 |
| `NEXT_PUBLIC_DOMAIN_NFT_ADDRESS` | 本地可选、默认关闭；生产站已部署 NFT，构建时必须设置（见上），否则迁移入口隐藏并显示「尚未启用」 |
| `REGISTRAR_ADDRESS`、`RESOLVER_ADDRESS`、`DOMAIN_NFT_ADDRESS` | 网关兼容的服务端配置。未覆盖时沿用前端合约配置，单独更换注册合约时请同时指定对应解析合约 |
| `NODELOC_CLIENT_ID`、`NODELOC_CLIENT_SECRET` | NodeLoc OAuth 应用凭证（服务端运行时配置，勿提交）。管理员登录回调为 `https://nloc.cc/api/auth/nodeloc/callback` |
| `NODELOC_ADMIN_USERNAMES` | 管理员白名单论坛用户名，逗号分隔；OAuth 回调时绑定授权，名单外拒绝 |

`NEXT_PUBLIC_*` 在构建时写入公开的客户端代码，修改后需重新构建。不要填写私钥、助记词或私有令牌。钱包添加网络使用原站公布的网络参数。

### 可选的链上解析与 NFT 迁移

[Web3 主页与 DNS 指南](DOMAIN-ZONE.md)包含抢注自动铸造 NFT、配置子域名、设置钱包主域名、两种网关的行为和启用步骤。新功能需要带 `zone()` 的新版 NFT 合约。解析服务会同时支持普通 V1 域名和 NFT 域名。

未配置 NFT 时，V1 注册、续费、转让和编辑跳转均可使用。需要启用时，先阅读[合约说明](../contracts/domain-nft/README.md)，在仓库根目录运行 `npm ci --prefix contracts/domain-nft --ignore-scripts`。为前端设置核验过的 `NEXT_PUBLIC_DOMAIN_NFT_ADDRESS`，网关使用同一地址。在 `frontend/` 运行 `npm run build` 时会调用仓库的只读核验，检查链 ID、完整运行时代码、注册和解析合约绑定及接口。核验使用 `RPC_URL`，未提供时使用公开 RPC。核验失败会中止构建。

已授权的钱包可以恢复连接，主动断开会暂停恢复。启用 NFT 后，进入「我的」检测到旧域名时会先征询意愿。用户可暂不迁移、继续之前的步骤或在铸造前取回已转入的域名。每笔操作都要单独确认。打开页面不会发送交易。

## 回归测试

使用默认的公开链接和合约配置，在 `frontend/` 执行。测试数据来自临时 SQLite、模拟 RPC 和本地 Ganache，均不需要真实钱包。

```sh
npm test
npm run build
npm run test:integration
npm ci --prefix ../contracts/domain-nft --ignore-scripts
npm run test:stack
npm run test:chain
```

`test:stack` 还需要 Python 3，在同一条临时链上核对 Next.js、Python 网关、DNS 和域名搜索。集成测试启动临时生产服务，检查原版样式、SVG 路径、主要控件、主机分流、分页、搜索、费用精度和离线状态。链上流程测试会在内存中部署仓库内的合约，模拟连接钱包、注册、编辑、取消与继续迁移、铸造、转让和断开。
