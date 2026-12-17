import Site from '../../components/Site';
import Domains from './Domains';
export const viewport = { interactiveWidget: 'resizes-content' };
const personal = (q) => q.view === 'mine';
export async function generateMetadata({ searchParams }) {
  return {
    title: personal(await searchParams) ? '我的域名 · NodeLoc' : '域名管理 · NodeLoc',
    description: '查询、认领或注册 NodeLoc 链上的 .nodeloc 与 .loc 域名。',
  };
}
export default async function Names({ searchParams }) {
  const q = await searchParams;
  return (
    <Site section="names" personal={personal(q)}>
      <link rel="stylesheet" href="/styles/zone.css" precedence="zone" />
      <link rel="stylesheet" href="/styles/domains.css" precedence="domains" />
      <Domains personal={personal(q)} preset={typeof q.name === 'string' ? q.name : ''} />
    </Site>
  );
}
