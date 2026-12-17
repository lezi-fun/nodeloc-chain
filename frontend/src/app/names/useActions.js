'use client';
import { useRef, useState } from 'react';
import { rpc, request, ADDRESS, HASH, REGISTRAR, RESOLVER, NFT, ZERO } from '../../lib/network';
import { registrar, resolver, wrapper, domains, typedVoucher, read, zoneABI } from '../../lib/domains';

export async function waitForReceipt(hash) {
  const deadline = Date.now() + 120000;
  let receipt;
  do {
    receipt = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (receipt) break;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  } while (Date.now() < deadline);
  if (!['0x1', '0x0'].includes(receipt?.status))
    throw Error('交易状态待确认。请核对链上结果，避免重复提交。');
  if (receipt.status === '0x0') throw Error('交易已回滚。');
}

export function useActions(wallet, notify, refresh) {
  const { session, current, account, ready } = wallet;
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  async function sign(label, claimant, deadline) {
    await ready();
    if (!wallet.signerAdmin) throw Error('当前钱包不是凭证签发方。');
    const payload = typedVoucher(label, claimant, deadline);
    const signature = await request(session.p, 'eth_signTypedData_v4', [
      account,
      JSON.stringify(payload),
    ]);
    if (current.current !== session || !/^0x[0-9a-f]{130}$/i.test(signature))
      throw Error('账户已切换或签名格式错误。');
    return signature;
  }
  async function submit({
    method,
    args,
    description,
    item,
    value = 0n,
    to = REGISTRAR,
    report = notify,
    stillOpen = () => true,
  }) {
    if (locked.current) return false;
    locked.current = true;
    setPending(true);
    let hash;
    try {
      await ready();
      if (to === NFT) await domains.check();
      if (item) {
        const live = await domains.ownership(item.domain, account);
        if (
          ['id', 'receiver', 'holder', 'deposited'].some((k) => live[k] !== item[k]) ||
          (!live.deposited && live.holder !== account)
        )
          throw Error('域名状态变化，请刷新后重试。');
      }
      // A Web3 URI pasted in the quick editor must keep all existing DNS rows.
      if (method === 'publishContent') {
        const currentZone = await domains.zone('zoneFor', [item.ns, item.label]);
        if (currentZone.route) throw Error('网关方式已有变化，请打开解析管理核对。');
        const records = Array.from(currentZone.records, (r) => Array.from(r));
        args = [item.ns, item.label, currentZone.revision, records, args[2]];
        method = 'setZone';
        to = await domains.zoneAddress();
      }
      if (method === 'setRecord' && (await domains.res('registrar')).toLowerCase() !== REGISTRAR)
        throw Error('解析合约与注册合约不匹配。');
      if (method.startsWith('transfer') && NFT) {
        const address = args[1];
        if (item.receiver === address && item.receiver !== ZERO) {
          const controller = await read(rpc, wrapper, address, 'controller');
          const proof = await read((m, p) => request(session.p, m, p), wrapper, NFT, 'inspect', [
            item.ns,
            item.label,
            account,
          ]);
          if (
            controller.toLowerCase() !== NFT ||
            proof.receiver.toLowerCase() !== address ||
            proof.holder.toLowerCase() !== account
          )
            throw Error('钱包与页面的接收地址不一致，已停止转入。请稍后刷新。');
        } else if (address === NFT || (await domains.token('isVault', [address])))
          throw Error('请通过「我的」迁移，不要手动转让给接收合约。');
      }
      if (
        NFT &&
        (method.startsWith('transfer') || method === 'safeTransferFrom') &&
        args[1] === (await domains.zoneAddress())
      )
        throw Error('不能将域名转给 DNS 合约。');
      const zoneWrite = ['setZone', 'setPrimary', 'clearPrimary'].includes(method);
      if (zoneWrite) {
        if (!item || item.deposited || to !== (await domains.zoneAddress()))
          throw Error('DNS 合约异常。');
        const walletRPC = (m, p) => request(session.p, m, p);
        const linked = await read(walletRPC, wrapper, NFT, 'zone');
        if (linked.toLowerCase() !== to) throw Error('钱包与页面的 DNS 合约不一致。');
        if (method === 'setZone') {
          const live = await domains.zone('zoneFor', [item.ns, item.label]);
          if (live.revision !== args[2]) throw Error('解析配置已变更，请重新打开后编辑。');
        }
      }
      const abi = zoneWrite
        ? zoneABI
        : to === REGISTRAR
          ? registrar
          : to === RESOLVER
            ? resolver
            : wrapper;
      const data = abi.encodeFunctionData(method, args);
      await ready();
      if (!stillOpen() || current.current !== session) throw Error('账户或页面已切换。');
      report('正在请求钱包确认：' + description + '…', 'signing');
      hash = await request(session.p, 'eth_sendTransaction', [
        { from: account, to, value: '0x' + value.toString(16), data },
      ]);
      if (!HASH.test(hash)) {
        hash = null;
        throw Error('钱包未返回有效交易哈希。');
      }
      if (current.current !== session) return false;
      report('已发送，等待确认 · ' + description, 'pending', hash);
      await waitForReceipt(hash);
      if (current.current !== session) return false;
      refresh();
      if (
        method === 'setRecord' &&
        (await domains.res('getRecord', args.slice(0, 2)).catch(() => null)) !== args[2]
      ) {
        report('交易已打包，暂未读到预期的跳转记录。请重新查询后核对。', 'warn', hash);
      } else
        report(
          description + (method === 'setRecord' ? ' 已确认。网关缓存约 15 秒后刷新。' : ' 已确认。'),
          'ok',
          hash,
        );
      return true;
    } catch (e) {
      if (current.current === session)
        report(e.code === 4001 ? '你取消了交易。' : e.message || '操作失败', 'warn', hash);
      return false;
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  async function transfer(item, raw) {
    const address = raw.trim().toLowerCase();
    if (!ADDRESS.test(address) || address === ZERO)
      return notify('转让地址格式不对，请检查钱包地址。', 'err');
    const nft = !!item.id;
    if (address === NFT || address === item.receiver)
      return notify('请使用「我的」中的迁移入口。', 'warn');
    const note = nft ? ' 的 NFT 和域名控制权一并转给 ' : ' 转让到 ';
    const warning = nft
      ? '跳转、主域名与 DNS 记录将失效。'
      : '旧设置将暂停生效。如果域名转回原钱包，未清除的设置可能恢复。建议先清除不再使用的记录。';
    if (!confirm('确认将 ' + item.domain + note + address + '？' + warning + '转出后无法撤回。')) return;
    return submit({
      item,
      method: nft ? 'safeTransferFrom' : item.ns ? 'transferLoc' : 'transferIdentity',
      to: nft ? NFT : REGISTRAR,
      args: nft ? [account, address, item.id] : [item.label, address],
      description: '转让 ' + item.domain,
    });
  }
  return { sign, pending, submit, transfer };
}
