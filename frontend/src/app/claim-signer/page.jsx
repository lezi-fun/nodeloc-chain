import Site from '../../components/Site';
import Switch from './Switch';

export const metadata = { title: '切换认领签发方 · NodeLoc' };
export default function ClaimSigner() {
  return (
    <Site section="names">
      <section className="page-intro">
        <div className="eyebrow">ADMIN / 认领签发</div>
        <h1>启用自助认领</h1>
        <p className="lead">
          把 Registrar 的 claimSigner 切到后端热签名钱包后，用户即可通过 NodeLoc
          登录自助认领自己的 .nodeloc 身份名。
        </p>
      </section>
      <section className="card">
        <Switch />
      </section>
    </Site>
  );
}
