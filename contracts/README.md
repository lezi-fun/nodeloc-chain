# NodeLoc 域名注册合约

`NodeLocRegistrar.sol`：两个独立命名空间的域名注册合约。

- `xxx.nodeloc` 身份名：按 NodeLoc 用户名一对一，凭链下签名凭证免费认领，认领后可转让，永久有效。
- `xxx.loc` 抢注名：先到先得，付费注册（3 字符 1000 / 4 字符 500 / 5+ 字符 100 NLOC），有效期 365 天可续费，可转让。
- 保留名：nodeloc、admin、official、support、root、www、api、forum、energy、wallet、help、system（owner 可增删）。
- label 规则：3–32 位小写字母/数字/连字符，不以连字符开头或结尾。

现行合约地址：`0xbbb6ced77842c01a820cc04c698723166ca3889c`

constructor 参数为 `constructor(address owner_, address treasury_, address claimSigner_)`，
三者都必须非零：owner 管理保留名与签发地址，treasury 收取 `.loc` 注册费，
claimSigner 签发身份认领凭证。

## 编译

链只激活到 London（无 Shanghai/Cancun），**必须用 `--evm-version paris` 编译**，
否则 solc 0.8.24 默认目标含 PUSH0，部署会失败。

```bash
solc-0.8.24 --optimize --optimize-runs 200 --evm-version paris \
  --bin --abi --metadata-hash none -o build --overwrite NodeLocRegistrar.sol
```

## 测试

`test_registrar.py` 在独立的本地测试链上逐项验证域名规则：认领凭证
（正确/错误签发人/过期/冒领/重复/保留名）、转让、`.loc` 三档价格与
续费、命名空间独立等。测试账户由固定字符串派生，仅供本地测试。

## 部署

`deploy_registrar.py` 默认 dry-run（查链状态、估算费用），加 `--execute`
才发送部署交易。部署者地址、owner/treasury/claimSigner 与钱包目录
通过环境变量传入（见脚本头部说明），RPC 可用 `NODELOC_RPC` 覆盖。

## 身份认领凭证格式

claimSigner 用 EIP-712（`eth_signTypedData_v4`）对结构化数据签名，
钱包弹窗显示可读字段（label / claimant / deadline）：

- domain：`{name: "NodeLocRegistrar", version: "1", chainId: 20261212, verifyingContract: <合约地址>}`
- primaryType `Claim`：`{label: string, claimant: address, deadline: uint256}`

凭证绑定合约与链、防重放（usedVouchers），且 claimant 必须与提交认领的
地址一致。合约只认 claimSigner 地址，owner 可更换。

## 解析合约 NodeLocResolver

现行合约地址：`0x10f01e288c4bbb4937b048cdc114df23b720aa8b`

`NodeLocResolver.sol` 与注册合约分离部署，只存域名的主页链接记录，
持有权每次现查注册合约，不复制注册状态：

- `setRecord(uint8 namespace, string label, string url)`：仅域名当前
  持有者可调用；namespace 0 = `.nodeloc`，1 = `.loc`；url 为空表示清除，
  非空须以 `http://` 或 `https://` 开头且不超过 512 字符。
- `getRecord(uint8, string)`：返回当前生效的 URL；记录绑定设置者，
  域名转让或 `.loc` 过期后旧记录自动失效，返回空字符串。
- `recordOf(uint8, string)`：返回原始记录、设置者与是否生效。

编译同样必须 `--evm-version paris`。`test_resolver.py` 在本地测试链
验证权限与失效规则；`deploy_resolver.py` 默认 dry-run，
环境变量见脚本头部说明。
