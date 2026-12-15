import Head from 'next/head';
import { number, units, reward, ago, time } from '../lib/format.js';
import { Names, Hash, Address, Table, Search, Pager, Status, Transactions } from './Common.jsx';
import Dashboard from './Dashboard.jsx';

function Detail({ rows }) {
  return (
    <div className="card">
      <table className="detail">
        <tbody>
          {rows.map(([label, value, mono]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td className={mono ? 'mono' : undefined}>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Block({ b, now, next, fees, rows }) {
  return (
    <>
      <Detail
        rows={[
          ['区块哈希', <Hash value={b.hash} />, true],
          ['父哈希', <Hash value={b.parent_hash} />, true],
          ['时间 · UTC+8', time(b.timestamp) + '（' + ago(b.timestamp, now) + '）'],
          ['矿工', <Address value={b.miner} />, true],
          ['区块基础奖励', reward(b.number) + ' NLOC'],
          ['交易手续费合计', units(fees) + ' NLOC'],
          ['交易数', b.tx_count + ' 笔'],
          ['Gas 用量', number(b.gas_used) + ' / ' + number(b.gas_limit)],
          ['难度', number(b.difficulty)],
          ['大小', number(b.size) + ' 字节'],
        ]}
      />
      <div className="pager">
        {b.number > 0 && <a href={'/block/' + (b.number - 1)}>← 上一块</a>}
        {next && <a href={'/block/' + (b.number + 1)}>下一块 →</a>}
      </div>
      <h2>区块内交易</h2>
      <Transactions rows={rows} />
    </>
  );
}
function Transaction({ t, waiting, hash }) {
  if (!t)
    return (
      <div className="card notice">
        {waiting === null ? (
          '交易已提交，等待打包。'
        ) : (
          <>
            节点已返回区块 <a href={'/block/' + waiting}>#{number(waiting)}</a>，等待本地索引。
          </>
        )}
        <p className="mono">
          <Hash value={hash} />
        </p>
        <a href={'/tx/' + hash}>刷新交易状态 →</a>
      </div>
    );
  const price = BigInt(t.effective_gas_price || 0),
    fee = price * BigInt(t.gas_used || 0),
    input = t.input || '0x';
  return (
    <Detail
      rows={[
        ['交易哈希', <Hash value={t.hash} />, true],
        ['状态', <Status status={t.status} />],
        [
          '所在区块',
          <>
            <a href={'/block/' + t.block_number}>{number(t.block_number)}</a>{' '}
            <span className="muted">{t.timestamp != null ? time(t.timestamp) : ''}</span>
          </>,
        ],
        ['发送方', <Address value={t.from_addr} />, true],
        ['接收方', <Address value={t.to_addr || t.contract_address} />, true],
        ['金额', <b>{units(t.value)} NLOC</b>],
        [
          '手续费',
          <>
            {units(fee)} NLOC{' '}
            <span className="muted">
              （gas {number(t.gas_used)} × {units(price, 9, false)} gwei）
            </span>
          </>,
        ],
        ['Gas 上限', number(t.gas)],
        ['Nonce', t.nonce],
        ['类型', t.type],
        [
          '输入数据',
          input.length > 202 ? (
            <details>
              <summary>查看完整输入（{number(Math.floor((input.length - 2) / 2))} 字节）</summary>
              <div className="input-data">{input}</div>
            </details>
          ) : (
            input
          ),
          true,
        ],
      ]}
    />
  );
}
function Account(p) {
  const { address, label, balance, nonce, total, mined } = p;
  return (
    <>
      <Detail
        rows={[
          [
            '地址',
            <>
              {label && (
                <>
                  <span className="tag ok">{label}</span>{' '}
                </>
              )}
              {p.names?.[address] && (
                <>
                  <span className="tag ok" title="当前主域名">
                    {p.names[address]}
                  </span>{' '}
                </>
              )}
              <Hash value={address} />
            </>,
            true,
          ],
          ['余额', <b>{balance === null ? '查询失败' : units(balance) + ' NLOC'}</b>],
          ['发出交易数', (nonce ?? '—') + '（nonce）'],
          ['相关交易', number(total) + ' 笔（转入 + 转出）'],
          ['挖出区块', number(mined) + ' 个'],
        ]}
      />
      <h2>转账记录</h2>
      <Transactions {...p} />
      <Pager {...p} path={'/address/' + address} />
    </>
  );
}
function Blocks({ rows }) {
  return (
    <Table label="区块" headers={['区块', '时间 · UTC+8', '矿工', '交易', 'Gas 用量']}>
      {rows.map((b) => (
        <tr key={b.hash}>
          <td data-label="区块">
            <a href={'/block/' + b.number}>{number(b.number)}</a>
          </td>
          <td data-label="时间 · UTC+8">{time(b.timestamp)}</td>
          <td className="mono" data-label="矿工">
            <Address value={b.miner} compact />
          </td>
          <td data-label="交易">{b.tx_count} 笔</td>
          <td data-label="Gas 用量">{number(b.gas_used)}</td>
        </tr>
      ))}
    </Table>
  );
}
function Content(p) {
  if (p.message)
    return (
      <div className="card notice">
        {p.message}
        {p.title === '404' && (
          <>
            <a href={p.root}>回首页</a>。
          </>
        )}
      </div>
    );
  if (p.kind === 'home') return <Dashboard initial={p.data} />;
  if (p.kind === 'tx') return <Transaction {...p} />;
  if (p.kind === 'address') return <Account {...p} />;
  if (p.kind === 'block') return <Block {...p} />;
  const blocks = p.kind === 'blocks';
  return (
    <>
      <p className="sub">
        已索引 {number(p.total)} {blocks ? '个区块，按高度倒序排列。' : '笔交易，最新记录在前。'}
      </p>
      {blocks ? <Blocks {...p} /> : <Transactions {...p} />}
      <Pager {...p} path={'/' + p.kind} />
    </>
  );
}
export default function Explorer(p) {
  const { title, kind, root } = p;
  const section = p.message ? null : kind === 'block' ? 'blocks' : kind === 'tx' ? 'txs' : kind;
  const web = process.env.NEXT_PUBLIC_SITE_URL || 'https://nloc.cc';
  return (
    <>
      <Head>
        <title>{title + ' · NodeLoc 区块浏览器'}</title>
        <meta name="theme-color" content="#0b1116" />
        <link rel="icon" href="/icon.svg" />
        <link rel="stylesheet" href="/styles/explorer.css" />
      </Head>
      <a className="skip" href="#main">
        跳到主要内容
      </a>
      <header className="topbar">
        <div className="wrap">
          <a className="brand" href={root} aria-label="NodeLoc 区块浏览器首页">
            <img src="/icon.svg" alt="" />
            <div>
              NodeLoc<span>CHAIN EXPLORER</span>
            </div>
          </a>
          <nav className="nav" aria-label="区块浏览器导航">
            {[
              ['home', root, '概览'],
              ['blocks', '/blocks', '区块'],
              ['txs', '/txs', '交易'],
            ].map(([id, href, text]) => (
              <a key={id} href={href} aria-current={section === id ? 'page' : undefined}>
                {text}
              </a>
            ))}
            <a href={web + '/'}>官网 ↗</a>
          </nav>
          <a className="wallet" href={web + '/add'}>
            添加到钱包 ↗
          </a>
        </div>
      </header>
      <main id="main" className="wrap">
        {section !== 'home' && (
          <>
            <div className="command">
              <div className="crumb">
                <a href={root}>区块浏览器</a> / {title}
              </div>
              <Search />
            </div>
            <h1>{title}</h1>
          </>
        )}
        <Names.Provider value={p.names || {}}>
          <Content {...p} />
        </Names.Provider>
      </main>
      <footer className="foot">
        <div className="wrap">
          <span>NodeLoc 社区链 · 测试阶段，NLOC 暂无价值，请勿投入真钱</span>
          <span>
            <a href="https://github.com/lezi-fun/nodeloc-chain">源代码 ↗</a>　·　Chain ID 20261212
          </span>
        </div>
      </footer>
    </>
  );
}
