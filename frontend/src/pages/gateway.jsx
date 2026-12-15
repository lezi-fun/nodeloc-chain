import Head from 'next/head';
import { gatewayProps } from '../server/gateway';
import { ZERO } from '../lib/network';
import { units, time } from '../lib/format';
export const getServerSideProps = async (ctx) => gatewayProps(ctx);
const stamp = (ts) => time(ts).slice(0, 16) + ' (UTC+8)';
function Body(p) {
  const { domain, manage, names, now, holder, expiry, ns, price, target } = p;
  if (p.message)
    return (
      <>
        <h1>{p.heading}</h1>
        <p className="sub">{p.message}</p>
        {p.button && (
          <a className="btn" href={names}>
            去域名管理页
          </a>
        )}
      </>
    );
  if (p.info)
    return (
      <>
        <h1>nloc.cc</h1>
        <p className="sub">NodeLoc 链域名解析网关。</p>
        <div className="row">链上域名这样访问：</div>
        <div className="row mono">alice.loc → alice.nloc.cc</div>
        <div className="row mono">alice.nodeloc → alice_nl.nloc.cc</div>
        <p className="note">
          域名主人在链上设置主页链接后，访问对应地址会自动跳转；未设置或未注册时显示状态与注册引导。
        </p>
        <a className="btn" href={names}>
          去域名管理页
        </a>
      </>
    );
  if (target)
    return (
      <>
        <h1>{domain}</h1>
        <p className="sub">正在跳转到域名主人设置的主页：</p>
        <div className="row">
          <a href={target}>{target}</a>
        </div>
        <p className="note">目标地址由域名主人在链上设置，NodeLoc 网关不对其内容负责。</p>
      </>
    );
  if (holder !== ZERO)
    return (
      <>
        <h1>{domain}</h1>
        <p className="sub">这个域名已在 NodeLoc 链上注册。</p>
        <div className="row">
          <span className="k">持有者：</span>
          <a className="mono" href={p.explorer + '/address/' + holder}>
            {holder}
          </a>
        </div>
        {ns === 0 ? (
          <div className="row">
            <span className="k">有效期：</span>永久（身份名不续费）
          </div>
        ) : (
          expiry > 0 && (
            <div className="row">
              <span className="k">到期时间：</span>
              {stamp(expiry)}（还剩约 {Math.max(0, Math.floor((expiry - now) / 86400))} 天）
            </div>
          )
        )}
        <p className="note">
          {!p.enabled
            ? '本网关未启用解析合约，无法跳转，请联系网关管理员。'
            : p.invalid
              ? '跳转地址无效或指向自身，网关已忽略该记录。'
              : '域名主人尚未设置主页链接（或解析记录尚未生效）。'}
        </p>
        <a className="btn" href={manage}>
          去设置主页链接
        </a>
      </>
    );
  if (ns === 0)
    return (
      <>
        <h1>{domain}</h1>
        <p className="sub">这个身份名尚未被认领。</p>
        <p className="note">
          .nodeloc 是身份名，按 NodeLoc
          论坛用户名一对一分配、本人免费认领，不能抢注他人的用户名。如果你就是 {p.label}{' '}
          本人，可以去域名管理页认领。
        </p>
        <a className="btn" href={manage}>
          去认领身份名
        </a>
      </>
    );
  const expired = expiry > 0 && expiry <= now;
  return (
    <>
      <h1>{domain}</h1>
      <p className="sub">{expired ? '这个域名已过期，可以重新注册。' : '这个域名尚未注册。'}</p>
      {expired && (
        <div className="row">
          <span className="k">原到期时间：</span>
          {stamp(expiry)}
        </div>
      )}
      <div className="row">
        <span className="k">注册价格：</span>
        {price === null ? '?' : units(price)} NLOC / 年
      </div>
      <p className="note">.loc 先到先得，注册后可设置主页链接，访问本页会自动跳转到你的主页。</p>
      <a className="btn" href={manage}>
        去注册域名
      </a>
    </>
  );
}
export default function Gateway(p) {
  return (
    <>
      <Head>
        <title>{p.title + ' · NodeLoc 域名'}</title>
        <meta name="theme-color" content="#0b1116" />
        <link rel="stylesheet" href="/styles/gateway.css" />
      </Head>
      <main>
        <header>
          <a className="brand" href="https://nloc.cc/">
            <img src="/icon.svg" width="34" height="34" alt="" />
            NodeLoc
          </a>
          <a href={p.names}>域名服务 ↗</a>
        </header>
        <div className="card">
          <div className="label">NODELOC / 域名网关</div>
          <Body {...p} />
        </div>
        <footer>
          <span>NodeLoc 社区实验链</span>
          <a href={p.explorer}>区块浏览器 ↗</a>
        </footer>
      </main>
    </>
  );
}
