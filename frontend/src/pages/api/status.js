import { status } from '../../server/db';
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.json(status());
}
