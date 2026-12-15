import { renderToStaticMarkup } from 'react-dom/server';
import { Chart, Stats, NodeState, Activity } from '../../explorer/Dashboard';
import { time } from '../../lib/format';
import { overview } from '../../server/explorer';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const data = await overview();
  if (req.query.format === 'data') return res.json(data);
  // Preserve the original JSON fragment contract for existing dashboards.
  res.json({
    'node-state': renderToStaticMarkup(<NodeState data={data} />),
    chart: renderToStaticMarkup(<Chart data={data} />),
    stats: renderToStaticMarkup(<Stats data={data} />),
    activity: renderToStaticMarkup(<Activity data={data} />),
    'as-of': time(data.now) + ' UTC+8',
  });
}
