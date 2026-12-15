import ipaddress
import struct
import time
import unittest
from unittest.mock import patch

import nodeloc_dns as dns
from zone_records import ZoneStore, wire_name, rr, external_answers, decode_zone

IP = ipaddress.ip_address("1.1.1.1").packed
V6 = ipaddress.ip_address("2606:4700:4700::1111").packed


def query(name, kind):
    wire = b''.join(bytes([len(label)]) + label.encode() for label in name.split('.')) + b'\0'
    return struct.pack(">HHHHHH", 34, 256, 1, 0, 0, 0) + wire + struct.pack(">HH", kind, 1)


def count(reply):
    return int.from_bytes(reply[6:8], "big")


class ZoneTests(unittest.TestCase):
    def setUp(self):
        self.store = ZoneStore("0x" + "1" * 40, "0x" + "2" * 40, None)
        self.rows = [
            ("", 1, 0, 60, IP), ("v6", 28, 0, 60, V6),
            ("www", 5, 0, 60, b"lezi.loc"),
            ("_test.blog", 16, 0, 30, "验证".encode()),
            ("", 15, 10, 60, b"mail.example.org"),
        ]
        self.store.cache['lezi.loc'] = (time.time()+30, True, 0, self.rows)
        self.store.cache['lezi.nodeloc'] = (time.time()+30, True, 0, [])
        self.store.cache['gone.loc'] = (time.time()+30, False, 0, [])
        mocked = patch.object(dns, "zones", self.store)
        mocked.start()
        self.addCleanup(mocked.stop)

    def answer(self, name, kind):
        return dns.handle_query(query(name, kind))

    def test_records_and_namespace(self):
        self.assertTrue(self.answer('lezi.loc', 1).endswith(IP))
        self.assertTrue(self.answer('v6.LEZI.loc', 28).endswith(V6))
        self.assertEqual(count(self.answer('v6.lezi.loc', 1)), 0)
        self.assertTrue(self.answer('lezi.loc', 15).endswith(b'\x00\x0a'+wire_name('mail.example.org')))
        self.assertTrue(self.answer('_test.blog.lezi.loc', 16).endswith(b'\x06'+"验证".encode()))
        self.assertTrue(self.answer('lezi.nodeloc', 1).endswith(ipaddress.ip_address(dns.GATEWAY_IP).packed))
        self.assertEqual(self.answer('missing.lezi.loc', 1)[3] & 15, 3)
        self.assertEqual(self.answer('blog.lezi.loc', 1)[3] & 15, 0)
        self.assertEqual(self.answer('gone.loc', 1)[3] & 15, 3)
        self.assertEqual(self.answer('lezi.loc', 255)[3] & 15, 5)

    def test_alias_is_bounded_and_local(self):
        with patch.object(dns, 'forward', side_effect=AssertionError('network leak')):
            reply = self.answer('www.lezi.loc', 1)
            self.assertEqual(count(reply), 2)
            self.assertTrue(reply.endswith(IP))
            self.assertEqual(count(self.answer('www.lezi.loc', 5)), 1)
            self.rows.append(('self', 5, 0, 60, b'self.lezi.loc'))
            self.assertEqual(self.answer('self.lezi.loc', 1)[3] & 15, 2)

    def test_external_alias_rebuilds_response(self):
        name = 'www.example.org'
        packet = dns.build_response(34, True, 0, query(name, 1)[12:],
           [rr(b'\xc0\x0c', 1, 60, IP), rr(wire_name('other.org'), 1, 60, IP)])
        self.assertEqual(external_answers(packet, 34, name, 1), [rr(wire_name(name), 1, 60, IP)])
        self.rows.append(('cdn', 5, 0, 60, name.encode()))
        with patch.object(dns, 'forward', side_effect=lambda data,*args:data[:2]+packet[2:]):
            self.assertEqual(count(self.answer('cdn.lezi.loc',1)), 2)
        with self.assertRaises(ValueError):
            external_answers(packet, 34, 'other.org', 1)

    def test_lease_and_malformed_chain_output(self):
        now = time.time()
        self.store.cache['soon.loc'] = (now+5, True, int(now)+5, [('',1,0,120,IP)])
        reply = self.answer('soon.loc', 1)
        self.assertLessEqual(dns.ttl_offsets(reply)[0][1], 5)
        self.assertEqual(self.answer('offline.loc', 1)[3] & 15, 2)
        with self.assertRaises(ValueError):
            decode_zone(b'\xff' * 192)

    def test_service_security_and_unknown_types(self):
        for kind, data in [
            (2, wire_name('ns.example.org')),
            (33, struct.pack('>HHH', 0, 5, 443) + wire_name('svc.lezi.loc')),
            (65, bytes.fromhex('000100000100060268320268330003000201bb')),
            (257, b'\x00\x05issueca.example'),
            (65401, b'\xde\xad\xbe\xef'),
        ]:
            self.rows.append(('app', kind, 0, 60, data))
            reply = self.answer('app.lezi.loc', kind)
            self.assertEqual(count(reply), 1)
            self.assertTrue(reply.endswith(struct.pack('>H', len(data)) + data))
        self.rows.append(('no', 15, 0, 60, b'.'))
        self.assertTrue(self.answer('no.lezi.loc', 15).endswith(b'\x00\x03\x00\x00\x00'))
        for meta in (0, 41, 128, 249, 250, 251, 252, 253, 254, 255, 65535):
            self.assertEqual(self.answer('app.lezi.loc', meta)[3] & 15, 5)

    def test_wildcards_exact_match_and_empty_non_terminals(self):
        self.rows.extend([('*', 1, 0, 90, V6[:4]), ('*.lab', 1, 0, 60, IP),
                          ('real.lab', 16, 0, 60, b'only text')])
        self.assertTrue(self.answer('new.lezi.loc', 1).endswith(V6[:4]))
        self.assertTrue(self.answer('node.a.lab.lezi.loc', 1).endswith(IP))
        self.assertTrue(self.answer('lezi.loc', 1).endswith(IP))
        for name in ('real.lab', 'lab', 'blog', 'v6'):
            reply = self.answer(name + '.lezi.loc', 1)
            self.assertEqual((reply[3] & 15, count(reply)), (0, 0))
        self.assertEqual(self.answer('missing.blog.lezi.loc', 1)[3] & 15, 3)

    def test_dname_synthesizes_cname_only_for_descendants(self):
        self.rows.extend([('old', 39, 0, 90, wire_name('new.lezi.loc')),
                          ('api.new', 1, 0, 60, IP)])
        self.assertEqual(count(self.answer('old.lezi.loc', 39)), 1)
        self.assertEqual(count(self.answer('old.lezi.loc', 1)), 0)
        self.assertEqual(count(self.answer('api.old.lezi.loc', 5)), 2)
        reply = self.answer('api.old.lezi.loc', 1)
        self.assertEqual(count(reply), 3)
        self.assertTrue(reply.endswith(IP))
        self.rows.append(('new', 39, 0, 60, wire_name('old.lezi.loc')))
        self.assertEqual(self.answer('loop.old.lezi.loc', 1)[3] & 15, 2)

    def test_long_txt_chunking_and_udp_truncation(self):
        text = ('公钥' * 330).encode()
        self.rows.append(('_key', 16, 0, 60, text))
        packet = query('_key.lezi.loc', 16)
        reply = dns.handle_query(packet)
        pos, chunks = len(packet) + 12, []
        while pos < len(reply):
            size = reply[pos]
            chunks.append(reply[pos+1:pos+1+size])
            pos += size+1
        self.assertEqual(b''.join(chunks), text)
        self.assertEqual(len(chunks), 8)
        with patch.object(dns, '_slots'), patch('socket.socket') as sock:
            dns._udp_reply(sock, packet, ('127.0.0.1', 9999))
            short = sock.sendto.call_args.args[0]
            self.assertTrue(short[2] & 2)
            self.assertEqual(count(short), 0)
            self.assertEqual(short[12:], packet[12:])

    def test_invalid_embedded_name_cannot_break_other_queries(self):
        self.rows.append(('', 33, 0, 60, b'\0'*6 + b'\xc0\x0c'))
        self.assertEqual(self.answer('lezi.loc', 33)[3] & 15, 2)
        self.assertTrue(self.answer('lezi.loc', 1).endswith(IP))

    def test_single_host_without_custom_zone_config(self):
        with patch.object(dns, 'zones', None), patch.object(dns, 'lookup', return_value=True):
            self.assertEqual(count(self.answer('lezi.loc', 1)), 1)
            self.assertEqual(self.answer('blog.lezi.loc', 1)[3] & 15, 3)


if __name__ == '__main__':
    unittest.main()
