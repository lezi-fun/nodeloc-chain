"""HTTP smoke tests. Run from the repository: python3 -m unittest discover -s explorer."""
from http.client import HTTPConnection
import importlib.util
import json
import os
from pathlib import Path
import threading
import time
import unittest
from unittest.mock import patch

ADDRESS = "0x" + "1" * 40
RECIPIENT = "0x" + "2" * 40
TRANSACTION = "0x" + "3" * 64
BLOCK = "0x" + "4" * 64


def fixture():
    """Run the real handler against an in-memory SQLite DB and a deterministic RPC stub."""
    spec = importlib.util.spec_from_file_location(
        "fixture_explorer", Path(__file__).with_name("explorer.py"))
    app = importlib.util.module_from_spec(spec)
    with patch.dict(os.environ, {"DB_PATH": ":memory:"}):
        spec.loader.exec_module(app)

    def rpc(method, _params):
        return {"eth_blockNumber": hex(6526), "eth_getBalance": hex(4 * 10**18),
                "eth_getCode": "0x", "eth_getTransactionCount": "0x1",
                "eth_getTransactionByHash": None}[method]
    app.rpc = rpc
    now = int(time.time())
    for height in range(6500, 6527):
        h = BLOCK if height == 6526 else f"0x{height:064x}"
        app.conn.execute("INSERT INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                         (height, h, "0x" + "0" * 64, ADDRESS,
                          now - (6526-height)*15, 21000, 30000000, "900", 160,
                          1 if height == 6526 else 0, "1"))
    app.conn.execute("INSERT INTO txs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                     (TRANSACTION, 6526, 0, ADDRESS, RECIPIENT, str(10**18),
                      21000, "1", "1", 21000, 1, None, "0x", 0, 2))
    app.conn.commit()
    return app


class ExplorerHTTP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = fixture()
        cls.server = cls.app.ThreadingHTTPServer(("127.0.0.1", 0), cls.app.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.thread.join()
        cls.server.server_close()
        cls.app.conn.close()

    def get(self, path):
        http = HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            http.request("GET", path)
            response = http.getresponse()
            return response.status, dict(response.getheaders()), response.read().decode()
        finally:
            http.close()

    def test_overview(self):
        status, _, page = self.get("/")
        self.assertEqual(200, status)
        for text in ("节点已连接", "6,526", "0.02", "最新区块", "最新交易", "aria-label"):
            self.assertIn(text, page)

    def test_index_remains_visible_when_rpc_is_unavailable(self):
        with patch.object(self.app, "rpc", side_effect=OSError("offline")):
            status, _, page = self.get("/")
        self.assertEqual(200, status)
        self.assertIn("节点暂不可用", page)
        self.assertIn("6,526", page)

    def test_lists_and_pagination(self):
        self.assertIn('href="/blocks?page=1"', self.get("/blocks")[2])
        self.assertIn('/block/6500', self.get("/blocks?page=1")[2])
        self.assertIn(TRANSACTION, self.get("/txs")[2])

    def test_linked_details(self):
        for path, contents in ((f"/tx/{TRANSACTION}", ("成功", TRANSACTION, ADDRESS)),
                               ("/block/6526", ("6,526", TRANSACTION, BLOCK)),
                               (f"/block/{BLOCK}", ("父哈希", BLOCK)),
                               (f"/address/{ADDRESS}", ("4 NLOC", "转出", ADDRESS)),
                               (f"/address/{RECIPIENT}", ("转入", RECIPIENT))):
            with self.subTest(path=path):
                code, _, page = self.get(path)
                self.assertEqual(200, code)
                for expected in contents:
                    self.assertIn(expected, page)

    def test_search_routing(self):
        for query, target in (("6526", "/block/6526"), (ADDRESS, "/address/"+ADDRESS),
                              (TRANSACTION, "/tx/"+TRANSACTION), (BLOCK, "/block/"+BLOCK)):
            code, headers, _ = self.get("/search?q="+query)
            self.assertEqual((302, target), (code, headers.get("Location")))

    def test_live_dashboard_is_linked_and_uses_measured_intervals(self):
        with patch.object(self.app, "_overview_cache", None):
            code, headers, data = self.get("/api/overview")
            self.assertEqual(code, 200)
            self.assertEqual(headers.get("Cache-Control"), "no-store")
            dashboard = json.loads(data)
            self.assertEqual(dashboard["chart"].count('class="bar"'), 26)
            self.assertIn("15.0 秒", dashboard["chart"])
            self.assertIn('href="/block/6526"', dashboard["chart"])
            self.assertIn(f'href="/tx/{TRANSACTION}"', dashboard["activity"])
            self.assertEqual(10, dashboard["activity"].count('class="glyph"'))
            self.assertIn("高度一致", dashboard["node-state"])
            self.assertIn("6,526", dashboard["stats"])

    def test_chart_ignores_index_gaps(self):
        self.assertIn("等待连续区块", self.app.interval_chart([]))
        blocks = [{"number": n, "timestamp": t} for n, t in [(8, 90), (7, 82), (5, 58)]]
        chart = self.app.interval_chart(blocks)
        self.assertIn("8.0 秒", chart)
        self.assertEqual(1, chart.count('class="bar"'))

    def test_tip_navigation_and_precise_fees(self):
        self.assertNotIn("下一块 →", self.get("/block/6526")[2])
        self.assertIn("下一块 →", self.get("/block/6525")[2])
        page = self.get("/tx/" + TRANSACTION)[2]
        self.assertIn("0.000000000000021 NLOC", page)
        self.assertIn("0.000000001 gwei", page)
        self.assertEqual("0.000000000000000001", self.app.fmt_nloc(1))

    def test_search_pasted_labels_and_invalid_input(self):
        self.assertEqual("/block/6526", self.get("/search?q=%236%2C526")[1]["Location"])
        for path in ("/block/" + "9"*30, "/tx/xyz", "/search?q=1%2C2"):
            self.assertEqual(self.get(path)[0], 400, path)
        self.assertEqual(200, self.get("/blocks?page=" + "9"*22)[0])

    def test_pending_lookup_does_not_change_index(self):
        path = "/tx/0x" + "a" * 64
        for height, message in ((None, "等待打包"), ("0x2000", "等待本地索引")):
            with patch.object(self.app, "rpc", return_value={"blockNumber": height}), \
                    patch.object(self.app, "index_block") as index:
                code, _, page = self.get(path)
                self.assertEqual(200, code)
                self.assertIn(message, page)
                index.assert_not_called()

    def test_known_address_label(self):
        code, _, page = self.get("/address/0x32348431b942d93bc05a731881679fd1854b322a")
        self.assertEqual(200, code)
        self.assertIn("社区金库", page)

    def test_errors_and_status_api(self):
        self.assertEqual(400, self.get("/search?q=wrong")[0])
        self.assertEqual(404, self.get("/no-such-page")[0])
        self.assertEqual(404, self.get("/block/8999")[0])
        self.assertEqual(404, self.get("/tx/0x"+"a"*64)[0])
        code, headers, body = self.get("/api/status")
        self.assertEqual(200, code)
        self.assertEqual("application/json", headers["Content-Type"])
        self.assertEqual({"indexed_height": 6526, "total_txs": 1}, json.loads(body))


if __name__ == "__main__":
    unittest.main()
