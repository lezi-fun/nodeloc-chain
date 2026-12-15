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
from urllib.parse import urlparse, parse_qs

RPC_URL = os.environ.get("RPC_URL", "http://127.0.0.1:8545")
BIND = os.environ.get("BIND", "127.0.0.1")
PORT = int(os.environ.get("PORT", "18080"))
DB_PATH = os.environ.get(
    "DB_PATH", os.path.join(os.path.dirname(os.path.abspath(__file__)), "explorer.db"))
BLOCK_REWARD_WEI = 2 * 10 ** 18
# Reward: 2 NLOC before 6500, 0.02 from 6500, 0.1 from 33000
REWARD_ACTIVATION_HEIGHT = 6500
BLOCK_REWARD_WEI_AFTER = 2 * 10 ** 16
REWARD_INCREASE_HEIGHT = 33000
BLOCK_REWARD_WEI_INCREASED = 10 ** 17


def block_reward_wei(height):
    if height >= REWARD_INCREASE_HEIGHT:
        return BLOCK_REWARD_WEI_INCREASED
    if height >= REWARD_ACTIVATION_HEIGHT:
        return BLOCK_REWARD_WEI_AFTER
    return BLOCK_REWARD_WEI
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
CREATE INDEX IF NOT EXISTS idx_txs_contract ON txs(contract_address);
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
    return f"{sign}{whole:,}.{frac_s}"


def fmt_gwei(wei):
    whole, fraction = divmod(int(wei), 10**9)
    return f"{whole}.{fraction:09d}".rstrip("0").rstrip(".") + " gwei"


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
:root{color-scheme:dark;--bg:#0b1116;--panel:#111b22;--panel-2:#142129;--edge:#273840;--text:#eef5f2;--muted:#9dafb6;--accent:#6de2c3;--ink:#0b201a;--rose:#ffaaa5;--gold:#f4d48f;--radius:18px}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:.22em}
a,button,input{-webkit-tap-highlight-color:transparent}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
button,input{font:inherit}
button{cursor:pointer}
.wrap{width:min(1232px,calc(100% - 56px));margin-inline:auto}
.skip{position:absolute;z-index:8;top:8px;left:8px;transform:translateY(-180%);background:var(--accent);color:var(--ink);padding:8px 12px;border-radius:8px}
.skip:focus{transform:none}
.topbar{border-bottom:1px solid var(--edge);background:#0e1a1e}
.topbar .wrap{display:flex;min-height:72px;align-items:center;gap:26px}
.brand{display:flex;align-items:center;gap:11px;color:var(--text);font-size:20px;font-weight:800;white-space:nowrap}
.brand img{width:31px;height:31px}
.brand span{display:block;font-size:10px;color:var(--muted);font-weight:650;line-height:1.2;letter-spacing:.14em}
.nav{display:flex;gap:4px;margin-left:auto}
.nav a,.wallet{color:var(--muted);border-radius:9px;padding:8px 11px;white-space:nowrap}
.nav a[aria-current=page]{background:#17332d;color:var(--accent);font-weight:650}
.wallet{color:var(--text);border:1px solid var(--edge)}
main{padding:28px 0 42px}
.hero{position:relative;isolation:isolate;overflow:hidden;border:1px solid #31564d;border-radius:24px;padding:clamp(20px,4vw,52px);background:radial-gradient(ellipse at 85% 0%,#235142 0%,transparent 63%),linear-gradient(140deg,#132d2b,#101c23 75%)}
.hero:after{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;background:repeating-linear-gradient(90deg,transparent 0 39px,#a2f5d40a 39px 40px),repeating-linear-gradient(0deg,transparent 0 39px,#a2f5d40a 39px 40px);mask-image:linear-gradient(90deg,transparent 35%,black)}
.eyebrow{margin:0;color:var(--accent);font:700 11px/1.3 ui-monospace,monospace;letter-spacing:.13em}
.badge{display:inline-flex;align-items:center;gap:7px;padding:4px 9px;border-radius:999px;border:1px solid #407868;background:#15362e;color:#a4eed3;font-size:12px;font-weight:650;white-space:nowrap}
.badge:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.badge.offline{background:#3c3020;color:var(--gold);border-color:#6a5634}
h1,h2,p{margin-top:0}
h1{font-size:clamp(30px,5vw,52px);line-height:1.12;letter-spacing:-.045em;margin:10px 0 12px}
h2{font-size:21px;line-height:1.35;margin:25px 0 12px}
.hero p:not(.eyebrow){color:#b8d0cb;margin-bottom:16px}
.hero-head{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
form.search{display:flex;gap:8px;align-items:center;max-width:760px}
form.search input{flex:1;min-width:0;width:0;min-height:47px;padding:11px 14px;border:1px solid #47645f;border-radius:11px;background:#0a171b;color:var(--text)}
form.search input::placeholder{color:#a1b9b7;opacity:1}
form.search button{min-height:47px;padding:8px 21px;border:1px solid transparent;border-radius:11px;color:var(--ink);background:var(--accent);font-weight:800;white-space:nowrap}
form.search button:hover{background:#a4f4d7}
.command{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:25px}
.command .search{flex:1;min-width:min(100%,360px)}
.crumb{color:var(--muted);font-size:13px;min-width:120px}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px;margin:18px 0 27px}
.stat,.card,.panel{min-width:0;border:1px solid var(--edge);border-radius:var(--radius);background:var(--panel)}
.stat{padding:15px 17px;position:relative}
.stat .v{font-size:clamp(17px,2.7vw,27px);font-weight:780;line-height:1.3;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.stat .k{color:var(--muted);font-size:13px;margin-bottom:4px}
.stat small{font-size:.57em;color:var(--accent);font-weight:630}
.activity{display:grid;align-items:start;gap:14px;grid-template-columns:minmax(0,1fr)}
.panel h2{margin:3px 0 0}
.panel-head{display:flex;gap:12px;justify-content:space-between;align-items:center;padding:16px 19px;border-bottom:1px solid var(--edge)}
.panel-head a{white-space:nowrap;font-size:13px}
.card{padding:0 15px;margin-top:12px}
.panel>.card{border:0;border-radius:0;margin:0;padding:0 13px;background:none}
.panel .empty{padding:16px 19px}
.table-region{overflow:auto;scrollbar-color:#426e62 var(--panel)}
.table-region:focus-visible{outline-offset:-3px}
table{width:100%;border-collapse:collapse;font-size:14px;text-align:left}
.list-table{min-width:540px}
.list-table .mono{white-space:nowrap}
td,th{padding:11px 9px;border-bottom:1px solid var(--edge);text-align:left;vertical-align:middle}
.list-table tbody tr:hover{background:#18302e}
th{color:var(--muted);font-weight:600;font-size:12px}
tbody tr:last-child td,tbody tr:last-child th{border-bottom:0}
.detail{table-layout:fixed}
.detail td,.detail th{padding:13px 9px}
.detail th{width:145px;color:var(--muted);font-weight:600;text-align:left}
.detail td{overflow-wrap:anywhere}
.detail .mono a{overflow-wrap:anywhere}
.mono{font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;font-variant-numeric:tabular-nums}
.num{font-variant-numeric:tabular-nums;white-space:nowrap}
.route-pair{display:flex;align-items:center;gap:7px;white-space:nowrap}
.tag{display:inline-block;padding:3px 8px;border-radius:8px;background:#26383b;font-size:12px;line-height:1.3;white-space:nowrap}
.ok,.in{color:var(--accent);background:#153a2f}.err,.out{color:var(--rose);background:#3b292d}.warn{color:var(--gold);background:#3c3020}
.muted,.sub{color:var(--muted)}
.empty,.notice{padding:15px 18px;color:var(--muted);overflow-wrap:anywhere}
.notice p{margin:10px 0}
.pager{margin-top:14px;display:flex;flex-wrap:wrap;gap:8px}
.pager:empty{display:none}
.pager a,.copy{display:inline-block;padding:6px 10px;background:#172a2d;border:1px solid var(--edge);border-radius:8px;color:var(--accent);font:600 12px/1.4 system-ui,sans-serif}
.copy{margin-inline-start:8px;vertical-align:middle}
.foot{border-top:1px solid var(--edge);padding:20px 0 28px;color:var(--muted);font-size:12px}
.foot .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 20px}
.foot a{color:var(--text)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(max-width:690px){
 .wrap{width:calc(100% - 28px)}.topbar .wrap{flex-wrap:wrap;gap:6px 10px;padding:12px 0 7px}
 .brand{font-size:17px}.nav{order:3;margin:0 0 0 -8px;width:100%}.nav a{padding:7px 9px;font-size:14px}
 .wallet{margin-left:auto;padding:6px 8px;font-size:12px}
 main{padding-top:16px}.stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
 .stat{padding:12px}.command{gap:4px}.command form{order:2}
 .detail th{width:94px}.detail td,.detail th{padding:10px 5px}
 .panel-head{padding:12px 13px}.panel>.card{padding:0 8px}
 form.search button{padding:8px 12px}
}

.brand img,.nav a,.wallet,.pager a,button,.feed-row,.stat,.bar{transition:transform .2s ease,color .2s,background-color .2s,border-color .2s}
.topbar{background:var(--bg)}
.hero{display:grid;grid-template-columns:minmax(0,1.54fr) minmax(270px,1fr);align-items:center;gap:clamp(24px,5vw,70px);padding:clamp(24px,3.5vw,42px)}
.hero h1{font-size:clamp(32px,4vw,48px);margin:15px 0 23px}
.hero .eyebrow{letter-spacing:.09em}
.hero .search input{font-size:16px}
.chart{border:1px solid #49786a77;background:linear-gradient(140deg,#173832ad,#0a1b20cb);padding:17px 19px;border-radius:15px}
.chart-title,.axis,.update,.live-actions,.feed-row,.feed-bottom,.feed-top{display:flex;align-items:center;justify-content:space-between;gap:10px}
.chart-title{color:#bad7cb;font-size:13px}
.chart-title b{color:var(--accent);font-size:22px;font-variant-numeric:tabular-nums}
.bars{display:flex;gap:3px;align-items:end;position:relative;height:78px;margin:10px 0 6px;
 background:repeating-linear-gradient(0deg,#85dec324 0 1px,transparent 1px 26px)}
.bar{height:100%;display:flex;align-items:end;flex:1;min-width:0}
.bar i{display:block;width:100%;min-height:2px;background:linear-gradient(#77e8c5,#2b816d);border-radius:3px 3px 0 0;transform-origin:bottom}
.bar:last-child i,.bar:is(:hover,:focus) i{background:linear-gradient(#ffd294,#d99644)}
.axis{font-size:11px;color:#abbfbc;font-variant-numeric:tabular-nums}
.update{margin:17px 0 0;flex-wrap:wrap;font-size:13px;color:var(--muted)}
.live-actions{margin-left:auto;flex-wrap:wrap;gap:7px}
.live-actions button{color:var(--accent);border-radius:8px;font-size:13px;padding:5px 12px;background:var(--panel);border:1px solid var(--edge)}
.live-actions button:hover,.pager a:hover,.copy:hover{border-color:#4e907d}
.stats{margin:12px 0 22px}
.stat{background:linear-gradient(115deg,#14232a,var(--panel) 72%);padding:18px 20px}
.stat .k{display:flex;align-items:center;justify-content:space-between;gap:6px}
.stat svg,.glyph svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round;color:var(--accent)}
.stat .v{letter-spacing:-.025em}
.activity{grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
.panel{overflow:hidden}
.panel-head{padding:20px 22px}
.feed-row{padding:14px 22px;border-bottom:1px solid var(--edge);gap:13px}
.feed-row:last-child{border-bottom:none}
.glyph{border:1px solid #295349;background:#15312e;color:var(--accent);border-radius:11px;width:41px;height:41px;flex:none;display:grid;place-items:center}
.glyph.tx{background:#1a2c3b;border-color:#2a455a}
.glyph.tx svg{color:#a6cded}
.feed-data{flex:1;min-width:0;font-size:14px}
.feed-top{font-weight:650;line-height:1.45}
.feed-top a{font-size:15px;font-variant-numeric:tabular-nums}
.feed-top .mono{font-size:13px}
.feed-bottom{margin-top:4px;font-size:12px;color:var(--muted)}
.feed-bottom .mono{font-size:12px;white-space:nowrap}
.feed-bottom a{color:#b6d3d6}
.feed-bottom a:hover{color:var(--accent)}
.feed-row:hover{background:#14282a}
.feed-top,.feed-bottom{flex-wrap:wrap;gap:2px 8px}
.feed-row .num{white-space:normal;overflow-wrap:anywhere;font-size:13px}
.feed-top time{color:var(--muted);font-weight:400;font-size:12px}
.detail td{font-variant-numeric:tabular-nums}
.input-data{max-height:14rem;overflow:auto;padding:10px;background:var(--bg);border-radius:8px;margin-top:8px;overflow-wrap:anywhere}
.detail summary{cursor:pointer;color:var(--accent)}
.pager a,.copy{padding:8px 12px}
.pager{align-items:center;justify-content:flex-end}
.page-number{font-size:13px;color:var(--muted);margin-right:auto}
@media(max-width:980px){
 .hero{grid-template-columns:minmax(0,1.4fr) minmax(245px,1fr);gap:20px}
 .feed-row{padding:14px}
 .glyph{display:none}
 .stat{padding:14px}.stat .k{font-size:12px}
 .list-table .route-pair{flex-wrap:wrap}
}
@media(max-width:800px){
 .hero,.activity{grid-template-columns:minmax(0,1fr)}
 .hero{gap:18px;padding:22px}
 .hero h1{margin:10px 0 15px}
 .chart{padding:10px 14px}.chart-title b{font-size:18px}.bars{height:52px;margin:5px 0}
 .stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
 .glyph{display:grid}
 .stat .v{font-size:21px}
 .update{gap:6px}
 .table-region{overflow:visible;padding:0 15px}
 .list-table,.list-table tbody,.list-table tr{display:block;min-width:0}
 .list-table thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
 .list-table tr{padding:10px 0}
 .list-table tr+tr{border-top:1px solid var(--edge)}
 .list-table td{display:flex;justify-content:space-between;align-items:baseline;gap:10px;text-align:right;padding:4px 0;border:none;font-size:13px}
 .list-table td:before{content:attr(data-label);font:12px/1.5 system-ui,sans-serif;color:var(--muted);flex:none}
 .list-table td:first-child{font-weight:700}
 .list-table .route-pair{flex-wrap:wrap;justify-content:flex-end;gap:3px 6px;min-width:0;white-space:normal}
 .list-table td.mono,.list-table td.num{white-space:normal;overflow-wrap:anywhere;flex-wrap:wrap}
 .list-table td.mono:has(.route-pair){flex-wrap:nowrap}
 .route-pair a{max-width:100%}
}
@media(max-width:520px){
 .glyph{display:none}
 .hero-head{gap:7px}.hero{padding:18px}
 .hero .eyebrow{font-size:10px}
 .badge{font-size:11px;padding:3px 7px}
 .feed-row{padding:13px 14px}
 .feed-bottom .mono{font-size:11px}
 .stat .v{font-size:19px}
 .detail th{width:82px}
 .detail .num{white-space:normal}
 .update .live-actions{width:100%;justify-content:flex-start}
 .command form input{font-size:16px}
 .copy{padding:5px 8px}
}
@media (prefers-reduced-motion:no-preference){
 @keyframes draw{from{transform:scaleY(.06);opacity:.2}to{transform:scaleY(1);opacity:1}}
 @keyframes highlight{from{background-color:#24594c}to{background-color:transparent}}
 @keyframes pulse{0%,100%{box-shadow:0 0 0 0 #6de2c330}65%{box-shadow:0 0 0 6px #6de2c300}}
 @keyframes reveal{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
 .chart:not(.loaded) .bar i{animation:draw .45s ease-out backwards;animation-delay:var(--delay)}
 .chart.loaded .bar:last-child i{animation:draw .35s ease-out}
 .badge:not(.offline)::before{animation:pulse 2.5s ease-out infinite}
 .feed-row.fresh{animation:highlight 2s ease-out}
 .feed-row.fresh .feed-data{animation:reveal .42s ease-out}
 .stat.fresh .v,.hero-head,.hero h1,.hero .search{animation:reveal .36s ease-out}
 .hero .search{animation-delay:.09s;animation-fill-mode:backwards}
 .brand:hover img{transform:rotate(90deg)}
 .bar:hover i{transform:scaleY(1.04)}
 .nav a:hover,.wallet:hover,.pager a:hover{transform:translateY(-2px)}
 .live-off .badge::before{animation:none}
}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
"""

SEARCH = """<form class="search" action="/search" method="get" role="search">
<label for="chain-search" class="sr-only">搜索链上记录</label>
<input id="chain-search" name="q" type="search" placeholder="地址、区块号或哈希" autocomplete="off" spellcheck="false" required>
<button type="submit">搜索 <span aria-hidden="true">↗</span></button></form>"""

# Buttons are progressive enhancement: the original hashes stay selectable without JS.
COPY_JS = """<script>
if (navigator.clipboard && navigator.clipboard.writeText) {
  document.querySelectorAll('button[data-copy]').forEach(button => {
    button.hidden = false;
    button.addEventListener('click', async () => {
      const live = document.getElementById('copy-status');
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        live.textContent = button.textContent = '已复制';
      } catch {
        live.textContent = button.textContent = '请手动复制';
      }
      clearTimeout(button.copyTimer);
      button.copyTimer = setTimeout(() => { button.textContent = '复制'; live.textContent = ''; }, 2000);
    });
  });
}
</script>"""


def copy_value(value):
    return (f'{esc(value)}<button hidden type="button" class="copy" '
            f'data-copy="{esc(value)}">复制</button>') if value else '—'


def page(title, body, section=None):
    nav = "".join(
        f'<a href="{href}"{" aria-current=page" if section == key else ""}>{label}</a>'
        for key, href, label in (("home", "/", "概览"), ("blocks", "/blocks", "区块"),
                                 ("txs", "/txs", "交易")))
    homepage = section == "home"
    command = "" if homepage else (
        f'<div class="command"><div class="crumb"><a href="/">区块浏览器</a> / {esc(title)}</div>'
        f'{SEARCH}</div>')
    heading = "" if homepage else f'<h1>{esc(title)}</h1>'
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)} · NodeLoc 区块浏览器</title><meta name="theme-color" content="#0b1116">
<link rel="icon" href="https://nloc.cc/icon.svg" type="image/svg+xml"><style>{CSS}</style></head>
<body>
<a class="skip" href="#main">跳到主要内容</a>
<header class="topbar"><div class="wrap">
<a class="brand" href="/" aria-label="NodeLoc 区块浏览器首页"><img src="https://nloc.cc/icon.svg" alt=""><div>NodeLoc<span>CHAIN EXPLORER</span></div></a>
<nav class="nav" aria-label="区块浏览器导航">{nav}<a href="https://nloc.cc/">官网 ↗</a></nav>
<a class="wallet" href="https://nloc.cc/add">添加到钱包 ↗</a>
</div></header>
<main id="main" class="wrap">{command}{heading}{body}</main>
<footer class="foot"><div class="wrap"><span>NodeLoc 社区链 · 测试阶段，NLOC 暂无价值，请勿投入真钱</span>
<span><a href="https://github.com/lezi-fun/nodeloc-chain">源代码 ↗</a>　·　Chain ID 20261212</span></div></footer>
<div id="copy-status" class="sr-only" role="status"></div>{COPY_JS}
</body></html>"""


def list_table(headers, rows, label):
    if not rows:
        return f'<div class="card empty">暂无{esc(label)}记录</div>'
    heads = "".join(f'<th scope="col">{esc(h)}</th>' for h in headers)
    return (f'<div class="card table-region" role="region" aria-label="{esc(label)}" tabindex="0">'
            f'<table class="list-table"><thead><tr>{heads}</tr></thead>'
            f'<tbody>{rows}</tbody></table></div>')


def activity_panel(code, title, href, label, table):
    return (f'<section class="panel" aria-label="{esc(title)}"><div class="panel-head"><div>'
            f'<p class="eyebrow">{esc(code)}</p><h2>{esc(title)}</h2></div>'
            f'<a href="{href}">{esc(label)} →</a></div>{table}</section>')


def addr_link(addr, compact=False):
    if not addr:
        return '<span class="muted">创建合约</span>'
    display = short(addr) if compact else addr
    return f'<a href="/address/{esc(addr)}" title="{esc(addr)}">{esc(display)}</a>'


def tx_status(status):
    kind, label = {1: ("ok", "成功"), 0: ("err", "失败")}.get(status, ("muted", "未知"))
    return f'<span class="tag {kind}">{label}</span>'


def tx_row(t, addr=None):
    direction = ""
    if addr:
        if t["from_addr"] == addr and t["to_addr"] == addr:
            direction = ' <span class="tag warn">自转</span>'
        elif (t["to_addr"] or t["contract_address"]) == addr:
            direction = ' <span class="tag in">转入</span>'
        else:
            direction = ' <span class="tag out">转出</span>'
    to = t["to_addr"] or t["contract_address"]
    return (f'<tr><td class="mono" data-label="交易哈希"><a href="/tx/{esc(t["hash"])}">{esc(short(t["hash"]))}</a></td>'
            f'<td class="num" data-label="区块"><a href="/block/{t["block_number"]}">{t["block_number"]:,}</a></td>'
            f'<td class="mono" data-label="发送 → 接收"><div class="route-pair">{addr_link(t["from_addr"], True)}'
            f'<span class="muted" aria-label="发送到">→</span>{addr_link(to, True)}</div></td>'
            f'<td class="num" data-label="金额"><span>{fmt_nloc(t["value"])} NLOC{direction}</span></td>'
            f'<td data-label="状态">{tx_status(t["status"])}</td></tr>')


def tx_table(rows, addr=None):
    return list_table(("交易哈希", "区块", "发送 → 接收", "金额", "状态"),
                      "".join(tx_row(t, addr) for t in rows), "交易")


# Refresh only the dashboard. Keep the form, focus and pause control intact.
LIVE_JS = """<script>
(function () {
  const button = document.getElementById('live-toggle');
  const feedback = document.getElementById('live-note');
  const manual = document.getElementById('refresh');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let enabled = !reduced.matches;
  let pending = false;
  const ids = ['node-state','chart','stats','activity','as-of'];
  const fragments = new Map();
  let timer;
  function setMode() {
    button.textContent = enabled ? '暂停更新' : '自动更新';
    document.body.classList.toggle('live-off', !enabled);
    clearInterval(timer);
    if (enabled) timer = setInterval(() => update(false), 15000);
  }
  function reading() {
    const selection = window.getSelection();
    return !!document.querySelector('#activity :focus,#chart :focus') || (selection && !selection.isCollapsed);
  }
  async function update(force) {
    if (pending || document.hidden || (!force && (!enabled || reading()))) return;
    pending = true;
    manual.disabled = true;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 20000);
    try {
      const res = await fetch('/api/overview', {cache:'no-store',signal:abort.signal});
      if (!res.ok) throw new Error();
      const next = await res.json();
      if (!next || ids.some(id => typeof next[id] !== 'string')) throw new Error();
      if (document.hidden || (!force && (!enabled || reading()))) return;
      const previous = new Set(Array.from(document.querySelectorAll('[data-row]'), row => row.dataset.row));
      const values = Array.from(document.querySelectorAll('.v'), el => el.textContent);
      const chart = document.getElementById('chart');
      chart.classList.add('loaded');
      for (const id of ids) {
        const el = document.getElementById(id);
        if ((fragments.get(id) || el.innerHTML) !== next[id]) el.innerHTML = next[id];
        fragments.set(id, next[id]);
      }
      document.querySelectorAll('[data-row]').forEach(row => {
        row.classList.toggle('fresh', !previous.has(row.dataset.row));
      });
      document.querySelectorAll('.stat').forEach((stat, i) => {
        stat.classList.toggle('fresh', values[i] !== stat.querySelector('.v').textContent);
      });
      feedback.textContent = force ? '已刷新' : '';
    } catch {
      if (enabled || force) feedback.textContent = '刷新失败，仍显示上次数据';
    } finally {
      clearTimeout(timeout);
      pending = false;
      manual.disabled = false;
    }
  }
  if (!window.fetch || !window.AbortController) return;
  button.hidden = manual.hidden = false;
  if (reduced.addEventListener) reduced.addEventListener('change', event => {
    if (event.matches) { enabled = false; setMode(); }
  });
  button.addEventListener('click', () => {
    enabled = !enabled;
    setMode();
    feedback.textContent = enabled ? '' : '已暂停';
    if (enabled) update(false);
  });
  manual.addEventListener('click', () => update(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(false); });
  setMode();
})();
</script>"""


def glyph(name):
    paths = {
        "block": "M12 2 21 7V17L12 22 3 17V7ZM3 7 12 12 21 7M12 12V22M7.5 4.5 16.5 9.5",
        "tx": "M3 7H21L17 3M21 17H3L7 21",
        "index": "m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5",
        "coin": "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 16V8l6 8V8",
    }
    return f'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="{paths[name]}"/></svg>'


def stat(key, label, value):
    return (f'<div class="stat"><div class="k">{label}{glyph(key)}</div>'
            f'<div class="v">{value}</div></div>')


def interval_chart(blocks):
    # newest first: never treat a gap in the local index as a single block interval
    points = []
    for block, parent in zip(blocks, blocks[1:]):
        delta = block["timestamp"] - parent["timestamp"]
        if block["number"] != parent["number"] + 1 or delta <= 0:
            break
        points.append((block["number"], delta))
    if not points:
        return '<div class="muted">等待连续区块以计算出块间隔</div>'
    peak = max(delta for _, delta in points)
    mean = sum(delta for _, delta in points) / len(points)
    bars = ''.join(
        f'<a class="bar" href="/block/{height}" aria-label="区块 {height}，出块间隔 {delta} 秒" '
        f'title="#{height:,} · {delta} 秒" style="--delay:{idx * 16}ms">'
        f'<i style="height:{100 * delta / peak:.2f}%"></i></a>'
        for idx, (height, delta) in enumerate(reversed(points)))
    return (f'<div class="chart-title"><span>近 {len(points)} 个出块间隔 · 平均</span>'
            f'<b>{mean:.1f} 秒</b></div><div class="bars">{bars}</div>'
            f'<div class="axis"><span>#{points[-1][0]:,}</span>'
            f'<span>最长 {peak} 秒</span><span>#{points[0][0]:,}</span></div>')


def block_item(b):
    return (f'<div class="feed-row" data-row="{esc(b["hash"])}">'
            f'<span class="glyph">{glyph("block")}</span><div class="feed-data">'
            f'<div class="feed-top"><a href="/block/{b["number"]}">#{b["number"]:,}</a>'
            f'<time title="{fmt_time(b["timestamp"])} UTC+8">{ago(b["timestamp"])}</time></div>'
            f'<div class="feed-bottom"><span>矿工 <span class="mono">{addr_link(b["miner"], True)}</span></span>'
            f'<span>{b["tx_count"]} 笔交易</span></div></div></div>')


def tx_item(t):
    to = t["to_addr"] or t["contract_address"]
    return (f'<div class="feed-row" data-row="{esc(t["hash"])}">'
            f'<span class="glyph tx">{glyph("tx")}</span><div class="feed-data">'
            f'<div class="feed-top"><a class="mono" href="/tx/{esc(t["hash"])}">{esc(short(t["hash"]))}</a>'
            f'<span class="num">{fmt_nloc(t["value"])} NLOC</span></div>'
            f'<div class="feed-bottom"><span class="mono">{addr_link(t["from_addr"], True)} → '
            f'{addr_link(to, True)}</span><a href="/block/{t["block_number"]}">#{t["block_number"]:,}</a>'
            f'{tx_status(t["status"])}</div></div></div>')


def overview():
    try:
        raw = rpc("eth_blockNumber", [])
        tip = int(raw, 16) if raw else None
    except Exception:
        tip = None
    with db_lock:
        blocks = conn.execute("SELECT * FROM blocks ORDER BY number DESC LIMIT 31").fetchall()
        total_txs = conn.execute("SELECT COUNT(*) FROM txs").fetchone()[0]
        txs = conn.execute(
            "SELECT * FROM txs ORDER BY block_number DESC, tx_index DESC LIMIT 10").fetchall()
    last = blocks[0]["number"] if blocks else None
    if tip is None:
        status = '<span class="badge offline">节点暂不可用 · 展示索引数据</span>'
    elif tip != last:
        status = '<span class="badge offline">节点已连接 · 索引同步中</span>'
    else:
        status = '<span class="badge">节点已连接 · 高度一致</span>'
    height = tip if tip is not None else last
    reward = (fmt_nloc(block_reward_wei(height))
              if height is not None and height > 0 else "—")
    stats = (stat("block", "当前区块高度", f"{tip:,}" if tip is not None else "—") +
             stat("index", "已索引高度", f"{last:,}" if last is not None else "—") +
             stat("tx", "已索引交易", f"{total_txs:,}") +
             stat("coin", "区块基础奖励" if tip is not None else "索引高度的基础奖励",
                  f"{reward} <small>NLOC</small>"))
    brows = ''.join(block_item(b) for b in blocks[:10]) or '<div class="empty">暂无区块记录</div>'
    trows = ''.join(tx_item(t) for t in txs) or '<div class="empty">暂无交易记录</div>'
    activity = (activity_panel("01 / BLOCKS", "最新区块", "/blocks", "全部区块", brows) +
                activity_panel("02 / TRANSACTIONS", "最新交易", "/txs", "全部交易", trows))
    return {"node-state": status, "chart": interval_chart(blocks), "stats": stats,
            "activity": activity, "as-of": fmt_time(time.time()) + " UTC+8"}


def home():
    data = overview()
    body = f"""
<section class="hero">
 <div><div class="hero-head"><p class="eyebrow">NODELOC NETWORK / 20261212</p>
 <span id="node-state">{data['node-state']}</span></div>
 <h1>区块浏览器</h1>{SEARCH}</div>
 <div class="chart" id="chart" role="group" aria-label="出块间隔，选择柱形查看区块">{data['chart']}</div>
</section>
<div class="update">
 <span>更新于 <span id="as-of">{data['as-of']}</span></span>
 <div class="live-actions">
   <span role="status" id="live-note"></span>
   <button type="button" id="live-toggle" hidden>暂停更新</button>
   <button type="button" id="refresh" hidden>立即刷新</button>
 </div>
</div>
<section class="stats" id="stats" aria-label="网络统计">{data['stats']}</section>
<div class="activity" id="activity">{data['activity']}</div>
{LIVE_JS}"""
    return page("首页", body, "home")


def pagination(path, p, per, total):
    if total <= per and p == 0:
        return ""
    pages = max(1, (total + per - 1) // per)
    text = f"第 {p+1:,} / {pages:,} 页" if p < pages else "超出页码范围"
    pager = f'<span class="page-number">{text}</span>'
    if p > 0:
        pager += f'<a href="{path}?page={min(p-1, pages-1)}">← 较新</a>'
    if p + 1 < pages:
        pager += f'<a href="{path}?page={p+1}">更早 →</a>'
    return pager


def blocks_page(p):
    per = 25
    with db_lock:
        total = conn.execute("SELECT COUNT(*) FROM blocks").fetchone()[0]
        rows = conn.execute("SELECT * FROM blocks ORDER BY number DESC LIMIT ? OFFSET ?",
                            (per, p * per)).fetchall()
    brows = "".join(
        f'<tr><td data-label="区块"><a href="/block/{b["number"]}">{b["number"]:,}</a></td>'
        f'<td data-label="时间 · UTC+8">{fmt_time(b["timestamp"])}</td>'
        f'<td class="mono" data-label="矿工">{addr_link(b["miner"], True)}</td>'
        f'<td data-label="交易">{b["tx_count"]} 笔</td><td data-label="Gas 用量">{b["gas_used"]:,}</td></tr>' for b in rows)
    pager = pagination("/blocks", p, per, total)
    table = list_table(("区块", "时间 · UTC+8", "矿工", "交易", "Gas 用量"), brows, "区块")
    return page("区块列表", f'<p class="sub">已索引 {total:,} 个区块，按高度倒序排列。</p>'
                f'{table}<div class="pager">{pager}</div>', "blocks")


def txs_page(p):
    per = 25
    with db_lock:
        total = conn.execute("SELECT COUNT(*) FROM txs").fetchone()[0]
        rows = conn.execute(
            "SELECT * FROM txs ORDER BY block_number DESC, tx_index DESC LIMIT ? OFFSET ?",
            (per, p * per)).fetchall()
    pager = pagination("/txs", p, per, total)
    return page("交易列表", f'<p class="sub">已索引 {total:,} 笔交易，最新记录在前。</p>{tx_table(rows)}'
                f'<div class="pager">{pager}</div>', "txs")


def block_page(key):
    with db_lock:
        if re.fullmatch(r"0x[0-9a-fA-F]{64}", key):
            b = conn.execute("SELECT * FROM blocks WHERE hash=?", (key.lower(),)).fetchone()
        else:
            b = conn.execute("SELECT * FROM blocks WHERE number=?", (int(key),)).fetchone()
        if not b:
            return None
        has_next = conn.execute("SELECT 1 FROM blocks WHERE number=?", (b["number"] + 1,)).fetchone()
        txs = conn.execute("SELECT * FROM txs WHERE block_number=? ORDER BY tx_index",
                           (b["number"],)).fetchall()
    fees = sum(int(t["effective_gas_price"] or 0) * (t["gas_used"] or 0) for t in txs)
    reward = 0 if b["number"] == 0 else block_reward_wei(b["number"])
    next_link = f'<a href="/block/{b["number"]+1}">下一块 →</a>' if has_next else ""
    prev_link = f'<a href="/block/{b["number"]-1}">← 上一块</a>' if b["number"] > 0 else ""
    body = f"""
<div class="card"><table class="detail">
<tr><th scope="row">区块哈希</th><td class="mono">{copy_value(b["hash"])}</td></tr>
<tr><th scope="row">父哈希</th><td class="mono">{copy_value(b["parent_hash"])}</td></tr>
<tr><th scope="row">时间 · UTC+8</th><td>{fmt_time(b["timestamp"])}（{ago(b["timestamp"])}）</td></tr>
<tr><th scope="row">矿工</th><td class="mono">{addr_link(b["miner"])}</td></tr>
<tr><th scope="row">区块基础奖励</th><td>{fmt_nloc(reward)} NLOC</td></tr>
<tr><th scope="row">交易手续费合计</th><td>{fmt_nloc(fees)} NLOC</td></tr>
<tr><th scope="row">交易数</th><td>{b["tx_count"]} 笔</td></tr>
<tr><th scope="row">Gas 用量</th><td>{b["gas_used"]:,} / {b["gas_limit"]:,}</td></tr>
<tr><th scope="row">难度</th><td>{int(b["difficulty"]):,}</td></tr>
<tr><th scope="row">大小</th><td>{b["size"]:,} 字节</td></tr>
</table></div>
<div class="pager">{prev_link}{next_link}</div>
<h2>区块内交易</h2>
{tx_table(txs)}"""
    return page(f'区块 #{b["number"]:,}', body, "blocks")


def tx_page(txhash):
    with db_lock:
        t = conn.execute("SELECT * FROM txs WHERE hash=?", (txhash.lower(),)).fetchone()
        blk = None
        if t:
            blk = conn.execute("SELECT * FROM blocks WHERE number=?",
                               (t["block_number"],)).fetchone()
    if not t:
        # A direct lookup must never advance or rewind the sequential index.
        try:
            raw = rpc("eth_getTransactionByHash", [txhash])
        except Exception:
            raw = None
        if not raw:
            return None
        if raw.get("blockNumber") is None:
            state = "交易已提交，等待打包。"
        else:
            number = hx(raw["blockNumber"])
            state = f'节点已返回区块 <a href="/block/{number}">#{number:,}</a>，等待本地索引。'
        return page("交易详情", f'<div class="card notice">{state}'
                    f'<p class="mono">{copy_value(txhash)}</p>'
                    f'<a href="/tx/{esc(txhash)}">刷新交易状态 →</a></div>', "txs")
    fee = int(t["effective_gas_price"] or 0) * (t["gas_used"] or 0)
    to = t["to_addr"] or t["contract_address"]
    status = tx_status(t["status"])
    inp = t["input"] or "0x"
    inp_disp = esc(inp)
    if len(inp) > 202:
        inp_disp = (f'<details><summary>查看完整输入（{(len(inp)-2)//2:,} 字节）</summary>'
                    f'<div class="input-data">{inp_disp}</div></details>')
    body = f"""
<div class="card"><table class="detail">
<tr><th scope="row">交易哈希</th><td class="mono">{copy_value(t["hash"])}</td></tr>
<tr><th scope="row">状态</th><td>{status}</td></tr>
<tr><th scope="row">所在区块</th><td><a href="/block/{t["block_number"]}">{t["block_number"]:,}</a>
 <span class="muted">{fmt_time(blk["timestamp"]) if blk else ""}</span></td></tr>
<tr><th scope="row">发送方</th><td class="mono">{addr_link(t["from_addr"])}</td></tr>
<tr><th scope="row">接收方</th><td class="mono">{addr_link(to)}</td></tr>
<tr><th scope="row">金额</th><td><b>{fmt_nloc(t["value"])} NLOC</b></td></tr>
<tr><th scope="row">手续费</th><td>{fmt_nloc(fee)} NLOC
 <span class="muted">（gas {t["gas_used"]:,} × {fmt_gwei(t["effective_gas_price"] or 0)}）</span></td></tr>
<tr><th scope="row">Gas 上限</th><td>{t["gas"]:,}</td></tr>
<tr><th scope="row">Nonce</th><td>{t["nonce"]}</td></tr>
<tr><th scope="row">类型</th><td>{t["type"]}</td></tr>
<tr><th scope="row">输入数据</th><td class="mono">{inp_disp}</td></tr>
</table></div>"""
    return page("交易详情", body, "txs")


ADDRESS_LABELS = {
    "0x32348431b942d93bc05a731881679fd1854b322a": "社区金库",
    "0xbbb6ced77842c01a820cc04c698723166ca3889c": "域名注册合约",
    "0x10f01e288c4bbb4937b048cdc114df23b720aa8b": "域名解析合约",
}


def address_page(addr, p):
    addr = addr.lower()
    per = 50
    with db_lock:
        total = conn.execute(
            "SELECT COUNT(*) FROM txs WHERE from_addr=? OR to_addr=? OR contract_address=?",
            (addr, addr, addr)).fetchone()[0]
        rows = conn.execute(
            "SELECT * FROM txs WHERE from_addr=? OR to_addr=? OR contract_address=? "
            "ORDER BY block_number DESC, tx_index DESC LIMIT ? OFFSET ?",
            (addr, addr, addr, per, p * per)).fetchall()
        mined = conn.execute("SELECT COUNT(*) FROM blocks WHERE miner=?",
                             (addr,)).fetchone()[0]
    try:
        balance = hx(rpc("eth_getBalance", [addr, "latest"]))
        nonce = hx(rpc("eth_getTransactionCount", [addr, "latest"]))
        code = rpc("eth_getCode", [addr, "latest"])
        is_contract = code not in ("0x", "0x0", None)
    except Exception:
        balance, nonce, is_contract = None, None, False
    pager = pagination(f"/address/{addr}", p, per, total)
    label = ADDRESS_LABELS.get(addr)
    badge = f'<span class="tag ok">{label}</span> ' if label else ""
    bal = f"{fmt_nloc(balance)} NLOC" if balance is not None else "查询失败"
    body = f"""
<div class="card"><table class="detail">
<tr><th scope="row">地址</th><td class="mono">{badge}{copy_value(addr)}</td></tr>
<tr><th scope="row">余额</th><td><b>{bal}</b></td></tr>
<tr><th scope="row">发出交易数</th><td>{nonce if nonce is not None else '—'}（nonce）</td></tr>
<tr><th scope="row">相关交易</th><td>{total:,} 笔（转入 + 转出）</td></tr>
<tr><th scope="row">挖出区块</th><td>{mined:,} 个</td></tr>
</table></div>
<h2>转账记录</h2>
{tx_table(rows, addr=addr)}
<div class="pager">{pager}</div>"""
    return page("合约地址" if is_contract else "地址", body)


def height_key(raw):
    # Accept the displayed block labels (#6,526) as well as plain digits.
    if re.fullmatch(r"#?(?:[0-9]{1,19}|[0-9]{1,3}(?:,[0-9]{3}){1,6})", raw):
        number = int(raw.lstrip("#").replace(",", ""))
        if number < 2**63:
            return str(number)
    return None


# Concurrent dashboards can reuse a recent read, even when the node is slow.
_overview_lock = threading.Lock()
_overview_cache = None
_overview_time = 0.0


def live_overview():
    global _overview_cache, _overview_time
    with _overview_lock:
        if _overview_cache is None or time.monotonic() - _overview_time >= 2:
            _overview_cache = overview()
            _overview_time = time.monotonic()
        return _overview_cache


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

    def send_json(self, payload):
        data = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        q = parse_qs(u.query)
        try:
            p = max(0, int(q.get("page", ["0"])[0]))
            if p > (2**63 - 1) // 50:
                p = 0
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
                        is_block = conn.execute("SELECT 1 FROM blocks WHERE hash=?",
                                                (query.lower(),)).fetchone()
                    if not is_tx and not is_block:
                        try:
                            is_tx = bool(rpc("eth_getTransactionByHash", [query.lower()]))
                        except Exception:
                            pass
                    self.redirect(("/tx/" if is_tx else "/block/") + query.lower())
                elif height_key(query) is not None:
                    self.redirect("/block/" + height_key(query))
                else:
                    self.send_html(page("搜索", '<div class="card notice">没认出这个查询，'
                                        '请输入地址（0x + 40 位）、交易哈希（0x + 64 位）'
                                        '或区块号。</div>'), 400)
            elif path.startswith("/address/"):
                addr = path[len("/address/"):]
                if not re.fullmatch(r"0x[0-9a-fA-F]{40}", addr):
                    self.send_html(page("地址", '<div class="card notice">地址格式不对。</div>'), 400)
                else:
                    self.send_html(address_page(addr, p))
            elif path.startswith("/tx/"):
                key = path[len("/tx/"):]
                if not re.fullmatch(r"0x[0-9a-fA-F]{64}", key):
                    self.send_html(page("交易", '<div class="card notice">交易哈希格式不对。</div>'), 400)
                    return
                result = tx_page(key)
                self.send_html(result or page(
                    "交易", '<div class="card notice">没找到这笔交易，可能还没上链，稍后再查。</div>'),
                    200 if result else 404)
            elif path.startswith("/block/"):
                key = path[len("/block/"):]
                number = key.isdigit() and height_key(key) is not None
                if not number and not re.fullmatch(r"0x[0-9a-fA-F]{64}", key):
                    self.send_html(page("区块", '<div class="card notice">区块号格式不对。</div>'), 400)
                else:
                    result = block_page(key)
                    self.send_html(result or page(
                        "区块", '<div class="card notice">没找到这个区块，可能还没挖出来或未索引。</div>'),
                        200 if result else 404)
            elif path == "/api/status":
                with db_lock:
                    last = conn.execute("SELECT MAX(number) FROM blocks").fetchone()[0]
                    total_txs = conn.execute("SELECT COUNT(*) FROM txs").fetchone()[0]
                self.send_json({"indexed_height": last, "total_txs": total_txs})
            elif path == "/api/overview":
                self.send_json(live_overview())
            else:
                self.send_html(page("404", '<div class="card notice">页面不存在，'
                                    '<a href="/">回首页</a>。</div>'), 404)
        except Exception as e:  # noqa: BLE001
            print("handler error:", e, flush=True)
            try:
                self.send_html(page("出错", '<div class="card notice">服务器开小差了，稍后刷新。</div>'), 500)
            except Exception:
                pass


if __name__ == "__main__":
    threading.Thread(target=indexer, daemon=True).start()
    print(f"NodeLoc explorer on {BIND}:{PORT}, rpc={RPC_URL}, db={DB_PATH}", flush=True)
    ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
