import Site from '../../components/Site';
import AddNetwork from './AddNetwork';
import { Copy } from '../../components/Wallets';
import { CHAIN, CHAIN_ID } from '../../lib/network';
export const metadata = {
  title: '添加网络 · NodeLoc',
  description: '选择钱包一键添加 NodeLoc，或复制网络参数手动添加。',
};
const fields = [
  ['网络名称', CHAIN.chainName],
  ['RPC URL', CHAIN.rpcUrls[0]],
  ['链 ID', String(CHAIN_ID)],
  ['货币符号', CHAIN.nativeCurrency.symbol],
  ['区块浏览器', CHAIN.blockExplorerUrls[0]],
];
export default function Add() {
  return (
    <Site section="add">
      <section className="page-intro" aria-labelledby="add-title">
        <div className="eyebrow">NETWORK SETUP / 钱包设置</div>
        <h1 id="add-title">添加 NodeLoc 网络</h1>
        <p className="lead">钱包检测成功后可一键添加，也可复制参数手动配置。此页面不发起转账。</p>
      </section>
      <div className="tool-grid">
        <AddNetwork />
        <section className="card" aria-labelledby="params-heading">
          <div className="card-label">02 / 手动配置</div>
          <h2 id="params-heading">网络参数</h2>
          <p>在钱包里打开「添加自定义网络」，逐项填写以下信息。</p>
          <table className="param-table" aria-labelledby="params-heading">
            <tbody>
              {fields.map(([key, value]) => (
                <tr key={key}>
                  <th scope="row">{key}</th>
                  <td className="val">{value}</td>
                  <td className="act">
                    <Copy className="copy" value={value} aria-label={'复制' + key} data-copy={value} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="notice">NodeLoc 是社区实验链；NLOC 与社区能量的兑换机制尚未落地。</p>
        </section>
      </div>
      <section className="card help-grid" aria-labelledby="next-heading">
        <h2 id="next-heading">网络添加完成了？</h2>
        <p>现在可以查询域名、认领你的 .nodeloc 身份名，或注册 .loc。</p>
        <div className="actions card-actions">
          <a className="btn" href="/names">
            前往域名管理 →
          </a>
        </div>
      </section>
    </Site>
  );
}
