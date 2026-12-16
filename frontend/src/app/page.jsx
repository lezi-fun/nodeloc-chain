import Site from '../components/Site';
import Hero from '../components/Hero';

export const metadata = {
  title: 'NodeLoc 社区链 · nloc.cc',
  description: 'NodeLoc 社区实验链：NLOC 代币、链上域名、钱包和节点入口。',
};
export default function Home() {
  return (
    <Site section="index">
      <Hero />
      <dl className="metrics" aria-label="网络参数">
        <div>
          <dt>
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 16V8l6 8V8" />
            </svg>
            <span>代币</span>
          </dt>
          <dd>NLOC</dd>
        </div>
        <div>
          <dt>
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M10 3 6 21m12-18-4 18M4 9h17M3 15h17" />
            </svg>
            <span>链 ID</span>
          </dt>
          <dd>20261212</dd>
        </div>
        <div>
          <dt>
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5" />
            </svg>
            <span>共识机制</span>
          </dt>
          <dd>Ethash PoW</dd>
        </div>
        <div>
          <dt>
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M7 6 1 12l6 6m10-12 6 6-6 6M14 3l-4 18" />
            </svg>
            <span>合约环境</span>
          </dt>
          <dd>EVM</dd>
        </div>
      </dl>

      <section className="section" aria-labelledby="domain-title">
        <div className="section-heading domain-heading">
          <div>
            <h2 id="domain-title">链上域名</h2>
            <p>一次查询两种后缀，无需连接钱包。</p>
          </div>
          <a className="btn" href="/names?view=mine">
            我的域名 · 设置跳转 →
          </a>
        </div>
        <div className="grid domains">
          <article className="card">
            <div className="card-label">01 / 论坛身份</div>
            <h3>
              <code>.nodeloc</code>
            </h3>
            <p>与 NodeLoc 论坛用户名一一对应。用 NodeLoc 登录验证用户名后免费自助认领，认领后可转让，无需续费。</p>
            <p className="small">
              <a href="/names">认领或管理身份名 →</a>
            </p>
          </article>
          <article className="card">
            <div className="card-label">02 / 自选域名</div>
            <h3>
              <code>.loc</code>
            </h3>
            <p>先到先得，以 NLOC 注册。可转让，365 天一期。</p>
            <dl className="prices" aria-label="注册费用，每 365 天">
              <div>
                <dt>3 个字符</dt>
                <dd>1,000 NLOC</dd>
              </div>
              <div>
                <dt>4 个字符</dt>
                <dd>500 NLOC</dd>
              </div>
              <div>
                <dt>5 个及以上</dt>
                <dd>100 NLOC</dd>
              </div>
            </dl>
          </article>
        </div>
      </section>

      <section className="help-grid grid" aria-label="网关与节点">
        <article className="card">
          <div className="card-label">03 / 解析网关</div>
          <h2>用域名打开你的主页</h2>
          <p>持有者设置主页链接后，访问对应网关地址即可打开。</p>
          <div className="gateway-list">
            <div>
              <code>alice.loc</code>
              <span aria-hidden="true">→</span>
              <code>alice.nloc.cc</code>
            </div>
            <div>
              <code>alice.nodeloc</code>
              <span aria-hidden="true">→</span>
              <code>alice_nl.nloc.cc</code>
            </div>
          </div>
        </article>
        <article className="card">
          <div className="card-label">04 / 节点与链上数据</div>
          <h2>参与网络</h2>
          <p>查区块、地址和交易，或按文档运行节点。</p>
          <div className="actions card-actions">
            <a className="btn" href={process.env.NEXT_PUBLIC_EXPLORER_URL || 'https://explorer.nloc.cc'}>
              查看区块浏览器 ↗
            </a>
            <a className="btn" href="https://github.com/lezi-fun/nodeloc-chain/blob/main/join.md">
              节点加入指南 ↗
            </a>
          </div>
        </article>
      </section>
    </Site>
  );
}
