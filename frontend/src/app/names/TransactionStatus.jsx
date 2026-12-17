import Icon from './Icon';
import { brief, EXPLORER } from '../../lib/network';

export default function TransactionStatus({ kind, hash, children, showHash = false }) {
  return (
    <span key={kind} className="tx-content">
      {kind === 'ok' && <Icon name="check" />}
      {kind === 'pending' && <span className="tx-spinner" aria-hidden="true" />}
      {children}
      {hash && (
        <a
          className="tx-link"
          href={EXPLORER + '/tx/' + hash}
          title={hash}
          target="_blank"
          rel="noopener noreferrer"
        >
          查看交易{showHash && <span className="mono"> {brief(hash)}</span>} ↗
        </a>
      )}
    </span>
  );
}
