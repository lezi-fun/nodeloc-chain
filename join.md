# 加入 NodeLoc 链

NodeLoc 社区链测试网已经跑起来了：Ethash PoW 挖矿 + EVM，
代币 **NLOC**，计划与社区能量 1:1 等值（背书与兑换机制尚未落地，不承诺兑换），
链上有 Web3 域名（`xxx.nodeloc` 按论坛用户名认领、
`xxx.loc` 先到先得抢注，注册合约
`0xbbb6ced77842c01a820cc04c698723166ca3889c`）。

## 链参数

| 参数 | 值 |
|---|---|
| 链名 | NodeLoc |
| 代币 | NLOC |
| chainId / networkId | 20261212 |
| RPC | https://rpc.nloc.cc |
| 一键添加网络 | https://nloc.cc/add（在钱包浏览器打开） |
| 区块浏览器 | https://explorer.nloc.cc |
| 代币图标 | https://nloc.cc/icon.png（SVG 版 /icon.svg） |
| 备用节点 enode | `enode://71379df3f6b8a89f47f7d2f0c232dabaa3e194623e1d0f6c1dc640362a3281bf060ca2f08f8d4623f59fcf0656dd73b2e8e14e6586e3c00b83ea7f0061d311d9@185.116.88.40:30303` |
| 种子节点 enode | `enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303` |
| 区块奖励 | 高度 6500 前 2 NLOC/块，6500 起 0.02 NLOC/块，28000 起 0.1 NLOC/块（须用 fork 版 geth v0.3.0+，LWMA 难度算法高度 55000 激活） |
| 域名注册合约 | `0xbbb6ced77842c01a820cc04c698723166ca3889c` |
| 域名解析合约 | `0x10f01e288c4bbb4937b048cdc114df23b720aa8b` |
| 域名解析网关 | `名字.nloc.cc`（.loc）/ `名字_nl.nloc.cc`（.nodeloc） |
| 域名认领/抢注 | https://nloc.cc/names（在钱包浏览器打开） |

添加网络最简单：在钱包（MetaMask/OKX/Trust 等）内置浏览器打开
https://nloc.cc/add 点一键添加。
手动添加：网络名 NodeLoc，RPC 填上表地址，
链 ID 20261212，货币符号 NLOC。

## Windows 一键挖矿

下载 GitHub Release v0.3.0 的 `NodeLoc-Miner-Windows-v0.3.0.zip`，
完整解压后双击 `start-mining.bat`，填钱包地址即可（自动初始化
genesis、连种子+备用双节点、显示算力/高度/余额，奖励打到你的钱包）。
exe 未签名，SmartScreen 点「更多信息 → 仍要运行」；杀毒误报加白名单。
说明见包内 README.txt。

## 跑自己的节点挖矿

需要本仓库发布的 fork 版 geth（基于 core-geth，奖励规则与网络一致，
见仓库 `release/` 与 GitHub Release v0.3.0），旧版 fork geth 与官方 core-geth 在高度 28000 后会分叉，矿工请提前升级。

```bash
# 1. 用仓库的 genesis.json 初始化
geth --datadir ./nodeloc-data init genesis.json

# 2. 建自己的钱包
geth --datadir ./nodeloc-data account new

# 3. 启动并挖矿（把地址换成你的）
geth --datadir ./nodeloc-data \
  --networkid 20261212 --port 30303 --maxpeers 50 \
  --bootnodes "enode://3c4d2f3594f3c52c22bec2960f2dff26608618effaf1274588971a70e14c9a8f5477b214c0622c26d5ad44b91412bed3d42c378fb7f6d882186ba460179242ea@156.254.7.27:30303,enode://71379df3f6b8a89f47f7d2f0c232dabaa3e194623e1d0f6c1dc640362a3281bf060ca2f08f8d4623f59fcf0656dd73b2e8e14e6586e3c00b83ea7f0061d311d9@185.116.88.40:30303" \
  --mine --miner.threads 1 --miner.etherbase 0x你的地址
```

注意：首次挖矿要生成约 1GB 的 Ethash DAG，需几分钟和约 2GB 内存。
公网节点请放行 30303 tcp+udp。RPC 不要直接暴露公网，
需要的话只绑 127.0.0.1 或套反代限流。

## 说明

社区实验链：难度与奖励参数可能调整，NLOC 暂无价值，不要投入真钱。
域名认领/抢注在 https://nloc.cc/names 操作。
