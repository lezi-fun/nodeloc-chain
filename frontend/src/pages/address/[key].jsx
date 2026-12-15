import { explorerProps } from '../../server/explorer';
export { default } from '../../explorer/Explorer';

export async function getServerSideProps(ctx) {
  return explorerProps(ctx, 'address');
}
