"""Check the standalone gateway views without a node or external network."""
import json
from pathlib import Path
import threading
from http.client import HTTPConnection
import unittest
from unittest.mock import patch

import gateway


class GatewayViews(unittest.TestCase):
    def test_names_link_keeps_custom_origin_and_query(self):
        with patch.object(gateway, "NAMES_URL", "https://example.org/names?theme=test#form"):
            button = gateway.names_button("管理", "alice")
        self.assertIn('href="https://example.org/names?theme=test&amp;name=alice#form"', button)

    def test_status_pages_open_the_matching_label(self):
        data = dict(holder=gateway.ZERO_ADDRESS, expiry=0, price_wei=100*10**18,
                    record_invalid=False)
        with patch.object(gateway, "NAMES_URL", "https://nloc.cc/names"):
            for namespace in ("loc", "nodeloc"):
                page = gateway.status_page(namespace, "alice", data)
                self.assertIn("alice." + namespace, page)
                self.assertIn("https://nloc.cc/names?name=alice." + namespace, page)
            data["holder"] = "0x" + "2" * 40
            page = gateway.status_page("loc", "alice", data)
            self.assertIn("去设置主页链接", page)
            self.assertIn("/address/" + data["holder"], page)

    def test_deployment_matches_default_resolver(self):
        path = Path(__file__).resolve().parents[1] / "contracts" / "deployment-resolver.json"
        deployed = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(gateway.DEFAULT_REGISTRAR, deployed["registrar"])
        self.assertEqual(gateway.DEFAULT_RESOLVER, deployed["contract"])

    @patch.object(gateway, "DOMAIN_NFT_ADDRESS", "")
    def test_redirect_uses_abi_for_each_namespace(self):
        server = gateway.ThreadingHTTPServer(("127.0.0.1", 0), gateway.Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        target = "https://dweb.link/ipns/example.org/"
        with patch.object(gateway, "_cache", {}), patch.object(
                gateway, "RESOLVER_ADDRESS", gateway.DEFAULT_RESOLVER):
            for host, ns in (("alice.nloc.cc", 1), ("alice_nl.nloc.cc", 0)):
                response = [gateway._word(1)]
                if ns == 1:
                    response.append(gateway._word(2000000000))
                response.append(gateway.encode_string_arg(target))
                with patch.object(gateway, "eth_call", side_effect=response) as call:
                    client = HTTPConnection(*server.server_address, timeout=3)
                    try:
                        client.request("GET", "/", headers={"Host": host})
                        r = client.getresponse()
                        r.read()
                        self.assertEqual(302, r.status)
                        self.assertEqual(target, r.getheader("Location"))
                        self.assertEqual("no-store", r.getheader("Cache-Control"))
                        call.assert_called_with(gateway.DEFAULT_RESOLVER, "0x6927a30a" +
                                                gateway.encode_uint8_string_args(ns, "alice").hex())
                    finally:
                        client.close()

    @patch.object(gateway, "DOMAIN_NFT_ADDRESS", "0x" + "a" * 40)
    @patch.object(gateway, "RESOLVER_ADDRESS", gateway.DEFAULT_RESOLVER)
    def test_wrapped_name_shows_token_holder_and_keeps_resolver_link(self):
        vault = gateway._word(11)
        owner = gateway._word(22)
        info = owner + gateway._word(1) + vault + gateway._word(0)
        target = "https://example.org/"
        responses = [vault, gateway._word(2000000000), info, gateway.encode_string_arg(target)]
        with patch.object(gateway, "_cache", {}), patch.object(gateway, "eth_call", side_effect=responses) as call:
            data = gateway.lookup("loc", "alice")
        self.assertEqual(data["holder"], gateway.decode_address(owner))
        self.assertEqual(data["record_url"], target)
        expected = gateway._word(1) + gateway._word(96) + gateway._word(0) + gateway.encode_string_arg("alice")[32:]
        self.assertEqual(call.call_args_list[2].args, (gateway.DOMAIN_NFT_ADDRESS, "0x571708f8" + expected.hex()))

    @patch.object(gateway, "DOMAIN_NFT_ADDRESS", "0x" + "b" * 40)
    @patch.object(gateway, "RESOLVER_ADDRESS", gateway.DEFAULT_RESOLVER)
    def test_invalid_nft_binding_stops_startup(self):
        registrar = gateway._word(int(gateway.REGISTRAR_ADDRESS, 16))
        with patch.object(gateway, "eth_call", side_effect=[registrar, gateway._word(1)]):
            with self.assertRaisesRegex(SystemExit, "不一致"):
                gateway._check_config()

    def test_disallow_loops_and_unsafe_redirects(self):
        for url in ("https://alice.nloc.cc./", "http://alice.loc", "https://ALICE.loc.lezi.chat"):
            self.assertTrue(gateway.points_to_self(url, "loc", "alice"))
        self.assertFalse(gateway.points_to_self("https://alice_nl.nloc.cc", "loc", "alice"))
        for url in ("javascript:foo", "https://@example.com", "https://a.com/\r\nx",
                    "https://example.com/" + "a" * 512):
            self.assertFalse(gateway.valid_record_url(url))

    def test_chain_content_and_dns_redirects(self):
        import ipaddress
        ip = lambda a: ipaddress.ip_address(a).packed
        ip4 = ("", 1, 0, 60, ip("1.1.1.1"))
        ip6 = ("", 28, 0, 60, ip("2606:4700:4700::1111"))
        self.assertEqual(gateway.zone_target("dns", [ip6, ip4]), "http://1.1.1.1/")
        self.assertEqual(gateway.zone_target("dns", [ip6]), "http://[2606:4700:4700::1111]/")
        for bad in ["127.0.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "224.1.2.3",
                    "::1", "::ffff:127.0.0.1", "fc00::1"]:
            with self.assertRaises(ValueError):
                gateway.zone_target("dns", [("", 28 if ":" in bad else 1, 0, 60, ip(bad))])
        self.assertEqual(gateway.zone_target("ipns://example.org/a b?q=2&v=3", [ip4]),
                         "https://dweb.link/ipns/example.org/a%20b?q=2&v=3")
        for bad in ["ipfs://bad", "ipns://example.org/%2e./outside", "ar://bad", "https://example.org"]:
            with self.assertRaises(ValueError):
                gateway.zone_target(bad, [])

    def test_error_message_stays_plain_text(self):
        page = gateway.error_page("错误", "<bad>", "<b>错误</b>")
        self.assertIn("&lt;bad&gt;", page)
        self.assertIn("&lt;b&gt;错误&lt;/b&gt;", page)


if __name__ == "__main__":
    unittest.main()
