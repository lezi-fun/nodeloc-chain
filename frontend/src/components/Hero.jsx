'use client';
import { useState, useEffect, useRef } from 'react';
import { parseName } from '../lib/names';
import Artwork from './Artwork';

export default function Hero() {
  const [ready, setReady] = useState(false);
  const [value, setValue] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const root = useRef(null);
  const domain = parseName(value, true);
  const invalid = !domain && (submitted || value.trim().length >= 3);
  const hint = domain
    ? domain.domain + ' → ' + domain.host
    : invalid
      ? '请输入有效的 .loc 或 .nodeloc 域名，名字为 3–32 位且不能是保留名。'
      : '只输入名字默认访问 .loc，也支持 .nodeloc';
  const action = paused ? '播放动画' : '暂停动画';
  function submit(e) {
    e.preventDefault();
    setSubmitted(true);
    if (!domain) return e.currentTarget.elements.name.focus();
    location.assign(
      e.nativeEvent.submitter?.id === 'manage'
        ? '/names?name=' + domain.domain
        : 'https://' + domain.host + '/',
    );
  }
  function reset() {
    root.current?.style.removeProperty('--rx');
    root.current?.style.removeProperty('--ry');
  }
  function tilt(e) {
    if (paused || reduced || e.pointerType !== 'mouse') return;
    const el = e.currentTarget,
      box = el.getBoundingClientRect();
    el.style.setProperty('--rx', (0.5 - (e.clientY - box.top) / box.height) * 10 + 'deg');
    el.style.setProperty('--ry', ((e.clientX - box.left) / box.width - 0.5) * 16 + 'deg');
  }
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => {
      setReduced(media.matches);
      reset();
    };
    change();
    setReady(true);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return (
    <section
      ref={root}
      className={paused || reduced ? 'hero paused' : 'hero'}
      onPointerMove={tilt}
      onPointerLeave={reset}
      aria-labelledby="home-title"
    >
      <div className="hero-copy">
        <div className="eyebrow">NODELOC NETWORK / 社区测试网</div>
        <h1 id="home-title">
          NodeLoc <span>社区链</span>
        </h1>
        <p className="lead">
          NodeLoc 论坛社区共建的 EVM 实验链。
          <br />
          参与挖矿、查询交易，用链上域名连接你的主页。
        </p>
        <form
          onSubmit={submit}
          className="domain-search"
          action="/names"
          role="search"
          aria-label="链上域名直达"
        >
          <div className="domain-bar">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M3 12h18M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18" />
            </svg>
            <input
              id="quick-name"
              aria-invalid={invalid}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setSubmitted(false);
              }}
              name="name"
              aria-label="访问或管理链上域名"
              placeholder="输入域名，如 alice.loc"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck="false"
              required
              aria-describedby="quick-status"
            />
            <button className="primary" id="visit" type="submit" hidden={!ready}>
              访问 ↗
            </button>
            <button id="manage" type="submit">
              查询 / 管理
            </button>
          </div>
          <div id="quick-status" role="status" className={invalid ? 'invalid' : undefined}>
            {hint}
          </div>
        </form>
        <div className="actions">
          <a className="btn" href={process.env.NEXT_PUBLIC_EXPLORER_URL || 'https://explorer2.nloc.cc'}>
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 20V12L3 7m9 5 9-5M7.5 4.5l9 5" />
            </svg>
            浏览区块 →
          </a>
          <a className="btn" href="/add">
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M19 8V5a1 1 0 0 0-1-1H6a3 3 0 0 0-3 3v11a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-3M3 7c0 1 1 2 3 2h14a1 1 0 0 1 1 1v2m0 0h-4a2 2 0 1 0 0 4h4v-4zm-4 2h.1" />
            </svg>
            添加到钱包
          </a>
        </div>
      </div>
      <Artwork />
      <button
        className="motion-control"
        type="button"
        aria-label={action}
        title={action}
        hidden={!ready || reduced}
        onClick={() => {
          reset();
          setPaused(!paused);
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 20 20">
          <path className="pause" d="M5 4h3v12H5zm7 0h3v12h-3z" />
          <path className="play" d="M5 3v14l12-7z" />
        </svg>
      </button>
    </section>
  );
}
