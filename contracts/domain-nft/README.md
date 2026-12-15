# NodeLoc 域名 NFT（可选）

这是一个实验性的 ERC-721 封装合约，尚未经过独立审计。原有注册、解析合约与创世文件都无需替换。新版合约会同时创建 `NodeLocZone`，提供链上 DNS、Web3 内容指针和主域名。在[新版前端](../../frontend/DOMAIN-ZONE.md)启用后，普通 V1 用户也可以使用这些功能。新的 `.loc` 可通过 `registerLocNFT` 按原价在一笔交易内完成注册和铸造。旧域名按下方流程自愿迁移。

## 持有人看到的操作

打开「我的」(`/names?view=mine`) 后，页面用已连接钱包查询域名。发现可以迁移的域名时，每个标签页会话、钱包和合约组合自动询问一次，优先提示已转入的域名。选择「暂不迁移」不会发交易。其他域名都能从自己的卡片单独开始，页面不会批量转移域名。

V1 只允许当前持有人发起转让。完整迁移需要以下三笔独立的交易，每笔都需要钱包确认并支付网络手续费。迁移不收注册费，也不延长有效期。

| 操作 | 交易目标 | 完成后的状态 |
|---|---|---|
| 创建专属接收合约 | NodeLocDomainNFT 的 `prepare` | 原钱包继续持有域名，跳转不变 |
| 确认转入 | V1 注册合约的 `transferLoc` 或 `transferIdentity` | 本域名的专属 DomainVault 持有原域名，旧跳转暂时失效 |
| 铸造 NFT | NodeLocDomainNFT 的 `finalize` | 原钱包收到 NFT，恢复由该钱包设置的跳转 |

**不要把原域名手动转给 NFT 合约、其他人的接收合约或其他域名的接收合约。** 接收合约只处理指定域名，误转可能永久丢失。签名前核对钱包、链、域名和接收地址。即将到期的 `.loc` 应先续费。

- 只创建了接收合约时，可以直接关闭提示，旧域名仍可用。
- 已转入时，关闭页面不会撤回已确认的交易。用原钱包重新打开「我的」，选择「继续迁移 / 取回」。若列表不完整，输入完整域名重新查询。铸造前可用 `recover` 取回仍有效的原域名。
- 铸造后由 NFT 持有人设置跳转、续费或用 `unwrap` 销毁 NFT 并转回 V1。转回 V1 和转让 NFT 都会清除当前跳转。转让 NFT 会交出域名控制权，ERC-721 授权的第三方也可能转让 NFT。
- `.nodeloc` 永久有效。`.loc` 必须在原到期日之前完成铸造或取回，到期后不能再操作该租期。已过期的 NFT 可能仍显示在钱包里，但不能转让或管理新租期。任何人都能用 `expire` 销毁过期 NFT，新租期铸造时也会清理旧 NFT。

## 编译和本地验证

在仓库根目录运行，建议 Node.js 22 或 24。测试在内存中建立临时链，不需要私钥或外部 RPC。

```sh
node --test tests/domains.test.js
python3 -m unittest discover -s gateway
cd contracts/domain-nft
npm ci --ignore-scripts
npm run build
npm test
```

编译器固定为 Solidity 0.8.24，目标 EVM 为 Paris，开启优化并设为 200 runs。产物位于本目录的 `build/`。其中 `NodeLocDomainNFT.json` 包含 ABI、字节码和不可变字段位置，`NodeLocZone.json` 是随主合约创建的解析合约产物。`deployment.json` 是未签名的合约创建参数，已根据 [V1 部署记录](../deployment-resolver.json) 编入注册合约和解析合约两个构造参数。构建、测试和核验脚本均不会向公链发送交易。

## 启用流程

1. 审查合约和部署参数，在隔离环境重演注册、迁移、取回和转让。核对目标网络为 NodeLoc，链 ID 为 `20261212`，两份 V1 合约与运行环境相符。
2. 使用受控部署钱包核对并签署合约创建交易，采用 `deployment.json` 的 `data`，不填 `to`，转账金额为零。钱包估算网络手续费。保存确认后的合约地址和交易哈希。不要把私钥交给本项目或网页。
3. 在本目录运行下面的只读核验，替换示例中的占位符。默认 RPC 为 `https://rpc.nloc.cc`，可通过 `RPC_URL` 指定可信节点。

```sh
npm run configure -- '已部署合约地址'
```

4. 脚本核验链 ID、两个合约的完整运行时代码、双向绑定、原注册及解析合约和 ERC-721 接口。按[启用步骤](../../frontend/DOMAIN-ZONE.md)配置并构建 Next.js 站点。`build/names.html` 仅供兼容旧静态管理页，不含 DNS、原生 Web3 指针和主域名编辑器。
5. 给[网关](../../gateway/README.md)和 [DNS](../../dns/README.md) 设置同一 `DOMAIN_NFT_ADDRESS` 并重启。保留已核验的管理页和地址，避免后续发布覆盖入口。若已有人迁移，关闭前端功能不会自动退还域名。

## 对接说明

`inspect(uint8,string,address)` 依次返回实际持有人、当前 token ID、专属接收地址和是否待铸造。命名空间 0 为 `.nodeloc`，1 为 `.loc`。持有人界面传当前钱包，公共网关传零地址。已封装的域名在 V1 注册合约中显示为专属接收合约，其他客户端若要显示实际持有人也需接入 `inspect`。通过 `zone()` 获取解析合约地址。网关用 `zoneFor(ns, label)` 查询当前有效的 DNS 记录和跳转模式。模式为空时使用原 Resolver 的 `getRecord`，`dns` 表示根域公网 IP，其他合法值为 Web3 URI。保存时 `setZone` 需要带上读出的版本号。钱包通过 `setPrimary` 和 `clearPrimary` 管理主域名，`nameOf` 与 `namesOf` 只返回当前仍有效的绑定。

### DNS 记录编码

`Record.kind` 为 16 位 DNS 类型编号，`host` 为相对主机名，根域传空字符串，泛解析使用 `*` 或 `*.dev`。原有五种类型保持兼容。A 和 AAAA 存地址字节，CNAME 与 MX 存小写 ASCII 域名，MX 优先级单独使用 `priority`。TXT 保存未分段的文本字节。其他类型的 `priority` 必须为零，记录值使用不带压缩指针的原始 DNS RDATA，多字节整数采用网络字节序。

合约限制每个域名 24 条记录，单条数据 2,048 字节，合计 12,288 字节，并排除控制类型。字段格式由前端和 DNS 服务进一步检查。对未识别的记录类型仅保留原始数据。详见[支持的类型](../../frontend/DOMAIN-ZONE.md#支持的类型)。
