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
.scroll-hint{display:none}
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
.tx-time{display:block;font-size:11px;white-space:nowrap}
.tag{display:inline-block;padding:3px 8px;border-radius:8px;background:#26383b;font-size:12px;line-height:1.3;white-space:nowrap}
.ok,.in{color:var(--accent);background:#153a2f}.err,.out{color:var(--rose);background:#3b292d}.warn{color:var(--gold);background:#3c3020}
.muted,.sub{color:var(--muted)}
.empty,.notice{padding:15px 18px;color:var(--muted)}
.pager{margin-top:14px;display:flex;flex-wrap:wrap;gap:8px}
.pager:empty{display:none}
.pager a,.copy{display:inline-block;padding:6px 10px;background:#172a2d;border:1px solid var(--edge);border-radius:8px;color:var(--accent);font:600 12px/1.4 system-ui,sans-serif}
.copy{margin-inline-start:8px;vertical-align:middle}
.foot{border-top:1px solid var(--edge);padding:20px 0 28px;color:var(--muted);font-size:12px}
.foot .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 20px}
.foot a{color:var(--text)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(min-width:1200px){.activity{grid-template-columns:minmax(0,.92fr) minmax(0,1.08fr)}.activity .list-table{min-width:510px}}
@media(max-width:690px){
 .wrap{width:calc(100% - 28px)}.topbar .wrap{flex-wrap:wrap;gap:6px 10px;padding:12px 0 7px}
 .brand{font-size:17px}.nav{order:3;margin:0 0 0 -8px;width:100%}.nav a{padding:7px 9px;font-size:14px}
 .wallet{margin-left:auto;padding:6px 8px;font-size:12px}
 main{padding-top:16px}.stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
 .stat{padding:12px}.command{gap:4px}.command form{order:2}
 .detail th{width:94px}.detail td,.detail th{padding:10px 5px}
 .panel-head{padding:12px 13px}.panel>.card{padding:0 8px}
 .scroll-hint{display:block;position:sticky;left:0;width:max-content;margin:7px 8px 0;color:var(--muted);font-size:12px}
 form.search button{padding:8px 12px}
}
"""

SEARCH = """<form class="search" action="/search" method="get" role="search">
<label for="chain-search" class="sr-only">搜索链上记录</label>
<input id="chain-search" name="q" type="search" placeholder="地址、交易哈希或区块号" autocomplete="off" spellcheck="false" required>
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
            f'<span class="scroll-hint" aria-hidden="true">左右滑动查看完整表格 ↔</span>'
            f'<table class="list-table"><thead><tr>{heads}</tr></thead>'
            f'<tbody>{rows}</tbody></table></div>')


def activity_panel(code, title, href, label, table):
    return (f'<section class="panel" aria-label="{esc(title)}"><div class="panel-head"><div>'
            f'<p class="eyebrow">{esc(code)}</p><h2>{esc(title)}</h2></div>'
            f'<a href="{href}">{esc(label)} →</a></div>{table}</section>')


def addr_link(addr, compact=False):
    if not addr:
        return '<span class="muted">创建合约</span>'
    return f'<a href="/address/{esc(addr)}">{esc(short(addr) if compact else addr)}</a>'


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
    return (f'<tr><td class="mono"><a href="/tx/{esc(t["hash"])}">{esc(short(t["hash"]))}</a></td>'
            f'<td class="num"><a href="/block/{t["block_number"]}">{t["block_number"]:,}</a></td>'
            f'<td class="mono"><div class="route-pair">{addr_link(t["from_addr"], True)}'
            f'<span class="muted" aria-label="发送到">→</span>{addr_link(to, True)}</div></td>'
            f'<td class="num">{fmt_nloc(t["value"])} NLOC{direction}</td>'
            f'<td>{tx_status(t["status"])}</td></tr>')


def tx_table(rows, addr=None):
    return list_table(("交易哈希", "区块", "发送 → 接收", "金额", "状态"),
                      "".join(tx_row(t, addr) for t in rows), "交易")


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
        tip = None
    brows = "".join(
        f'<tr><td class="num"><a href="/block/{b["number"]}">#{b["number"]:,}</a></td>'
        f'<td>{ago(b["timestamp"])}<time class="tx-time muted">{fmt_time(b["timestamp"])}</time></td>'
        f'<td class="mono">{addr_link(b["miner"], True)}</td>'
        f'<td class="num">{b["tx_count"]} 笔</td></tr>' for b in blocks)
    status = ('<span class="badge">节点已连接</span>' if tip is not None else
              '<span class="badge offline">节点暂不可用 · 展示索引数据</span>')
    height = tip if tip is not None else last
    reward = (fmt_nloc(BLOCK_REWARD_WEI_AFTER if height >= REWARD_ACTIVATION_HEIGHT else BLOCK_REWARD_WEI)
              if height is not None and height > 0 else "—")
    body = f"""
<section class="hero"><div class="hero-head"><p class="eyebrow">NODELOC NETWORK / 20261212</p>{status}</div>
<h1>区块浏览器</h1>
<p>查询区块、交易和地址。浏览 NodeLoc 社区测试链的最新活动。</p>
{SEARCH}</section>
<section class="stats" aria-label="网络统计">
 <div class="stat"><div class="k">当前区块高度</div><div class="v">{f"{tip:,}" if tip is not None else "—"}</div></div>
 <div class="stat"><div class="k">已索引高度</div><div class="v">{f"{last:,}" if last is not None else "—"}</div></div>
 <div class="stat"><div class="k">已索引交易</div><div class="v">{total_txs:,}</div></div>
 <div class="stat"><div class="k">{'区块基础奖励' if tip is not None else '索引高度的基础奖励'}</div><div class="v">{reward} <small>NLOC</small></div></div>
</section>
<div class="activity">
{activity_panel("01 / BLOCKS", "最新区块", "/blocks", "全部区块", list_table(("区块", "时间 · UTC+8", "矿工", "交易"), brows, "区块"))}
{activity_panel("02 / TRANSACTIONS", "最新交易", "/txs", "全部交易", tx_table(txs))}
</div>"""
    return page("首页", body, "home")


def blocks_page(p):
    per = 25
    with db_lock:
        total = conn.execute("SELECT COUNT(*) FROM blocks").fetchone()[0]
        rows = conn.execute("SELECT * FROM blocks ORDER BY number DESC LIMIT ? OFFSET ?",
                            (per, p * per)).fetchall()
    brows = "".join(
        f'<tr><td><a href="/block/{b["number"]}">{b["number"]:,}</a></td>'
        f'<td>{fmt_time(b["timestamp"])}</td>'
        f'<td class="mono">{addr_link(b["miner"], True)}</td>'
        f'<td>{b["tx_count"]} 笔</td><td>{b["gas_used"]:,}</td></tr>' for b in rows)
    pager = ""
    if p > 0:
        pager += f'<a href="/blocks?page={p-1}">← 较新</a>'
    if (p + 1) * per < total:
        pager += f'<a href="/blocks?page={p+1}">更早 →</a>'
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
    pager = ""
    if p > 0:
        pager += f'<a href="/txs?page={p-1}">← 较新</a>'
    if (p + 1) * per < total:
        pager += f'<a href="/txs?page={p+1}">更早 →</a>'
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
        txs = conn.execute("SELECT * FROM txs WHERE block_number=? ORDER BY tx_index",
                           (b["number"],)).fetchall()
    fees = sum(int(t["effective_gas_price"] or 0) * (t["gas_used"] or 0) for t in txs)
    reward = 0 if b["number"] == 0 else (BLOCK_REWARD_WEI_AFTER if b["number"] >= REWARD_ACTIVATION_HEIGHT else BLOCK_REWARD_WEI)
    prev_link = f'<a href="/block/{b["number"]-1}">← 上一块</a>' if b["number"] > 0 else ""
    body = f"""
<div class="card"><table class="detail">
<tr><th scope="row">区块哈希</th><td class="mono">{copy_value(b["hash"])}</td></tr>
<tr><th scope="row">父哈希</th><td class="mono">{copy_value(b["parent_hash"])}</td></tr>
<tr><th scope="row">时间</th><td>{fmt_time(b["timestamp"])}（{ago(b["timestamp"])}）</td></tr>
<tr><th scope="row">矿工</th><td class="mono">{addr_link(b["miner"])}</td></tr>
<tr><th scope="row">区块奖励</th><td>{fmt_nloc(reward)} NLOC
 <span class="muted">+ 交易手续费 {fmt_nloc(fees)} NLOC</span></td></tr>
<tr><th scope="row">交易数</th><td>{b["tx_count"]} 笔</td></tr>
<tr><th scope="row">Gas 用量</th><td>{b["gas_used"]:,} / {b["gas_limit"]:,}</td></tr>
<tr><th scope="row">难度</th><td>{int(b["difficulty"]):,}</td></tr>
<tr><th scope="row">大小</th><td>{b["size"]:,} 字节</td></tr>
</table></div>
<div class="pager">{prev_link}<a href="/block/{b["number"]+1}">下一块 →</a></div>
<h2>区块内交易</h2>
{tx_table(txs)}"""
    return page(f'区块 #{b["number"]:,}', body, "blocks")


def tx_page(txhash, fetch=True):
    with db_lock:
        t = conn.execute("SELECT * FROM txs WHERE hash=?", (txhash.lower(),)).fetchone()
        blk = None
        if t:
            blk = conn.execute("SELECT * FROM blocks WHERE number=?",
                               (t["block_number"],)).fetchone()
    if not t:
        if not fetch:
            return None
        # 未索引到时直查 RPC（刚上链的交易）
        try:
            raw = rpc("eth_getTransactionByHash", [txhash])
        except Exception:
            raw = None
        if not raw or raw.get("blockNumber") is None:
            return None
        index_block(hx(raw["blockNumber"]))
        return tx_page(txhash, fetch=False)
    fee = int(t["effective_gas_price"] or 0) * (t["gas_used"] or 0)
    to = t["to_addr"] or t["contract_address"]
    status = tx_status(t["status"])
    inp = t["input"] or "0x"
    inp_disp = inp if len(inp) <= 202 else inp[:202] + f"…（共 {(len(inp)-2)//2} 字节）"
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
<tr><th scope="row">输入数据</th><td class="mono">{esc(inp_disp)}</td></tr>
</table></div>"""
    return page("交易详情", body, "txs")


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
    pager = ""
    if p > 0:
        pager += f'<a href="/address/{addr}?page={p-1}">← 较新</a>'
    if (p + 1) * per < total:
        pager += f'<a href="/address/{addr}?page={p+1}">更早 →</a>'
    bal = f"{fmt_nloc(balance)} NLOC" if balance is not None else "查询失败"
    body = f"""
<div class="card"><table class="detail">
<tr><th scope="row">地址</th><td class="mono">{copy_value(addr)}</td></tr>
<tr><th scope="row">余额</th><td><b>{bal}</b></td></tr>
<tr><th scope="row">发出交易数</th><td>{nonce if nonce is not None else '—'}（nonce）</td></tr>
<tr><th scope="row">相关交易</th><td>{total:,} 笔（转入 + 转出）</td></tr>
<tr><th scope="row">挖出区块</th><td>{mined:,} 个</td></tr>
</table></div>
<h2>转账记录</h2>
{tx_table(rows, addr=addr)}
<div class="pager">{pager}</div>"""
    return page("合约地址" if is_contract else "地址", body)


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
                        is_block = conn.execute("SELECT 1 FROM blocks WHERE hash=?",
                                                (query.lower(),)).fetchone()
                    if not is_tx and not is_block:
                        try:
                            is_tx = bool(rpc("eth_getTransactionByHash", [query.lower()]))
                        except Exception:
                            pass
                    self.redirect(("/tx/" if is_tx else "/block/") + query.lower())
                elif re.fullmatch(r"\d+", query):
                    self.redirect("/block/" + query)
                else:
                    self.send_html(page("搜索", '<div class="card notice">没认出这个查询，'
                                        '请输入地址（0x + 40 位）、交易哈希（0x + 64 位）'
                                        '或区块号。</div>'), 400)
            elif path.startswith("/address/"):
                addr = path.split("/")[2]
                if not re.fullmatch(r"0x[0-9a-fA-F]{40}", addr):
                    self.send_html(page("地址", '<div class="card notice">地址格式不对。</div>'), 400)
                else:
                    self.send_html(address_page(addr, p))
            elif path.startswith("/tx/"):
                result = tx_page(path.split("/")[2])
                self.send_html(result or page(
                    "交易", '<div class="card notice">没找到这笔交易，可能还没上链，稍后再查。</div>'),
                    200 if result else 404)
            elif path.startswith("/block/"):
                key = path.split("/")[2]
                if not (key.isdigit() or re.fullmatch(r"0x[0-9a-fA-F]{64}", key)):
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
                data = json.dumps({"indexed_height": last, "total_txs": total_txs}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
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
