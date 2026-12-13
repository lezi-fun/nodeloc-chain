// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title NodeLoc 域名注册合约
/// @notice 两个独立命名空间：
///         - xxx.nodeloc：身份名，按 NodeLoc 用户名一对一分配，本人认领、免费，认领后可转让；
///         - xxx.loc：抢注名，先到先得，付费（3 字符 1000 / 4 字符 500 / 5+ 字符 100 NLOC），可转让。
///         alice.loc 与 alice.nodeloc 可以是不同的人；.loc 不预留，任何人先到先得。
///
/// @dev 身份认领的防冒领：链上无法自证论坛用户名，所以认领要带一张链下签名的凭证
///      （claim voucher）：用户在论坛侧证明身份后，签发方用 claimSigner 私钥对
///      (label, claimant, deadline) 做 EIP-712 签名，用户拿签名调用 claimIdentity 上链。
///      合约只认 claimSigner 地址，可由 owner 更换。
///      .loc 有效期 365 天、到期可续费；.nodeloc 身份名永久有效、不续费。
contract NodeLocRegistrar {
    address public owner;
    address public treasury; // .loc 注册费去向（社区金库）
    address public claimSigner; // 身份认领凭证的签发地址

    uint256 public constant LOC_TERM = 365 days;
    uint256 public constant PRICE_3 = 1000 ether; // 1 NLOC = 10^18 wei 单位，ether 只是计数单位
    uint256 public constant PRICE_4 = 500 ether;
    uint256 public constant PRICE_5PLUS = 100 ether;

    struct Record {
        address holder;
        uint64 expires; // .loc 到期时间；.nodeloc 为 0 表示永久
    }

    mapping(bytes32 => Record) private identityRecords; // key = keccak256(label)
    mapping(bytes32 => Record) private locRecords;
    mapping(bytes32 => bool) public reserved; // 保留名，两个命名空间都不可注册
    mapping(bytes32 => bool) public usedVouchers; // 防凭证重放

    event IdentityClaimed(string label, address indexed holder);
    event LocRegistered(string label, address indexed holder, uint256 price, uint64 expires);
    event LocRenewed(string label, address indexed holder, uint256 price, uint64 expires);
    event Transferred(bool isIdentity, string label, address indexed from, address indexed to);
    event ReservedSet(string label, bool isReserved);
    event ClaimSignerChanged(address indexed newSigner);
    event TreasuryChanged(address indexed newTreasury);

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    constructor(address owner_, address treasury_, address claimSigner_) {
        require(
            owner_ != address(0) && treasury_ != address(0) && claimSigner_ != address(0),
            "zero address"
        );
        owner = owner_;
        treasury = treasury_;
        claimSigner = claimSigner_;
        // 与原型链一致的保留名
        string[12] memory names = [
            "nodeloc", "admin", "official", "support", "root", "www",
            "api", "forum", "energy", "wallet", "help", "system"
        ];
        for (uint256 i = 0; i < names.length; i++) {
            reserved[keccak256(bytes(names[i]))] = true;
        }
    }

    // ------------------------------------------------------------------
    // 校验
    // ------------------------------------------------------------------

    /// @dev label 规则与原型一致：3-32 位小写字母/数字/连字符，不以连字符开头或结尾。
    function _checkLabel(string calldata label) internal view {
        bytes memory b = bytes(label);
        require(b.length >= 3 && b.length <= 32, "label length 3-32");
        require(!reserved[keccak256(b)], "reserved name");
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 c = b[i];
            bool ok = (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-";
            require(ok, "label charset");
        }
        require(b[0] != "-" && b[b.length - 1] != "-", "label hyphen edge");
    }

    function priceOf(string calldata label) public pure returns (uint256) {
        uint256 len = bytes(label).length;
        if (len == 3) return PRICE_3;
        if (len == 4) return PRICE_4;
        return PRICE_5PLUS;
    }

    // ------------------------------------------------------------------
    // .nodeloc 身份名：凭证认领，免费
    // ------------------------------------------------------------------

    /// @notice EIP-712 domain separator，钱包签名时显示可读字段
    ///         （域名/认领人/有效期），不再是 personal_sign 的哈希乱码。
    ///         每次现算，chainId 变化自动跟随，简单优先。
    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256(bytes("NodeLocRegistrar")),
            keccak256(bytes("1")),
            block.chainid,
            address(this)
        ));
    }

    bytes32 private constant CLAIM_TYPEHASH =
        keccak256("Claim(string label,address claimant,uint256 deadline)");

    /// @notice 认领自己的 xxx.nodeloc。凭证由 claimSigner 用 EIP-712
    ///         对 Claim(label, claimant, deadline) 签名，绑定合约与链，
    ///         防跨链/跨合约重放。
    function claimIdentity(
        string calldata label,
        uint256 deadline,
        bytes calldata signature
    ) external {
        _checkLabel(label);
        require(block.timestamp <= deadline, "voucher expired");
        bytes32 key = keccak256(bytes(label));
        require(identityRecords[key].holder == address(0), "already claimed");

        bytes32 structHash = keccak256(abi.encode(
            CLAIM_TYPEHASH,
            keccak256(bytes(label)),
            msg.sender,
            deadline
        ));
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", domainSeparator(), structHash)
        );
        require(!usedVouchers[digest], "voucher used");
        require(_recover(digest, signature) == claimSigner, "bad voucher");
        usedVouchers[digest] = true;

        identityRecords[key] = Record({holder: msg.sender, expires: 0});
        emit IdentityClaimed(label, msg.sender);
    }

    function _recover(bytes32 digest, bytes calldata signature) internal pure returns (address) {
        require(signature.length == 65, "bad signature length");
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        require(v == 27 || v == 28, "bad v");
        address signer = ecrecover(digest, v, r, s);
        require(signer != address(0), "bad signature");
        return signer;
    }

    // ------------------------------------------------------------------
    // .loc 抢注名：付费注册 / 续费
    // ------------------------------------------------------------------

    function registerLoc(string calldata label) external payable {
        _checkLabel(label);
        bytes32 key = keccak256(bytes(label));
        Record storage rec = locRecords[key];
        require(rec.holder == address(0) || rec.expires <= block.timestamp, "taken");
        uint256 price = priceOf(label);
        require(msg.value >= price, "underpaid");
        rec.holder = msg.sender;
        rec.expires = uint64(block.timestamp + LOC_TERM);
        _payTreasury(price);
        if (msg.value > price) {
            (bool ok, ) = msg.sender.call{value: msg.value - price}("");
            require(ok, "refund failed");
        }
        emit LocRegistered(label, msg.sender, price, rec.expires);
    }

    function renewLoc(string calldata label) external payable {
        _checkLabel(label);
        bytes32 key = keccak256(bytes(label));
        Record storage rec = locRecords[key];
        require(rec.holder == msg.sender, "not holder");
        require(rec.expires > block.timestamp, "already expired, re-register");
        uint256 price = priceOf(label);
        require(msg.value >= price, "underpaid");
        rec.expires = uint64(uint256(rec.expires) + LOC_TERM);
        _payTreasury(price);
        if (msg.value > price) {
            (bool ok, ) = msg.sender.call{value: msg.value - price}("");
            require(ok, "refund failed");
        }
        emit LocRenewed(label, msg.sender, price, rec.expires);
    }

    function _payTreasury(uint256 amount) internal {
        (bool ok, ) = treasury.call{value: amount}("");
        require(ok, "treasury payment failed");
    }

    // ------------------------------------------------------------------
    // 转让与解析
    // ------------------------------------------------------------------

    function transferIdentity(string calldata label, address to) external {
        require(to != address(0), "zero address");
        bytes32 key = keccak256(bytes(label));
        Record storage rec = identityRecords[key];
        require(rec.holder == msg.sender, "not holder");
        rec.holder = to;
        emit Transferred(true, label, msg.sender, to);
    }

    function transferLoc(string calldata label, address to) external {
        require(to != address(0), "zero address");
        bytes32 key = keccak256(bytes(label));
        Record storage rec = locRecords[key];
        require(rec.holder == msg.sender, "not holder");
        require(rec.expires > block.timestamp, "expired");
        rec.holder = to;
        emit Transferred(false, label, msg.sender, to);
    }

    /// @notice 解析 xxx.nodeloc，返回持有者地址，未认领返回零地址。
    function resolveIdentity(string calldata label) external view returns (address) {
        return identityRecords[keccak256(bytes(label))].holder;
    }

    /// @notice 解析 xxx.loc，过期返回零地址。
    function resolveLoc(string calldata label) external view returns (address) {
        Record storage rec = locRecords[keccak256(bytes(label))];
        if (rec.expires <= block.timestamp) return address(0);
        return rec.holder;
    }

    function locExpiry(string calldata label) external view returns (uint64) {
        return locRecords[keccak256(bytes(label))].expires;
    }

    // ------------------------------------------------------------------
    // 管理
    // ------------------------------------------------------------------

    function setReserved(string calldata label, bool isReserved) external onlyOwner {
        reserved[keccak256(bytes(label))] = isReserved;
        emit ReservedSet(label, isReserved);
    }

    function setClaimSigner(address newSigner) external onlyOwner {
        require(newSigner != address(0), "zero address");
        claimSigner = newSigner;
        emit ClaimSignerChanged(newSigner);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        require(newTreasury != address(0), "zero address");
        treasury = newTreasury;
        emit TreasuryChanged(newTreasury);
    }
}
