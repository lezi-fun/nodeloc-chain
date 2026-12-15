// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721Enumerable} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

import {NodeLocZone} from "./NodeLocZone.sol";

interface IRegistrarV1 {
    function registerLoc(string calldata label) external payable;
    function resolveIdentity(string calldata label) external view returns (address);
    function resolveLoc(string calldata label) external view returns (address);
    function locExpiry(string calldata label) external view returns (uint64);
    function priceOf(string calldata label) external view returns (uint256);
    function renewLoc(string calldata label) external payable;
    function transferLoc(string calldata label, address to) external;
    function transferIdentity(string calldata label, address to) external;
}

interface IResolverV1 {
    function registrar() external view returns (address);
    function recordOf(uint8 ns, string calldata label) external view returns (string memory, address, bool);
    function setRecord(uint8 ns, string calldata label, string calldata url) external;
}

/// V1 can only push a name. A dedicated, already deployed receiver binds that
/// push to one depositor and one name before the holder sends the V1 transfer.
contract DomainVault {
    address public immutable controller;
    IRegistrarV1 private immutable registrar;
    IResolverV1 private immutable resolver;
    uint8 private immutable ns;
    string private label;

    constructor(IRegistrarV1 r, IResolverV1 s, uint8 namespace, string memory name) {
        controller = msg.sender;
        registrar = r;
        resolver = s;
        ns = namespace;
        label = name;
    }

    modifier controlled() {
        require(msg.sender == controller, "controller only");
        _;
    }

    function set(string calldata url) external controlled {
        resolver.setRecord(ns, label, url);
    }

    function release(address to) external controlled {
        if (ns == 0) registrar.transferIdentity(label, to);
        else registrar.transferLoc(label, to);
    }

    function enroll() external payable controlled {
        registrar.registerLoc{value: msg.value}(label);
    }

    function renew() external payable controlled {
        registrar.renewLoc{value: msg.value}(label);
    }
}

/// Opt-in wrapper. There is no admin, upgrade path or general-purpose vault call.
/// An NFT is never minted until V1 actually reports its dedicated receiver as holder.
contract NodeLocDomainNFT is ERC721Enumerable, ReentrancyGuard {
    using Strings for uint256;

    struct Domain {
        DomainVault vault;
        uint64 expires;
        uint8 ns;
        string label;
    }

    IRegistrarV1 public immutable registrar;
    IResolverV1 public immutable resolver;
    // Assigned only in the constructor. Each deployment has exactly one zone store.
    NodeLocZone public zone;
    mapping(bytes32 => uint256) private epochs;
    uint256 private lastId;
    mapping(bytes32 => mapping(address => DomainVault)) private pending;
    mapping(bytes32 => uint256) private activeId;
    mapping(uint256 => Domain) private domains;
    mapping(address => bool) public isVault;

    event Prepared(address indexed depositor, address indexed vault, uint8 ns, string label);
    event Wrapped(uint256 indexed id, address indexed vault, uint8 ns, string label);
    event Released(address indexed holder, uint8 ns, string label);

    constructor(IRegistrarV1 r, IResolverV1 s) ERC721("NodeLoc Domains", "NLD") {
        require(address(r).code.length > 0 && s.registrar() == address(r), "wrong registrar");
        registrar = r;
        resolver = s;
        zone = new NodeLocZone();
    }

    function _key(uint8 ns, string memory label) private pure returns (bytes32) {
        require(ns < 2, "namespace");
        return keccak256(abi.encode(ns, label));
    }

    function _raw(uint8 ns, string memory label) private view returns (address) {
        return ns == 0 ? registrar.resolveIdentity(label) : registrar.resolveLoc(label);
    }

    function _live(uint256 id) private view returns (bool) {
        if (id == 0 || _ownerOf(id) == address(0)) return false;
        Domain storage d = domains[id];
        return (d.ns == 0 || (block.timestamp < d.expires && registrar.locExpiry(d.label) == d.expires))
            && _raw(d.ns, d.label) == address(d.vault);
    }

    /// Return the effective holder, active token ID and caller-specific migration state.
    function inspect(uint8 ns, string calldata label, address user) external view returns
        (address holder, uint256 id, address receiver, bool deposited)
    {
        bytes32 key = _key(ns, label);
        holder = _raw(ns, label);
        id = activeId[key];
        if (_live(id)) return (ownerOf(id), id, address(domains[id].vault), false);
        receiver = address(pending[key][user]);
        return (holder, 0, receiver, receiver != address(0) && receiver == holder);
    }

    function zoneOwner(uint8 ns, string calldata label) external view
        returns (address holder, uint64 expires, uint256 epoch)
    {
        bytes32 key = _key(ns, label);
        uint256 id = activeId[key];
        holder = _live(id) ? ownerOf(id) : _raw(ns, label);
        if (ns == 1) expires = registrar.locExpiry(label);
        epoch = epochs[key];
    }

    /// A new .loc can be registered to a fresh vault and minted atomically.
    function registerLocNFT(string calldata label) external payable nonReentrant returns (uint256 id) {
        require(msg.value == registrar.priceOf(label), "exact price");
        bytes32 key = _key(1, label);
        DomainVault vault = new DomainVault(registrar, resolver, 1, label);
        isVault[address(vault)] = true;
        vault.enroll{value: msg.value}();
        require(_raw(1, label) == address(vault), "registration failed");
        return _issue(key, 1, label, vault, false);
    }

    function prepare(uint8 ns, string calldata label) external nonReentrant {
        bytes32 key = _key(ns, label);
        require(_raw(ns, label) == msg.sender, "not V1 holder");
        require(address(pending[key][msg.sender]) == address(0), "already prepared");
        DomainVault vault = new DomainVault(registrar, resolver, ns, label);
        pending[key][msg.sender] = vault;
        isVault[address(vault)] = true;
        emit Prepared(msg.sender, address(vault), ns, label);
    }

    function _take(bytes32 key, uint8 ns, string calldata label) private returns (DomainVault vault) {
        vault = pending[key][msg.sender];
        require(address(vault) != address(0) && _raw(ns, label) == address(vault), "no deposit");
        delete pending[key][msg.sender];
    }

    /// Finish only for the wallet that prepared this receiver. V1 invalidates the
    /// old link on transfer, so copy it only when its setter is the depositor.
    function finalize(uint8 ns, string calldata label) external nonReentrant returns (uint256 id) {
        bytes32 key = _key(ns, label);
        DomainVault vault = _take(key, ns, label);
        return _issue(key, ns, label, vault, true);
    }

    function _issue(bytes32 key, uint8 ns, string calldata label, DomainVault vault, bool restore)
        private returns (uint256 id)
    {
        uint256 prior = activeId[key];
        if (prior != 0) _expire(prior);
        id = ++lastId;
        domains[id] = Domain(vault, ns == 0 ? 0 : registrar.locExpiry(label), ns, label);
        activeId[key] = id;
        (string memory url, address setter,) = resolver.recordOf(ns, label);
        if (restore && setter == msg.sender && bytes(url).length > 0) vault.set(url);
        emit Wrapped(id, address(vault), ns, label);
        _safeMint(msg.sender, id);
    }

    function recover(uint8 ns, string calldata label) external nonReentrant {
        DomainVault vault = _take(_key(ns, label), ns, label);
        vault.release(msg.sender);
        emit Released(msg.sender, ns, label);
    }

    function _owned(uint256 id) private view returns (Domain storage d) {
        require(_live(id) && ownerOf(id) == msg.sender, "not active owner");
        d = domains[id];
    }

    function setRecord(uint8 ns, string calldata label, string calldata url) external nonReentrant {
        _owned(activeId[_key(ns, label)]).vault.set(url);
    }

    function renewLoc(string calldata label) external payable nonReentrant {
        Domain storage d = _owned(activeId[_key(1, label)]);
        require(msg.value == registrar.priceOf(label), "exact price");
        d.vault.renew{value: msg.value}();
        uint64 next = registrar.locExpiry(label);
        zone.extend(label, msg.sender, d.expires, next);
        d.expires = next;
    }

    /// Unwrapping clears the vault's record. The owner can set a new V1 link.
    function unwrap(uint256 id) external nonReentrant {
        Domain memory d = _owned(id);
        d.vault.set("");
        _burn(id);
        delete activeId[_key(d.ns, d.label)];
        delete domains[id];
        d.vault.release(msg.sender);
        emit Released(msg.sender, d.ns, d.label);
    }

    function expire(uint256 id) external nonReentrant {
        _expire(id);
    }

    function _expire(uint256 id) private {
        Domain storage d = domains[id];
        require(_ownerOf(id) != address(0) && d.ns == 1 && block.timestamp >= d.expires, "not expired");
        _burn(id);
        delete activeId[_key(d.ns, d.label)];
        delete domains[id];
    }

    /// Transfer authorization is the standard ERC-721 authorization. An expired
    /// token can be burned, but cannot be sold or used to manage a later lease.
    function _update(address to, uint256 id, address auth) internal override returns (address) {
        address from = _ownerOf(id);
        require(to != address(this) && to != address(zone) && !isVault[to], "invalid receiver");
        if (from != address(0) && to != address(0)) {
            require(_live(id), "inactive");
            if (from != to) domains[id].vault.set("");
        }
        // Burning a token from a previous, expired lease must not reset
        // the new registrant's zone or primary-name binding.
        if (from != address(0) && from != to && (to != address(0) || _live(id))) {
            Domain storage d = domains[id];
            ++epochs[_key(d.ns, d.label)];
        }
        return super._update(to, id, auth);
    }

    function ownedName(address user, uint256 index) external view returns (string memory) {
        uint256 id = tokenOfOwnerByIndex(user, index);
        return _live(id) ? _nameOf(id) : "";
    }

    function _nameOf(uint256 id) private view returns (string memory) {
        Domain storage d = domains[id];
        return string.concat(d.label, d.ns == 0 ? ".nodeloc" : ".loc");
    }

    /// V1 only admits lowercase ASCII, digits and hyphens for labels.
    function tokenURI(uint256 id) public view override returns (string memory) {
        _requireOwned(id);
        string memory domain = _nameOf(id);
        string memory status = _live(id) ? "Active" : "Expired";
        string memory hue = (uint256(keccak256(bytes(domain))) % 360).toString();
        bytes memory image = abi.encodePacked(
            "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 600 360'>",
            "<rect width='600' height='360' fill='#0c1921'/><g stroke='hsl(", hue,
            ",75%,65%)' fill='none' stroke-width='4'><circle cx='504' cy='56' r='140'/>",
            "<circle cx='504' cy='56' r='112'/><circle cx='504' cy='56' r='84'/></g>",
            "<g fill='white' font-family='monospace'><text x='32' y='54' font-size='18'>NODELOC / #",
            id.toString(), "</text><text x='32' y='244' font-size='",
            bytes(domain).length > 20 ? "21" : "40", "'>", domain,
            "</text><text x='32' y='306' font-size='18'>", status, "</text></g></svg>"
        );
        bytes memory metadata = abi.encodePacked(
            '{"name":"', domain, '","image":"data:image/svg+xml;base64,', Base64.encode(image),
            '","attributes":[{"trait_type":"Status","value":"', status, '"}]}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(metadata));
    }
}
