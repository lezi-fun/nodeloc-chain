const explorer = process.env.NEXT_PUBLIC_EXPLORER_URL || 'https://explorer2.nloc.cc';
export default function Site({ section, personal = false, children }) {
  return (
    <div className={personal ? 'personal' : undefined}>
      <link rel="stylesheet" href="/styles/base.css" precedence="base" />
      <link rel="stylesheet" href={'/styles/' + section + '.css'} precedence="page" />
      <a className="skip" href="#main">
        跳到主要内容
      </a>
      <header className="topbar">
        <div className="shell head">
          <a className="brand" href="/">
            <img src="/icon.svg" alt="" />
            NodeLoc
          </a>
          <nav className="nav" aria-label="主导航">
            <a href="/" aria-current={section === 'index' ? 'page' : undefined}>
              首页
            </a>
            <a
              href="/names"
              id="catalog-link"
              aria-current={section === 'names' && !personal ? 'page' : undefined}
            >
              域名
            </a>
            <a href="/add" aria-current={section === 'add' ? 'page' : undefined}>
              添加网络
            </a>
            <a href={explorer} className="external">
              区块浏览器
              <svg aria-hidden="true" viewBox="0 0 24 24">
                <path d="M5 19 19 5M6 5h13v13" />
              </svg>
            </a>
            <a href="/names?view=mine" id="personal-link" aria-current={personal ? 'page' : undefined}>
              我的
            </a>
          </nav>
        </div>
      </header>
      <main className="shell main" id="main" tabIndex={-1}>
        {children}
      </main>
      <footer className="foot">
        <div className="shell foot-inner">
          <span>NodeLoc 社区实验链 · 测试阶段，请勿投入真钱</span>
          <div className="foot-links">
            <a href="https://github.com/lezi-fun/nodeloc-chain">GitHub 源码</a>
            <a href={explorer}>链上数据</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
