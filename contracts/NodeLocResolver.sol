// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice NodeLocRegistrar 中 Resolver 需要的两个解析函数。
///         resolveLoc 对过期 .loc 返回零地址，过期记录因此自动失效。
interface INodeLocRegistrar {
    function resolveIdentity(string calldata label) external view returns (address);
    function resolveLoc(string calldata label) external view returns (address);
}

/// @title NodeLoc 域名解析记录合约
/// @notice 给 xxx.nodeloc / xxx.loc 域名挂一条跳转 URL（网关读 getRecord 后 302）。
///         与注册合约分离部署：注册合约管持有权，本合约只存 URL 记录，
///         持有权每次现查注册合约，不复制状态。
///
/// @dev namespace：0 = .nodeloc 身份名，1 = .loc 抢注名，两个命名空间记录独立，
///      alice.nodeloc 与 alice.loc 的 URL 互不影响。
///      记录绑定设置者（setter）：getRecord 仅当 setter 仍是当前 holder 时
///      返回 URL；域名转让或 .loc 过期（resolveLoc 返回零地址）后，
///      旧记录自动失效返回空字符串，新 holder 可重新设置，
///      旧 holder 的 URL 不会跟着域名转给新主人。
contract NodeLocResolver {
    /// @notice 注册合约地址，部署时固定，不可更换（换注册合约就重新部署 Resolver）。
    address public immutable registrar;

    uint8 public constant NAMESPACE_NODELOC = 0;
    uint8 public constant NAMESPACE_LOC = 1;
    uint256 public constant MAX_URL_LENGTH = 512;

    struct Record {
        string url;
        address setter; // 设置这条记录时的 holder；与当前 holder 不符即失效
    }

    mapping(bytes32 => Record) private records; // key = keccak256(abi.encode(namespace, label))

    event RecordSet(uint8 indexed namespace, string label, address indexed setter, string url);

    constructor(address registrar_) {
        require(registrar_ != address(0), "zero address");
        registrar = registrar_;
    }

    /// @notice 设置（或清除）域名的跳转 URL，仅域名当前 holder 可调用。
    /// @param namespace 0 = .nodeloc，1 = .loc
    /// @param label 域名 label（不含后缀）
    /// @param url 跳转目标；空字符串表示清除记录。非空须以 http:// 或
    ///        https:// 开头且长度不超过 512，挡掉 javascript: 等危险 scheme。
    function setRecord(uint8 namespace, string calldata label, string calldata url) external {
        address holder = _holder(namespace, label);
        require(holder != address(0) && holder == msg.sender, "not holder");
        _checkUrl(url);
        records[_key(namespace, label)] = Record({url: url, setter: msg.sender});
        emit RecordSet(namespace, label, msg.sender, url);
    }

    /// @notice 读取域名当前生效的跳转 URL。未设置、已清除、或记录已因
    ///         转让/过期失效时返回空字符串。
    function getRecord(uint8 namespace, string calldata label) external view returns (string memory) {
        address holder = _holder(namespace, label); // 先查 holder，非法 namespace 在此 revert
        Record storage rec = records[_key(namespace, label)];
        if (bytes(rec.url).length == 0) return "";
        if (rec.setter != holder) return "";
        return rec.url;
    }

    /// @notice 读取原始记录供网关/页面展示：url 为最后一次设置的值（即使已失效），
    ///         setter 为设置者，valid 表示该记录当前是否生效
    ///         （URL 非空且 setter 仍是当前 holder）。
    function recordOf(uint8 namespace, string calldata label)
        external
        view
        returns (string memory url, address setter, bool valid)
    {
        address holder = _holder(namespace, label); // 先查 holder，非法 namespace 在此 revert
        Record storage rec = records[_key(namespace, label)];
        url = rec.url;
        setter = rec.setter;
        valid = bytes(url).length > 0 && setter == holder;
    }

    // ------------------------------------------------------------------
    // 内部
    // ------------------------------------------------------------------

    function _key(uint8 namespace, string calldata label) internal pure returns (bytes32) {
        return keccak256(abi.encode(namespace, label));
    }

    /// @dev 现查注册合约的当前 holder；.loc 过期时注册合约返回零地址。
    function _holder(uint8 namespace, string calldata label) internal view returns (address) {
        require(namespace <= NAMESPACE_LOC, "bad namespace");
        if (namespace == NAMESPACE_NODELOC) {
            return INodeLocRegistrar(registrar).resolveIdentity(label);
        }
        return INodeLocRegistrar(registrar).resolveLoc(label);
    }

    function _checkUrl(string calldata url) internal pure {
        bytes memory b = bytes(url);
        if (b.length == 0) return; // 空字符串 = 清除
        require(b.length <= MAX_URL_LENGTH, "url too long");
        bool ok = _hasPrefix(b, "https://") || _hasPrefix(b, "http://");
        require(ok, "url must start with http:// or https://");
    }

    function _hasPrefix(bytes memory b, bytes memory prefix) internal pure returns (bool) {
        if (b.length < prefix.length) return false;
        for (uint256 i = 0; i < prefix.length; i++) {
            if (b[i] != prefix[i]) return false;
        }
        return true;
    }
}
