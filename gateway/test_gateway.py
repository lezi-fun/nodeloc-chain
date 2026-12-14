"""Check the standalone gateway views without a node or external network."""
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
                self.assertIn("https://nloc.cc/names?name=alice", page)
            data["holder"] = "0x" + "2" * 40
            page = gateway.status_page("loc", "alice", data)
            self.assertIn("去设置主页链接", page)
            self.assertIn("/address/" + data["holder"], page)

    def test_error_message_stays_plain_text(self):
        page = gateway.error_page("错误", "<bad>", "<b>错误</b>")
        self.assertIn("&lt;bad&gt;", page)
        self.assertIn("&lt;b&gt;错误&lt;/b&gt;", page)


if __name__ == "__main__":
    unittest.main()
