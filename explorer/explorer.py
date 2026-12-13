#!/usr/bin/env python3
"""NodeLoc 轻量区块浏览器：索引本机 geth RPC 到 SQLite + 中文 Web 界面。
仅用 Python 标准库。环境变量：RPC_URL（默认 http://127.0.0.1:8545）、
PORT（默认 18080）、DB_PATH（默认同目录 explorer.db）、BIND（默认 127.0.0.1）。
"""
import html
import json
import os
import re
import sqlite3
import threading
import time
import urllib.request
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, quote

RPC_URL = os.environ.get("RPC_URL", "http://127.0.0.1:8545")
BIND = os.environ.get("BIND", "127.0.0.1")
PORT = int(os.environ.get("PORT", "18080"))
DB_PATH = os.environ.get(
    "DB_PATH", os.path.join(os.path.dirname(os.path.abspath(__file__)), "explorer.db"))
BLOCK_REWARD_WEI = 2 * 10 ** 18
# Reward drops to 0.02 NLOC from height 6500
REWARD_ACTIVATION_HEIGHT = 6500
BLOCK_REWARD_WEI_AFTER = 2 * 10 ** 16
CST = timezone(timedelta(hours=8))

db_lock = threading.Lock()
conn = sqlite3.connect(DB_PATH, check_same_thread=False)
conn.row_factory = sqlite3.Row
conn.executescript("""
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS blocks(
  number INTEGER PRIMARY KEY, hash TEXT, parent_hash TEXT, miner TEXT,
  timestamp INTEGER, gas_used INTEGER, gas_limit INTEGER,
  difficulty TEXT, size INTEGER, tx_count INTEGER, base_fee TEXT);
CREATE TABLE IF NOT EXISTS txs(
  hash TEXT PRIMARY KEY, block_number INTEGER, tx_index INTEGER,
  from_addr TEXT, to_addr TEXT, value TEXT, gas INTEGER,
  gas_price TEXT, effective_gas_price TEXT, gas_used INTEGER,
  status INTEGER, contract_address TEXT, input TEXT, nonce INTEGER, type INTEGER);
CREATE INDEX IF NOT EXISTS idx_txs_block ON txs(block_number);
CREATE INDEX IF NOT EXISTS idx_txs_from ON txs(from_addr);
CREATE INDEX IF NOT EXISTS idx_txs_to ON txs(to_addr);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
""")
conn.commit()


def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(RPC_URL, data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read())
    if "error" in data:
        raise RuntimeError(str(data["error"]))
    return data["result"]


def rpc_batch(calls):
    body = json.dumps([{"jsonrpc": "2.0", "id": i, "method": m, "params": p}
                       for i, (m, p) in enumerate(calls)]).encode()
    req = urllib.request.Request(RPC_URL, data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read())
    out = [None] * len(calls)
    for item in data:
        out[item["id"]] = item.get("result")
    return out


def hx(v):
    return int(v, 16) if isinstance(v, str) and v.startswith("0x") else 0


def meta_get(key, default=None):
    with db_lock:
        row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else default


def index_block(num):
    blk = rpc("eth_getBlockByNumber", [hex(num), True])
    if blk is None:
        return False
    txs = blk.get("transactions") or []
    receipts = []
    if txs:
        receipts = rpc_batch([("eth_getTransactionReceipt", [t["hash"]]) for t in txs])
    with db_lock:
        cur = conn.cursor()
        # 重组处理：父哈希与已索引的上一块不一致时，回退重索引
        if num > 0:
            prev = cur.execute("SELECT hash FROM blocks WHERE number=?", (num - 1,)).fetchone()
            if prev and prev[0] != blk["parentHash"]:
                cur.execute("DELETE FROM txs WHERE block_number>=?", (num - 1,))
                cur.execute("DELETE FROM blocks WHERE number>=?", (num - 1,))
                cur.execute("INSERT OR REPLACE INTO meta VALUES('last_indexed',?)",
                            (str(num - 2),))
                conn.commit()
                return True  # 让外层从回退点继续
        cur.execute("INSERT OR REPLACE INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?,?)", (
            num, blk["hash"], blk["parentHash"], (blk.get("miner") or "").lower(),
            hx(blk["timestamp"]), hx(blk["gasUsed"]), hx(blk["gasLimit"]),
            str(hx(blk.get("difficulty", "0x0"))), hx(blk.get("size", "0x0")),
            len(txs), str(hx(blk.get("baseFeePerGas", "0x0")))))
        cur.execute("DELETE FROM txs WHERE block_number=?", (num,))
        for i, t in enumerate(txs):
            r = receipts[i] or {}
            cur.execute("INSERT OR REPLACE INTO txs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                t["hash"], num, hx(t.get("transactionIndex", "0x0")),
                (t.get("from") or "").lower(),
                (t.get("to") or "").lower() or None,
                str(hx(t.get("value", "0x0"))), hx(t.get("gas", "0x0")),
                str(hx(t.get("gasPrice", "0x0"))),
                str(hx(r.get("effectiveGasPrice", t.get("gasPrice", "0x0")))),
                hx(r.get("gasUsed", "0x0")),
                hx(r["status"]) if r.get("status") is not None else None,
                (r.get("contractAddress") or "").lower() or None,
                t.get("input", "0x"), hx(t.get("nonce", "0x0")),
                hx(t.get("type", "0x0"))))
        cur.execute("INSERT OR REPLACE INTO meta VALUES('last_indexed',?)", (str(num),))
        conn.commit()
    return True


def indexer():
    while True:
        try:
            tip = hx(rpc("eth_blockNumber", []))
            last = int(meta_get("last_indexed", "-1"))
            # 校验已索引 tip 哈希是否仍在主链（防重组后停滞）
            if last > tip:
                with db_lock:
                    conn.execute("DELETE FROM txs WHERE block_number>?", (tip,))
                    conn.execute("DELETE FROM blocks WHERE number>?", (tip,))
                    conn.execute("INSERT OR REPLACE INTO meta VALUES('last_indexed',?)",
                                 (str(tip),))
                    conn.commit()
                last = tip
            while last < tip:
                nxt = last + 1
                index_block(nxt)
                new_last = int(meta_get("last_indexed", "-1"))
                if new_last == last:  # 回退或失败，避免死循环
                    break
                last = new_last
            time.sleep(3)
        except Exception as e:  # noqa: BLE001
            print("indexer error:", e, flush=True)
            time.sleep(5)


def fmt_nloc(wei):
    wei = int(wei)
    sign = "-" if wei < 0 else ""
    wei = abs(wei)
    whole, frac = divmod(wei, 10 ** 18)
    if frac == 0:
        return f"{sign}{whole:,}"
    frac_s = f"{frac:018d}".rstrip("0")
    if len(frac_s) > 8:
        frac_s = frac_s[:8].rstrip("0")
    return f"{sign}{whole:,}.{frac_s}" if frac_s else f"{sign}{whole:,}"


def fmt_gwei(wei):
    v = int(wei) / 1e9
    return f"{v:.4f}".rstrip("0").rstrip(".") + " gwei"


def fmt_time(ts):
    return datetime.fromtimestamp(ts, CST).strftime("%Y-%m-%d %H:%M:%S")


def ago(ts):
    s = max(0, int(time.time()) - ts)
    if s < 60:
        return f"{s} 秒前"
    if s < 3600:
        return f"{s // 60} 分钟前"
    if s < 86400:
        return f"{s // 3600} 小时前"
    return f"{s // 86400} 天前"


def esc(v):
    return html.escape(str(v if v is not None else ""))


def short(h, n=10):
    return h[:n] + "…" + h[-6:] if h and len(h) > n + 7 else (h or "")


CSS = """
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;
 background:#0f1115;color:#e8eaed}
.wrap{max-width:860px;margin:0 auto;padding:20px 14px 40px}
a{color:#8ab4f8;text-decoration:none;word-break:break-all}
a:hover{text-decoration:underline}
h1{font-size:22px;margin:6px 0 2px} h2{font-size:17px;margin:26px 0 10px}
.sub{color:#9aa0a6;font-size:14px;line-height:1.6}
.card{background:#1a1d24;border-radius:14px;padding:16px;margin-top:14px}
.stats{display:flex;gap:12px;flex-wrap:wrap}
.stat{flex:1;min-width:130px;background:#1a1d24;border-radius:14px;padding:14px}
.stat .v{font-size:22px;font-weight:700}.stat .k{color:#9aa0a6;font-size:13px;margin-top:2px}
form.search{display:flex;gap:8px;margin-top:16px}
form.search input{flex:1;min-width:0;padding:13px;border-radius:10px;border:1px solid #3c4048;
 background:#1a1d24;color:#e8eaed;font-size:15px}
form.search button{padding:13px 20px;border:0;border-radius:10px;background:#f6851b;
 color:#fff;font-size:15px;font-weight:600;cursor:pointer}
table{width:100%;border-collapse:collapse;font-size:14px}
td,th{padding:9px 6px;border-top:1px solid #2c3038;text-align:left;vertical-align:top}
th{color:#9aa0a6;font-weight:500;border-top:0}
td.k{color:#9aa0a6;white-space:nowrap;width:110px}
.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px}
.ok{color:#34a853}.err{color:#f28b82}.warn{color:#fdd663}.muted{color:#9aa0a6}
.in{color:#34a853}.out{color:#f28b82}
.pager{margin-top:14px;display:flex;gap:14px}
.foot{text-align:center;color:#5f6368;font-size:13px;margin-top:28px;line-height:1.7}
@media(max-width:560px){td.k{width:84px}.stat .v{font-size:18px}}
"""


def page(title, body):
    return f"""<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)} · NodeLoc 区块浏览器</title><link rel="icon" href="https://nl-rpc.lezi.chat/icon.svg" type="image/svg+xml"><style>{CSS}</style></head>
<body><div class="wrap">
<h1><a href="/" style="color:#e8eaed;display:flex;align-items:center;gap:10px"><img src="https://nl-rpc.lezi.chat/icon.svg" alt="NLOC" style="width:34px;height:34px">NodeLoc 区块浏览器</a></h1>
<div class="sub">社区链测试网 · 代币 NLOC · chainId 20261212 ·
<a href="https://nl-rpc.lezi.chat/add">一键添加网络到钱包</a></div>
<form class="search" action="/search" method="get">
<input name="q" placeholder="搜索地址 / 交易哈希 / 区块号" autocomplete="off">
<button type="submit">搜索</button></form>
{body}
<div class="foot">NodeLoc 社区链 · 测试阶段，NLOC 暂无价值，请勿投入真钱</div>
</div></body></html>"""


def tx_row(t, addr=None):
    direction = ""
    if addr:
        if t["from_addr"] == addr and t["to_addr"] == addr:
            direction = '<span class="warn">自转</span>'
        elif t["to_addr"] == addr:
            direction = '<span class="in">转入</span>'
        else:
            direction = '<span class="out">转出</span>'
    to = t["to_addr"] or t["contract_address"] or "（创建合约）"
    status = "" if t["status"] is None else (
        '<span class="ok">成功</span>' if t["status"] == 1 else '<span class="err">失败</span>')
    return (f'<tr><td class="mono"><a href="/tx/{t["hash"]}">{short(t["hash"])}</a></td>'
            f'<td><a href="/block/{t["block_number"]}">{t["block_number"]:,}</a></td>'
            f'<td class="mono"><a href="/address/{t["from_addr"]}">{short(t["from_addr"])}</a>'
            f' → <a href="/address/{to}">{short(to)}</a></td>'
            f'<td>{fmt_nloc(t["value"])} NLOC {direction}</td><td>{status}</td></tr>')


def tx_table(rows, addr=None):
    if not rows:
        return '<div class="card muted">暂无交易记录</div>'
    head = "<tr><th>交易哈希</th><th>区块</th><th>发送 → 接收</th><th>金额</th><th>状态</th></tr>"
    return f'<div class="card" style="overflow-x:auto"><table>{head}' + \
        "".join(tx_row(t, addr) for t in rows) + "</table></div>"


def home():
    with db_lock:
        last = conn.execute("SELECT MAX(number) FROM blocks").fetchone()[0]
        total_txs = conn.execute("SELECT COUNT(*) FROM txs").fetchone()[0]
        blocks = conn.execute(
            "SELECT * FROM blocks ORDER BY number DESC LIMIT 10").fetchall()
        txs = conn.execute(
            "SELECT * FROM txs ORDER BY block_number DESC, tx_index DESC LIMIT 10").fetchall()
    try:
        tip = hx(rpc("eth_blockNumber", []))
    except Exception:
        tip = last or 0
    brows = "".join(
        f'<tr><td><a href="/block/{b["number"]}">{b["number"]:,}</a></td>'
        f'<td>{ago(b["timestamp"])}<div class="muted">{fmt_time(b["timestamp"])}</div></td>'
        f'<td class="mono"><a href="/address/{b["miner"]}">{short(b["miner"])}</a></td>'
        f'<td>{b["tx_count"]} 笔</td></tr>' for b in blocks)
    body = f"""
<div class="stats" style="margin-top:16px">
 <div class="stat"><div class="v">{tip:,}</div><div class="k">当前区块高度</div></div>
 <div class="stat"><div class="v">{(last or 0):,}</div><div class="k">已索引高度</div></div>
 <div class="stat"><div class="v">{total_txs:,}</div><div class="k">交易总数</div></div>
 <div class="stat"><div class="v">0.02 NLOC</div><div class="k">区块奖励</div></div>
</div>
<h2>最新区块</h2>
<div class="card" style="overflow-x:auto"><table>
<tr><th>区块</th><th>时间</th><th>矿工</th><th>交易</th></tr>{brows}</table></div>
<div class="pager"><a href="/blocks">查看全部区块 →</a></div>
<h2>最新交易</h2>
{tx_table(txs)}
<div class="pager"><a href="/txs">查看全部交易 →</a></div>"""
    return page("首页", body)


def blocks_page(p):
    per = 25
    with db_lock:
        total = conn.execute("SELECT COUNT(*) FROM blocks").fetchone()[0]
        rows = conn.execute("SELECT * FROM blocks ORDER BY number DESC LIMIT ? OFFSET ?",
                            (per, p * per)).fetchall()
    brows = "".join(
        f'<tr><td><a href="/block/{b["number"]}">{b["number"]:,}</a></td>'
        f'<td>{fmt_time(b["timestamp"])}</td>'
        f'<td class="mono"><a href="/address/{b["miner"]}">{short(b["miner"])}</a></td>'
        f'<td>{b["tx_count"]} 笔</td><td>{b["gas_used"]:,}</td></tr>' for b in rows)
    pager = ""
    if p > 0:
        pager += f'<a href="/blocks?page={p-1}">← 更新</a>'
    if (p + 1) * per < total:
        pager += f'<a href="/blocks?page={p+1}">更早 →</a>'
    return page("区块列表", f'<h2>区块（共 {total:,} 个）</h2>'
                f'<div class="card" style="overflow-x:auto"><table>'
                f'<tr><th>区块</th><th>时间</th><th>矿工</th><th>交易</th><th>Gas 用量</th></tr>'
                f'{brows}</table></div><div class="pager">{pager}</div>')


def txs_page(p):
    per = 25
    with db_lock:
        total = conn.execute("SELECT COUNT(*) FROM txs").fetchone()[0]
        rows = conn.execute(
            "SELECT * FROM txs ORDER BY block_number DESC, tx_index DESC LIMIT ? OFFSET ?",
            (per, p * per)).fetchall()
    pager = ""
    if p > 0:
        pager += f'<a href="/txs?page={p-1}">← 更新</a>'
    if (p + 1) * per < total:
        pager += f'<a href="/txs?page={p+1}">更早 →</a>'
    return page("交易列表", f'<h2>交易（共 {total:,} 笔）</h2>{tx_table(rows)}'
                f'<div class="pager">{pager}</div>')


def block_page(key):
    with db_lock:
        if re.fullmatch(r"0x[0-9a-fA-F]{64}", key):
            b = conn.execute("SELECT * FROM blocks WHERE hash=?", (key.lower(),)).fetchone()
        else:
            b = conn.execute("SELECT * FROM blocks WHERE number=?", (int(key),)).fetchone()
        if not b:
            return None
        txs = conn.execute("SELECT * FROM txs WHERE block_number=? ORDER BY tx_index",
                           (b["number"],)).fetchall()
    fees = sum(int(t["effective_gas_price"] or 0) * (t["gas_used"] or 0) for t in txs)
    reward = 0 if b["number"] == 0 else (BLOCK_REWARD_WEI_AFTER if b["number"] >= REWARD_ACTIVATION_HEIGHT else BLOCK_REWARD_WEI)
    prev_link = f'<a href="/block/{b["number"]-1}">← 上一块</a>' if b["number"] > 0 else ""
    body = f"""
<h2>区块 #{b["number"]:,}</h2>
<div class="card"><table>
<tr><td class="k">区块哈希</td><td class="mono">{esc(b["hash"])}</td></tr>
<tr><td class="k">父哈希</td><td class="mono">{esc(b["parent_hash"])}</td></tr>
<tr><td class="k">时间</td><td>{fmt_time(b["timestamp"])}（{ago(b["timestamp"])}）</td></tr>
<tr><td class="k">矿工</td><td class="mono"><a href="/address/{b["miner"]}">{esc(b["miner"])}</a></td></tr>
<tr><td class="k">区块奖励</td><td>{fmt_nloc(reward)} NLOC
 <span class="muted">+ 交易手续费 {fmt_nloc(fees)} NLOC</span></td></tr>
<tr><td class="k">交易数</td><td>{b["tx_count"]} 笔</td></tr>
<tr><td class="k">Gas 用量</td><td>{b["gas_used"]:,} / {b["gas_limit"]:,}</td></tr>
<tr><td class="k">难度</td><td>{int(b["difficulty"]):,}</td></tr>
<tr><td class="k">大小</td><td>{b["size"]:,} 字节</td></tr>
</table></div>
<div class="pager">{prev_link}<a href="/block/{b["number"]+1}">下一块 →</a></div>
<h2>区块内交易</h2>
{tx_table(txs)}"""
    return page(f'区块 #{b["number"]}', body)


def tx_page(txhash):
    with db_lock:
        t = conn.execute("SELECT * FROM txs WHERE hash=?", (txhash.lower(),)).fetchone()
        blk = None
        if t:
            blk = conn.execute("SELECT * FROM blocks WHERE number=?",
                               (t["block_number"],)).fetchone()
    if not t:
        # 未索引到时直查 RPC（刚上链的交易）
        try:
            raw = rpc("eth_getTransactionByHash", [txhash])
        except Exception:
            raw = None
        if not raw or raw.get("blockNumber") is None:
            return None
        index_block(hx(raw["blockNumber"]))
        return tx_page(txhash)
    fee = int(t["effective_gas_price"] or 0) * (t["gas_used"] or 0)
    to = t["to_addr"] or t["contract_address"] or "（创建合约）"
    status = ('<span class="ok">成功</span>' if t["status"] == 1
              else '<span class="err">失败</span>' if t["status"] == 0 else "未知")
    inp = t["input"] or "0x"
    inp_disp = inp if len(inp) <= 202 else inp[:202] + f"…（共 {(len(inp)-2)//2} 字节）"
    body = f"""
<h2>交易详情</h2>
<div class="card"><table>
<tr><td class="k">交易哈希</td><td class="mono">{esc(t["hash"])}</td></tr>
<tr><td class="k">状态</td><td>{status}</td></tr>
<tr><td class="k">所在区块</td><td><a href="/block/{t["block_number"]}">{t["block_number"]:,}</a>
 <span class="muted">{fmt_time(blk["timestamp"]) if blk else ""}</span></td></tr>
<tr><td class="k">发送方</td><td class="mono"><a href="/address/{t["from_addr"]}">{esc(t["from_addr"])}</a></td></tr>
<tr><td class="k">接收方</td><td class="mono"><a href="/address/{to}">{esc(to)}</a></td></tr>
<tr><td class="k">金额</td><td><b>{fmt_nloc(t["value"])} NLOC</b></td></tr>
<tr><td class="k">手续费</td><td>{fmt_nloc(fee)} NLOC
 <span class="muted">（gas {t["gas_used"]:,} × {fmt_gwei(t["effective_gas_price"] or 0)}）</span></td></tr>
<tr><td class="k">Gas 上限</td><td>{t["gas"]:,}</td></tr>
<tr><td class="k">Nonce</td><td>{t["nonce"]}</td></tr>
<tr><td class="k">类型</td><td>{t["type"]}</td></tr>
<tr><td class="k">输入数据</td><td class="mono">{esc(inp_disp)}</td></tr>
</table></div>"""
    return page("交易详情", body)


def address_page(addr, p):
    addr = addr.lower()
    per = 50
    with db_lock:
        total = conn.execute(
            "SELECT COUNT(*) FROM txs WHERE from_addr=? OR to_addr=?",
            (addr, addr)).fetchone()[0]
        rows = conn.execute(
            "SELECT * FROM txs WHERE from_addr=? OR to_addr=? "
            "ORDER BY block_number DESC, tx_index DESC LIMIT ? OFFSET ?",
            (addr, addr, per, p * per)).fetchall()
        mined = conn.execute("SELECT COUNT(*) FROM blocks WHERE miner=?",
                             (addr,)).fetchone()[0]
    try:
        balance = hx(rpc("eth_getBalance", [addr, "latest"]))
        nonce = hx(rpc("eth_getTransactionCount", [addr, "latest"]))
        code = rpc("eth_getCode", [addr, "latest"])
        is_contract = code not in ("0x", "0x0", None)
    except Exception:
        balance, nonce, is_contract = None, None, False
    pager = ""
    if p > 0:
        pager += f'<a href="/address/{addr}?page={p-1}">← 更新</a>'
    if (p + 1) * per < total:
        pager += f'<a href="/address/{addr}?page={p+1}">更早 →</a>'
    bal = f"{fmt_nloc(balance)} NLOC" if balance is not None else "查询失败"
    body = f"""
<h2>{'合约地址' if is_contract else '地址'}</h2>
<div class="card"><table>
<tr><td class="k">地址</td><td class="mono">{esc(addr)}</td></tr>
<tr><td class="k">余额</td><td><b>{bal}</b></td></tr>
<tr><td class="k">发出交易数</td><td>{nonce if nonce is not None else '—'}（nonce）</td></tr>
<tr><td class="k">相关交易</td><td>{total:,} 笔（转入 + 转出）</td></tr>
<tr><td class="k">挖出区块</td><td>{mined:,} 个</td></tr>
</table></div>
<h2>转账记录</h2>
{tx_table(rows, addr=addr)}
<div class="pager">{pager}</div>"""
    return page("地址", body)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_html(self, body, code=200):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def redirect(self, loc):
        self.send_response(302)
        self.send_header("Location", loc)
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        q = parse_qs(u.query)
        try:
            p = max(0, int(q.get("page", ["0"])[0]))
        except ValueError:
            p = 0
        try:
            if path == "/":
                self.send_html(home())
            elif path == "/blocks":
                self.send_html(blocks_page(p))
            elif path == "/txs":
                self.send_html(txs_page(p))
            elif path == "/search":
                query = (q.get("q", [""])[0]).strip()
                if re.fullmatch(r"0x[0-9a-fA-F]{40}", query):
                    self.redirect("/address/" + query.lower())
                elif re.fullmatch(r"0x[0-9a-fA-F]{64}", query):
                    with db_lock:
                        is_tx = conn.execute("SELECT 1 FROM txs WHERE hash=?",
                                             (query.lower(),)).fetchone()
                    self.redirect(("/tx/" if is_tx else "/block/") + query.lower())
                elif re.fullmatch(r"\d+", query):
                    self.redirect("/block/" + query)
                else:
                    self.send_html(page("搜索", '<div class="card">没认出这个查询，'
                                        '请输入地址（0x + 40 位）、交易哈希（0x + 64 位）'
                                        '或区块号。</div>'), 400)
            elif path.startswith("/address/"):
                addr = path.split("/")[2]
                if not re.fullmatch(r"0x[0-9a-fA-F]{40}", addr):
                    self.send_html(page("地址", '<div class="card">地址格式不对。</div>'), 400)
                else:
                    self.send_html(address_page(addr, p))
            elif path.startswith("/tx/"):
                result = tx_page(path.split("/")[2])
                self.send_html(result or page(
                    "交易", '<div class="card">没找到这笔交易，可能还没上链，稍后再查。</div>'),
                    200 if result else 404)
            elif path.startswith("/block/"):
                key = path.split("/")[2]
                if not (key.isdigit() or re.fullmatch(r"0x[0-9a-fA-F]{64}", key)):
                    self.send_html(page("区块", '<div class="card">区块号格式不对。</div>'), 400)
                else:
                    result = block_page(key)
                    self.send_html(result or page(
                        "区块", '<div class="card">没找到这个区块，可能还没挖出来或未索引。</div>'),
                        200 if result else 404)
            elif path == "/api/status":
                with db_lock:
                    last = conn.execute("SELECT MAX(number) FROM blocks").fetchone()[0]
                    total_txs = conn.execute("SELECT COUNT(*) FROM txs").fetchone()[0]
                data = json.dumps({"indexed_height": last, "total_txs": total_txs}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            else:
                self.send_html(page("404", '<div class="card">页面不存在，'
                                    '<a href="/">回首页</a>。</div>'), 404)
        except Exception as e:  # noqa: BLE001
            print("handler error:", e, flush=True)
            try:
                self.send_html(page("出错", '<div class="card">服务器开小差了，稍后刷新。</div>'), 500)
            except Exception:
                pass


if __name__ == "__main__":
    threading.Thread(target=indexer, daemon=True).start()
    print(f"NodeLoc explorer on {BIND}:{PORT}, rpc={RPC_URL}, db={DB_PATH}", flush=True)
    ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
