import { claimStatus } from '../../../../server/claim';

export const dynamic = 'force-dynamic';
export async function GET() {
  return Response.json(await claimStatus(), { headers: { 'Cache-Control': 'no-store' } });
}
