import { createContext, useContext, useEffect, useState, useRef } from 'react';
import { number, short, units } from '../lib/format.js';

export function Search() {
  return (
    <form className="search" action="/search" method="get" role="search">
      <label htmlFor="chain-search" className="sr-only">
        搜索链上记录
      </label>
      <input
        id="chain-search"
        name="q"
        type="search"
        placeholder="域名、地址、区块号或哈希"
        autoComplete="off"
        spellCheck="false"
        required
      />
      <button type="submit">
        搜索 <span aria-hidden="true">↗</span>
      </button>
    </form>
  );
}
export const Names = createContext({});
export function Address({ value, compact }) {
  const name = useContext(Names)[value?.toLowerCase()];
  if (!value) return <span className="muted">创建合约</span>;
  return (
    <a href={'/address/' + value} title={value}>
      {name ? (
        <>
          {name} <span className="muted">{compact ? short(value) : value}</span>
        </>
      ) : compact ? (
        short(value)
      ) : (
        value
      )}
    </a>
  );
}
export function Status({ status }) {
  const [kind, text] =
    status === 1 ? ['ok', '成功'] : status === 0 ? ['err', '失败'] : ['muted', '未知'];
  return <span className={'tag ' + kind}>{text}</span>;
}
export function Hash({ value }) {
  const [available, setAvailable] = useState(false),
    [text, set] = useState('复制');
  const timer = useRef();
  useEffect(() => {
    setAvailable(!!navigator.clipboard?.writeText);
    return () => clearTimeout(timer.current);
  }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      set('已复制');
    } catch {
      set('请手动复制');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => set('复制'), 2000);
  }
  return value ? (
    <>
      {value}
      <button
        hidden={!available}
        type="button"
        className="copy"
        data-copy={value}
        aria-live="polite"
        onClick={copy}
      >
        {text}
      </button>
    </>
  ) : (
    '—'
  );
}
export function Table({ headers, children, label }) {
  if (!children?.length) return <div className="card empty">暂无{label}记录</div>;
  return (
    <div className="card table-region" role="region" aria-label={label} tabIndex={0}>
      <table className="list-table">
        <thead>
          <tr>
            {headers.map((h) => (
              <th scope="col" key={h}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
function Direction({ tx, address }) {
  if (!address) return null;
  const [kind, text] =
    tx.from_addr === address && tx.to_addr === address
      ? ['warn', '自转']
      : (tx.to_addr || tx.contract_address) === address
        ? ['in', '转入']
        : ['out', '转出'];
  return (
    <>
      {' '}
      <span className={'tag ' + kind}>{text}</span>
    </>
  );
}
export function Transactions({ rows, address }) {
  return (
    <Table headers={['交易哈希', '区块', '发送 → 接收', '金额', '状态']} label="交易">
      {rows.map((t) => (
        <tr key={t.hash}>
          <td className="mono" data-label="交易哈希">
            <a href={'/tx/' + t.hash}>{short(t.hash)}</a>
          </td>
          <td className="num" data-label="区块">
            <a href={'/block/' + t.block_number}>{number(t.block_number)}</a>
          </td>
          <td className="mono" data-label="发送 → 接收">
            <div className="route-pair">
              <Address value={t.from_addr} compact />
              <span className="muted" aria-label="发送到">
                →
              </span>
              <Address value={t.to_addr || t.contract_address} compact />
            </div>
          </td>
          <td className="num" data-label="金额">
            <span>
              {units(t.value)} NLOC
              <Direction tx={t} address={address} />
            </span>
          </td>
          <td data-label="状态">
            <Status status={t.status} />
          </td>
        </tr>
      ))}
    </Table>
  );
}
export function Pager({ page, per, total, path }) {
  const pages = Math.max(1, Math.ceil(total / per));
  return (
    <div className="pager">
      {(total > per || page > 0) && (
        <>
          <span className="page-number">
            {page < pages ? '第 ' + number(page + 1) + ' / ' + number(pages) + ' 页' : '超出页码范围'}
          </span>
          {page > 0 && <a href={path + '?page=' + Math.min(page - 1, pages - 1)}>← 较新</a>}
          {page + 1 < pages && <a href={path + '?page=' + (page + 1)}>更早 →</a>}
        </>
      )}
    </div>
  );
}
