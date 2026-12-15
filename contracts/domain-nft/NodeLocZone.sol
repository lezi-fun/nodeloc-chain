// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface INameSource {
    function zoneOwner(uint8 ns, string calldata label)
        external view returns (address holder, uint64 expires, uint256 epoch);
}

/// A zone belongs to a live registration, never to an ERC-721 operator.
/// Records use relative names ("" for apex) and uncompressed data:
/// binary IPv4/IPv6, lowercase ASCII targets, UTF-8 TXT. MX priority is separate.
contract NodeLocZone {
    struct Record {
        string host;
        uint16 kind;
        uint16 priority;
        uint32 ttl;
        bytes data;
    }
    struct Binding {
        address holder;
        uint64 expires;
        uint256 epoch;
    }
    struct Zone {
        Binding binding;
        uint256 revision;
        Record[] entries;
        // Empty uses the V1 link, "dns" opts into public-IP redirect.
        // Otherwise keep the original ipfs://, ipns:// or ar:// URI.
        string route;
    }
    struct Primary {
        Binding binding;
        uint8 ns;
        string label;
    }
    INameSource public source;
    mapping(bytes32 => Zone) private zones;
    mapping(address => Primary) private primary;

    event ZoneChanged(bytes32 indexed key, address indexed holder, uint256 revision, uint256 count);
    event PrimaryChanged(address indexed holder, string name);

    constructor() { source = INameSource(msg.sender); }

    function _current(uint8 ns, string memory label) private view returns (Binding memory b) {
        (b.holder, b.expires, b.epoch) = source.zoneOwner(ns, label);
    }

    function _matches(Binding storage saved, Binding memory live) private view returns (bool) {
        return live.holder != address(0) && saved.holder == live.holder && saved.epoch == live.epoch
            && (saved.expires == 0 || block.timestamp < saved.expires);
    }

    function _full(uint8 ns, string memory label) private pure returns (string memory) {
        return string.concat(label, ns == 0 ? ".nodeloc" : ".loc");
    }

    function setPrimary(uint8 ns, string calldata label) external {
        Binding memory b = _current(ns, label);
        require(b.holder == msg.sender, "not holder");
        primary[msg.sender] = Primary(b, ns, label);
        emit PrimaryChanged(msg.sender, _full(ns, label));
    }

    function clearPrimary() external {
        delete primary[msg.sender];
        emit PrimaryChanged(msg.sender, "");
    }

    function nameOf(address user) public view returns (string memory) {
        Primary storage p = primary[user];
        if (p.binding.holder == address(0) || !_matches(p.binding, _current(p.ns, p.label))) return "";
        return _full(p.ns, p.label);
    }

    function namesOf(address[] calldata users) external view returns (string[] memory names) {
        require(users.length <= 100, "batch too large");
        names = new string[](users.length);
        for (uint256 i; i < users.length; i++) names[i] = nameOf(users[i]);
    }

    function zoneFor(uint8 ns, string calldata label) external view
        returns (address holder, uint64 expires, uint256 revision, Record[] memory records, string memory route)
    {
        Binding memory live = _current(ns, label);
        Zone storage z = zones[keccak256(abi.encode(ns, label))];
        holder = live.holder;
        expires = live.expires;
        revision = z.revision;
        if (_matches(z.binding, live)) {
            records = z.entries;
            route = z.route;
            if (z.binding.expires != 0 && z.binding.expires < expires) expires = z.binding.expires;
        } else records = new Record[](0);
    }

    // The wrapper witnesses a renewal. Direct V1 renewals have no callback.
    function extend(string calldata label, address holder, uint64 oldExpiry, uint64 newExpiry) external {
        require(msg.sender == address(source), "source only");
        Zone storage z = zones[keccak256(abi.encode(uint8(1), label))];
        if (z.binding.holder == holder && z.binding.expires == oldExpiry) z.binding.expires = newExpiry;
        Primary storage p = primary[holder];
        if (p.ns == 1 && p.binding.expires == oldExpiry && keccak256(bytes(p.label)) == keccak256(bytes(label))) {
            p.binding.expires = newExpiry;
        }
    }

    function setZone(uint8 ns, string calldata label, uint256 expected, Record[] calldata rows, string calldata route) external {
        Binding memory b = _current(ns, label);
        require(b.holder == msg.sender, "not holder");
        require(rows.length <= 24, "too many records");
        bytes32 key = keccak256(abi.encode(ns, label));
        Zone storage z = zones[key];
        require(z.revision == expected, "zone changed");
        string memory domain = _full(ns, label);
        for (uint256 i; i < rows.length; i++) {
            _validate(domain, rows[i]);
            for (uint256 j; j < i; j++) _compatible(rows[i], rows[j]);
        }
        bytes calldata uri = bytes(route);
        require(uri.length <= 512, "route length");
        if (uri.length == 3 && bytes3(uri) == "dns") {
            bool found;
            for (uint256 i; i < rows.length; i++) {
                if (bytes(rows[i].host).length == 0 && (rows[i].kind == 1 || rows[i].kind == 28)) found = true;
            }
            require(found, "no apex IP");
        } else if (uri.length > 0) {
            require((uri.length > 7 && (bytes7(uri) == "ipfs://" || bytes7(uri) == "ipns://"))
                || (uri.length > 5 && bytes5(uri) == "ar://"), "unsupported route");
        }
        z.route = route;
        delete z.entries;
        for (uint256 i; i < rows.length; i++) z.entries.push(rows[i]);
        z.binding = b;
        emit ZoneChanged(key, msg.sender, ++z.revision, rows.length);
    }

    function _compatible(Record calldata a, Record calldata b) private pure {
        if (keccak256(bytes(a.host)) != keccak256(bytes(b.host))) return;
        require(a.kind != 5 && b.kind != 5, "CNAME conflict");
        if (a.kind != b.kind) return;
        require(a.ttl == b.ttl, "TTL mismatch");
        require(a.priority != b.priority || keccak256(a.data) != keccak256(b.data), "duplicate");
    }

    function _validate(string memory domain, Record calldata r) private pure {
        require(r.ttl >= 30 && r.ttl <= 300, "TTL");
        require(r.kind == 15 || r.priority == 0, "priority");
        bool apex = bytes(r.host).length == 0;
        if (!apex) _labels(bytes(r.host), true);
        string memory name = apex ? domain : string.concat(r.host, ".", domain);
        require(bytes(name).length <= 253, "name too long");
        if (r.kind == 1) require(r.data.length == 4, "IPv4");
        else if (r.kind == 28) require(r.data.length == 16, "IPv6");
        else if (r.kind == 16) require(r.data.length > 0 && r.data.length <= 255, "TXT length");
        else {
            require(r.kind == 5 || r.kind == 15, "type");
            _labels(r.data, false);
            if (r.kind == 5) require(keccak256(bytes(name)) != keccak256(r.data), "alias loop");
        }
    }

    function _labels(bytes calldata s, bool relative) private pure {
        require(s.length != 0 && s.length <= 253, "length");
        uint256 len;
        bool dotted;
        for (uint256 i; i < s.length; i++) {
            bytes1 c = s[i];
            if (c == ".") {
                require(len > 0 && s[i - 1] != "-", "empty or hyphen");
                len = 0;
                dotted = true;
            } else {
                require((c >= "a" && c <= "z") || (c >= "0" && c <= "9")
                    || (relative && c == "_") || (len > 0 && c == "-"), "character");
                require(++len <= 63, "label length");
            }
        }
        require(len > 0 && s[s.length - 1] != "-" && (dotted || relative), "label");
    }
}
