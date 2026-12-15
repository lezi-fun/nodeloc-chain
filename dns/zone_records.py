"""Wire and ABI codecs for the NodeLocZone companion contract (stdlib only)."""
import re
import struct
import time
import threading
import ipaddress
from functools import lru_cache

A, CNAME, MX, TXT, AAAA, DNAME = 1, 5, 15, 16, 28, 39
NOT_RECORDS = frozenset((0, 41, 128, *range(249, 256), 65535))
LABEL = re.compile(r'[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?')
ADDRESS = re.compile(r'0x[0-9a-fA-F]{40}')


def word(n):
    return n.to_bytes(32, 'big')


def word_at(data, offset):
    if offset % 32 or offset < 0 or offset + 32 > len(data):
        raise ValueError('bad ABI offset')
    return int.from_bytes(data[offset:offset + 32], 'big')


def blob_at(data, start, limit=255):
    length = word_at(data, start)
    if length > limit or start + 32 + length > len(data):
        raise ValueError('invalid DNS field')
    return data[start + 32:start + 32 + length]


def wire_name(text):
    if not text or len(text) > 253:
        raise ValueError('bad name length')
    out = bytearray()
    for label in text.split('.'):
        if not LABEL.fullmatch(label):
            raise ValueError('bad DNS label')
        out.append(len(label))
        out.extend(label.encode('ascii'))
    return bytes(out) + b'\x00'


def decode_zone(raw):
    """zoneFor returns address, uint64, uint256, Record[], string."""
    if len(raw) < 160 or len(raw) > 32768:
        raise ValueError('bad zone size')
    owner, expiry = word_at(raw, 0), word_at(raw, 32)
    offset = word_at(raw, 96)
    count = word_at(raw, offset)
    if count > 24 or offset < 160 or owner >= 2**160 or expiry >= 2**64:
        raise ValueError('bad zone header')
    base = offset + 32
    entries = []
    for i in range(count):
        start = base + word_at(raw, base + 32 * i)
        host = blob_at(raw, start + word_at(raw, start)).decode('ascii')
        if host and host != '*':
            wire_name(host[2:] if host.startswith('*.') else host)
        kind, pref, ttl = (word_at(raw, start + n) for n in (32, 64, 96))
        data = blob_at(raw, start + word_at(raw, start + 128), 2048)
        if (kind in NOT_RECORDS or kind > 65535 or pref > 65535 or
                (kind != MX and pref) or not 30 <= ttl <= 300):
            raise ValueError('invalid RR')
        if kind in (A, AAAA) and len(data) != (4 if kind == A else 16):
            raise ValueError('bad IP length')
        if kind == CNAME or (kind == MX and data != b'.'):
            wire_name(data.decode('ascii'))
        entries.append((host, kind, pref, ttl, data))
    return bool(owner), expiry, entries


def plain_name(data, start):
    """Stored RDATA cannot contain packet-relative compression pointers."""
    pos = start
    while pos < len(data) and pos - start < 255:
        size = data[pos]
        pos += 1
        if size == 0:
            return pos
        if size > 63:
            break
        pos += size
    raise ValueError('invalid uncompressed DNS name')


def check_rdata(kind, data):
    # Validate embedded names in known wire types. The bytes of unknown types
    # remain opaque per RFC 3597. Check at answer time, so a bad RR cannot
    # disable the gateway or suppress unrelated records.
    if kind in (2, 3, 4, 7, 8, 9, 12, 23, DNAME):
        end = plain_name(data, 0)
    elif kind in (6, 14, 17, 26, 58):
        end = plain_name(data, plain_name(data, 2 if kind == 26 else 0))
        if kind == 6:
            end += 20
    elif kind in (18, 21, 36, 107, 33, 66):
        end = plain_name(data, {33: 6, 66: 5}.get(kind, 2))
    elif kind == 35:
        pos = 4
        for _ in range(3):
            if pos >= len(data):
                raise ValueError('bad NAPTR string')
            pos += 1 + data[pos]
        end = plain_name(data, pos)
    elif kind in (64, 65):
        end = plain_name(data, 2)
        previous = -1
        while end < len(data):
            if end + 4 > len(data):
                raise ValueError('bad SvcParam')
            key, length = struct.unpack_from('>HH', data, end)
            if key <= previous or key == 65535:
                raise ValueError('invalid SvcParam key')
            end += 4 + length
            previous = key
    elif kind in (24, 46, 30, 47):
        plain_name(data, 18 if kind in (24, 46) else 0)
        return
    else:
        return
    if end != len(data):
        raise ValueError('bad RDATA length')


def rr(name, kind, ttl, data, priority=0):
    if kind == TXT:
        # A single logical TXT RR may contain multiple character-strings.
        data = b''.join(bytes([len(data[i:i+255])]) + data[i:i+255]
                        for i in range(0, len(data), 255)) or b'\x00'
    elif kind in (CNAME, MX):
        data = b'\x00' if kind == MX and data == b'.' else wire_name(data.decode('ascii'))
        if kind == MX:
            data = struct.pack('>H', priority) + data
    else:
        check_rdata(kind, data)
    return name + struct.pack('>HHIH', kind, 1, ttl, len(data)) + data


def records_for(host, rows):
    """Match only a wildcard immediately below the closest existing ancestor."""
    exact = [row for row in rows if row[0] == host]
    if not host or exact:
        return exact
    nodes = {''}
    for row in rows:
        current = row[0]
        while current and current not in nodes:
            nodes.add(current)
            current = current.partition('.')[2]
    if host in nodes:
        return []  # Empty non-terminal: NOERROR, no records, no wildcard.
    parent = host.partition('.')[2]
    while parent not in nodes:
        parent = parent.partition('.')[2]
    wildcard = '*.' + parent if parent else '*'
    if wildcard not in nodes:
        return None
    return [row for row in rows if row[0] == wildcard]


def remaining_ttl(ttl, until, expiry):
    now = time.time()
    return max(0, min(ttl, int(expiry - now) if expiry else ttl,
                      ttl - int(now - (until - 30))))


def dname_for(host, rows):
    # A DNAME redirects descendants, never its owner. Walk down from the apex.
    aliases = {row[0]: row for row in rows if row[1] == DNAME}
    if host and aliases:
        parts = host.split('.')
        for i in range(len(parts), 0, -1):
            ancestor = '.'.join(parts[i:])
            if ancestor in aliases:
                return aliases[ancestor]


class ZoneStore:
    def __init__(self, nft, registrar, rpc):
        self.nft, self.registrar, self.rpc = nft.lower(), registrar.lower(), rpc
        self.cache = {}
        self.lock = threading.Lock()

    def call(self, addr, data):
        out = self.rpc('eth_call', [{'to': addr, 'data': data}, 'latest'])
        if not isinstance(out, str) or not out.startswith('0x') or len(out) > 65538:
            raise ValueError('bad response')
        return bytes.fromhex(out[2:])

    @lru_cache(maxsize=1)
    def contract(self):
        def address(target, selector):
            result = self.call(target, selector)
            if len(result) != 32 or any(result[:12]) or not any(result):
                raise ValueError('bad contract address')
            return '0x' + result[-20:].hex()
        if (not ADDRESS.fullmatch(self.nft) or
                int(self.rpc('eth_chainId', []), 16) != 20261212 or
                address(self.nft, '0x2b20e397') != self.registrar):
            raise ValueError('NodeLoc registrar or chain mismatch')
        zone = address(self.nft, '0xf310b985')
        if address(zone, '0x67e828bf') != self.nft:
            raise ValueError('bad zone binding')
        return zone

    def lookup(self, domain):
        now = time.time()
        with self.lock:
            hit = self.cache.get(domain)
            if hit and hit[0] > now:
                return hit
        label, ns = domain.split('.')
        arg = word(int(ns == 'loc')) + word(64) + word(len(label)) + label.encode().ljust(32, b'\x00')
        live, expiry, rows = decode_zone(self.call(self.contract(), '0xe54354dd' + arg.hex()))
        if expiry and expiry <= now:
            live = False
        until = min(now + 30, expiry if live and expiry else now + 30)
        with self.lock:
            if len(self.cache) >= 2048:
                self.cache.clear()
            self.cache[domain] = (until, live, expiry, rows)
        return until, live, expiry, rows

    def answer(self, qname, qtype, gateway, external):
        """Resolve an alias chain, never sending local names to upstream resolvers."""
        answers, seen = [], set()
        name = qname
        for _ in range(8):
            if name in seen:
                raise ValueError('CNAME loop')
            seen.add(name)
            parts = name.split('.')
            if parts[-1] not in ('loc', 'nodeloc'):
                if qtype in (A, AAAA):
                    answers.extend(external(name, qtype))
                return 0, answers
            labels = parts[1:] if len(parts) > 2 and parts[0] == '*' else parts
            if (len(parts) < 2 or not 3 <= len(parts[-2]) <= 32 or
                    '_' in parts[-2] or not all(LABEL.fullmatch(s) for s in labels)):
                return 3, answers
            host, root = '.'.join(parts[:-2]), '.'.join(parts[-2:])
            until, live, expiry, rows = self.lookup(root)
            if not live:
                return 3, answers
            owner = b'\xc0\x0c' if name == qname else wire_name(name)
            redirect = dname_for(host, rows)
            if redirect:
                ancestor, _, _, ttl, data = redirect
                source = (ancestor + '.' if ancestor else '') + root
                ttl = remaining_ttl(ttl, until, expiry)
                answers.append(rr(wire_name(source), DNAME, ttl, data))
                suffix, _ = read_name(data, 0)
                target = (name[:-len(source)] + suffix).rstrip('.')
                if len(target) > 253:
                    return 6, answers  # YXDOMAIN
                answers.append(rr(owner, CNAME, ttl, target.encode('ascii')))
                if qtype == CNAME:
                    return 0, answers
                name = target
                continue
            values = records_for(host, rows)
            if values is None:
                return 3, answers
            if not host and not any(r[1] in (A, AAAA, CNAME) for r in values):
                values.append(('', A, 0, 30, ipaddress.IPv4Address(gateway).packed))
            target = None
            for _, kind, pref, ttl, data in values:
                if kind not in (qtype, CNAME):
                    continue
                ttl = remaining_ttl(ttl, until, expiry)
                answers.append(rr(owner, kind, ttl, data, pref))
                if kind == CNAME and qtype != CNAME:
                    target = data.decode('ascii')
            if not target:
                return 0, answers
            name = target
        raise ValueError('alias chain too long')


def read_name(data, pos):
    """Read a name in an upstream response, bounding compression indirections."""
    labels, end, visited = [], None, set()
    while pos < len(data) and pos not in visited and len(visited) < 128:
        visited.add(pos)
        size = data[pos]
        pos += 1
        if not size:
            return '.'.join(labels), end or pos
        if size & 192 == 192 and pos < len(data):
            end = end or pos + 1
            pos = ((size & 63) << 8) | data[pos]
        elif size <= 63 and pos + size <= len(data):
            part = data[pos:pos + size].decode('ascii').lower()
            if not LABEL.fullmatch(part):
                raise ValueError('bad target')
            labels.append(part)
            pos += size
        else:
            break
    raise ValueError('bad DNS name')


def external_answers(packet, txid, name, kind):
    # Only rebuild addresses and aliases connected to the requested name.
    xid, flags, qd, count = struct.unpack('>HHHH', packet[:8])
    query, pos = read_name(packet, 12)
    if (xid != txid or qd != 1 or flags & 0x820f != 0x8000 or query != name or
            struct.unpack('>HH', packet[pos:pos+4]) != (kind, 1)):
        raise ValueError('upstream failed')
    pos += 4
    out = []
    for _ in range(min(count, 32)):
        owner, pos = read_name(packet, pos)
        rtype, cls, ttl, size = struct.unpack('>HHIH', packet[pos:pos+10])
        pos += 10
        value = packet[pos:pos+size]
        pos += size
        if owner != name or cls != 1 or len(value) != size:
            continue
        if rtype == CNAME:
            name, end = read_name(packet, pos-size)
            if end != pos or name.endswith(('.loc', '.nodeloc')):
                raise ValueError('invalid target')
            value = name.encode('ascii')
        elif rtype != kind or size != (4 if kind == A else 16):
            continue
        out.append(rr(wire_name(owner), rtype, min(ttl, 300), value))
    return out
