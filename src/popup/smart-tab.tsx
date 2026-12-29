import React, { useCallback, useEffect, useState } from 'react';
import { formatAssetAmount, shortAddress } from '../shared/format';
import { translate, translateError, type Locale, type TranslationKey } from '../shared/i18n';
import { validateRpcUrl } from '../shared/rpc-url';
import type { ChainPublicInfo, SmartAccountRecord, SmartOpRecord, SmartState, WalletState } from '../shared/types';
import { errorToText, sendUi } from '../shared/ui-client';
import { b64UrlDecode, b64UrlEncode, hexToBytes } from '../shared/webauthn';
import { formatTimestamp, parseDecimalAmount } from '../shared/format';
import { AppIcon } from '../shared/icons';

function bufToB64Url(buf: ArrayBuffer): string { return b64UrlEncode(new Uint8Array(buf)); }
function b64UrlToBuf(text: string): ArrayBuffer {
  const bytes = b64UrlDecode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function createPasskey(options: { rp: { name: string; id: string }; user: { id: string; name: string; displayName: string }; challenge: string; pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>; authenticatorSelection: { residentKey: string; userVerification: string }; attestation: 'none'; timeout: number }) {
  if (!navigator.credentials?.create) throw new Error('WebAuthn is not available');
  const publicKey = {
    rp: options.rp,
    user: { ...options.user, id: b64UrlToBuf(options.user.id) },
    challenge: b64UrlToBuf(options.challenge),
    pubKeyCredParams: options.pubKeyCredParams,
    authenticatorSelection: options.authenticatorSelection,
    attestation: options.attestation,
    timeout: options.timeout,
  } as PublicKeyCredentialCreationOptions;
  const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
  if (!cred) throw new Error('Passkey creation returned no credential');
  const resp = cred.response as AuthenticatorAttestationResponse;
  return { id: cred.id, rawId: bufToB64Url(cred.rawId), clientDataJSON: bufToB64Url(resp.clientDataJSON), attestationObject: bufToB64Url(resp.attestationObject) };
}

async function getPasskey(options: { challenge: string; rpId: string; credentialId: string; timeout: number }) {
  if (!navigator.credentials?.get) throw new Error('WebAuthn is not available');
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: b64UrlToBuf(options.challenge),
      rpId: options.rpId,
      allowCredentials: [{ type: 'public-key', id: b64UrlToBuf(options.credentialId) }],
      userVerification: 'preferred',
      timeout: options.timeout,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('Passkey assertion returned no credential');
  const resp = cred.response as AuthenticatorAssertionResponse;
  return { id: cred.id, rawId: bufToB64Url(cred.rawId), clientDataJSON: bufToB64Url(resp.clientDataJSON), authenticatorData: bufToB64Url(resp.authenticatorData), signature: bufToB64Url(resp.signature) };
}

const OP_LABEL: Record<SmartOpRecord['status'], TranslationKey> = {
  pending: 'smart.opPending', included: 'smart.opIncluded', finalized: 'smart.opFinalized', failed: 'smart.opFailed',
};

export function SmartTab({ state, chain, setState }: { state: WalletState; chain: ChainPublicInfo; setState: (s: WalletState) => void }) {
  const locale = state.settings.locale as Locale;
  const t = useCallback((key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params), [locale]);
  const err = useCallback((e: unknown) => errorToText(e, (x) => translateError(locale, x)), [locale]);
  const isQms = chain.chainId === 19480;
  const currentEoa = state.selectedAddress;
  const [smart, setSmart] = useState<SmartState | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [bundlerInput, setBundlerInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (): Promise<SmartState | null> => {
    if (!isQms) return null;
    try {
      const s = await sendUi({ type: 'smart.state' });
      setSmart(s);
      setSelectedId((prev) => (prev && s.accounts.some((a) => a.id === prev) ? prev : (s.accounts[s.accounts.length - 1]?.id ?? '')));
      return s;
    } catch (e) {
      setError(err(e));
      return null;
    }
  }, [isQms, err]);

  useEffect(() => { setError(null); setNotice(null); setSmart(null); if (isQms) void load(); }, [isQms, load, state.selectedAddress]);
  useEffect(() => {
    if (!smart?.ops.some((o) => o.status === 'pending' || o.status === 'included')) return;
    const timer = setInterval(() => {
      void sendUi({ type: 'smart.refreshOps' }).then((s) => { setSmart(s); }).catch(() => undefined);
    }, 2500);
    return () => clearInterval(timer);
  }, [smart]);

  const selected: SmartAccountRecord | undefined = smart?.accounts.find((a) => a.id === selectedId);
  const eoaRecord = smart?.accounts.find((a) => a.kind === 'eoa7702' && a.address.toLowerCase() === (currentEoa ?? '').toLowerCase());

  async function saveBundler() {
    setError(null); setNotice(null);
    const url = bundlerInput.trim();
    const check = validateRpcUrl(url);
    if (!check.ok || !check.originPattern) { setError(t(`error.${check.error ?? 'RPC_URL_INVALID'}` as TranslationKey)); return; }
    setBusy('bundler');
    try {
      const granted = await chrome.permissions.request({ origins: [check.originPattern] });
      if (!granted) { setError(t('error.RPC_PERMISSION_DENIED')); return; }
      const next = await sendUi({ type: 'wallet.updateSettings', patch: { bundlerUrl: url } });
      setState(next);
      setBundlerInput('');
      setNotice(t('smart.bundlerSaved'));
      await load();
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(null);
    }
  }

  async function createPasskeyAccount() {
    setError(null); setNotice(null);
    if (!navigator.credentials?.create) { setError(t('smart.passkeyNotSupported')); return; }
    setBusy('register');
    try {
      const prep = await sendUi({ type: 'smart.preparePasskey' });
      const credential = await createPasskey(prep.options);
      const res = await sendUi({ type: 'smart.completePasskey', requestId: prep.requestId, credential, label: `Passkey ${(smart?.accounts.filter((a) => a.kind === 'passkey').length ?? 0) + 1}` });
      setSmart(res.state);
      setSelectedId(res.account.id);
      setNotice(`${t('smart.accounts')}: ${shortAddress(res.account.address, 10, 6)}`);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(null);
    }
  }

  async function sendSponsored() {
    setError(null); setNotice(null);
    if (!selected) { setError(t('smart.noAccounts')); return; }
    let valueWei: string;
    try { valueWei = parseDecimalAmount(amount, 18).toString(); } catch { setError(t('error.INVALID_AMOUNT')); return; }
    setBusy('send');
    try {
      if (selected.kind === 'passkey') {
        const prep = await sendUi({ type: 'smart.preparePasskeyUserOp', accountId: selected.id, to: to.trim(), valueWei });
        setBusy('passkey');
        const assertion = await getPasskey(prep.options);
        setBusy('send');
        await sendUi({ type: 'smart.submitPasskeyUserOp', requestId: prep.requestId, assertion });
      } else {
        await sendUi({ type: 'smart.sendEcdsaUserOp', accountId: selected.id, to: to.trim(), valueWei });
      }
      setAmount('');
      await load();
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(null);
    }
  }

  async function upgradeEoa() {
    setError(null); setNotice(null);
    setBusy('upgrade');
    try {
      const res = await sendUi({ type: 'smart.upgradeCurrentEoa' });
      setSmart(res.state);
      setSelectedId(res.account.id);
      setNotice(`${t('smart.upgraded')} · ${res.txHash.slice(0, 12)}…`);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(null);
    }
  }

  let bundlerHost = '—';
  if (smart?.bundlerUrl) {
    try { bundlerHost = new URL(smart.bundlerUrl).host; } catch { /* invalid values are never saved */ }
  }
  const selectedBalance = selected && smart ? smart.balances[selected.address] : undefined;

  const heading = (
    <div className="page-heading">
      <div className="page-heading-row">
        <div className="page-heading-copy">
          <div>
            <span className="eyebrow">{t('smart.erc4337')}</span>
            <h1>{t('smart.pageTitle')}</h1>
          </div>
        </div>
        {isQms && <div className="page-heading-action"><span className="network-pill"><span className="network-dot" />QMS Testnet</span></div>}
      </div>
      <p className="page-subtitle">{t('smart.subtitle')}</p>
    </div>
  );

  if (!isQms) {
    return (
      <div className="tab-body smart-tab" data-testid="smart-tab">
        {heading}
        <div className="notice-card warning"><AppIcon name="smart" size={20} /><p data-testid="smart-not-qms">{t('smart.notQms')}</p></div>
      </div>
    );
  }

  return (
    <div className="tab-body smart-tab" data-testid="smart-tab">
      {heading}
      {error && <div className="banner danger" role="alert" data-testid="smart-error">{error}</div>}
      {notice && <div className="banner ok" data-testid="smart-notice">{notice}</div>}
      <div className="status-strip" data-testid="smart-pq-status"><span><AppIcon name="shield" size={17} /></span><p>{t('smart.pqStatus')}</p></div>

      <section className="surface-card smart-account-card">
        <div className="card-topline">
          <div>
            <span className="eyebrow">{t('smart.accounts')}</span>
            <h2>{selected ? selected.label : t('smart.noAccountTitle')}</h2>
          </div>
          {selected && <span className="kind-badge"><AppIcon name={selected.kind === 'passkey' ? 'key' : 'smart'} size={13} />{t(selected.kind === 'passkey' ? 'smart.kindPasskey' : 'smart.kind7702')}</span>}
        </div>
        {smart && smart.accounts.length > 0 ? (
          <>
            <div className="smart-select-shell">
              <select data-testid="smart-account-select" value={selectedId} onChange={(e) => setSelectedId(e.target.value)} aria-label={t('smart.accounts')}>
                {smart.accounts.map((a) => <option key={a.id} value={a.id}>{a.label} · {t(a.kind === 'passkey' ? 'smart.kindPasskey' : 'smart.kind7702')} · {shortAddress(a.address, 6, 4)}</option>)}
              </select>
              <AppIcon name="chevronDown" size={15} />
            </div>
            {selected && (
              <div className="smart-balance-panel">
                <span>{t('smart.balance')}</span>
                <div className="smart-balance">{selectedBalance !== undefined ? formatAssetAmount(selectedBalance as string, 6) : '…'} <small>QMS</small></div>
                <p className="smart-account-meta mono break" data-testid="smart-selected-address">
                  {selected.address} · {t('smart.balance')}: {selectedBalance !== undefined ? formatAssetAmount(selectedBalance as string, 6) : '…'} QMS
                </p>
              </div>
            )}
            <p className="smart-sponsored"><AppIcon name="sparkle" size={14} />{t('smart.sponsoredBadge')}</p>
          </>
        ) : (
          <div className="smart-empty">
            <div className="smart-ill"><AppIcon name="key" size={26} /></div>
            <p>{t('smart.passkeyHint')}</p>
          </div>
        )}
        <button type="button" className={`btn btn-with-icon ${smart && smart.accounts.length > 0 ? 'ghost' : 'primary'}`} data-testid="create-passkey-btn" disabled={busy !== null} onClick={() => void createPasskeyAccount()}>
          <span>{busy === 'register' ? t('smart.registering') : t('smart.createPasskey')}</span><AppIcon name="key" size={17} />
        </button>
      </section>

      {smart && smart.accounts.length > 0 && selected && (
        <section className="surface-card form-card smart-send-card">
          <div className="card-title-row"><span className="setting-icon accent-tone"><AppIcon name="send" size={18} /></span><div><h3>{t('smart.sendTitle')}</h3><p className="card-hint">{t('smart.sendHint')}</p></div></div>
          <label className="field"><span>{t('smart.recipient')}</span><input data-testid="smart-to-input" className="mono" autoComplete="off" spellCheck={false} placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="field"><span>{t('smart.amount')}</span><div className="amount-input"><input data-testid="smart-amount-input" inputMode="decimal" autoComplete="off" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} /><span>QMS</span></div></label>
          <button type="button" className="btn primary btn-with-icon" data-testid="smart-send-btn" disabled={busy !== null || !selected || !to.trim() || !amount.trim()} onClick={() => void sendSponsored()}>
            <span>{busy === 'send' ? t('smart.sending') : busy === 'passkey' ? t('smart.signingPasskey') : t('smart.sendBtn')}</span><AppIcon name="send" size={17} />
          </button>
        </section>
      )}

      <section className="surface-card form-card smart-upgrade-card" data-testid="smart-upgrade-section">
        <div className="card-title-row"><span className="setting-icon"><AppIcon name="smart" size={18} /></span><h3>{t('smart.upgradeTitle')}</h3></div>
        <p className="card-hint">{t('smart.upgradeHint')}</p>
        <div className="smart-eoa-row"><span>{t('smart.currentEoa')}</span><strong className="mono">{currentEoa ? shortAddress(currentEoa, 10, 6) : '—'}</strong></div>
        {eoaRecord ? (
          <div className="banner ok small" data-testid="smart-eoa-upgraded"><AppIcon name="check" size={15} />{t('smart.upgraded')} · {shortAddress(eoaRecord.address, 8, 6)}</div>
        ) : (
          <button type="button" className="btn ghost btn-with-icon" data-testid="upgrade-7702-btn" disabled={busy !== null || !currentEoa} onClick={() => void upgradeEoa()}>
            <span>{busy === 'upgrade' ? t('smart.upgrading') : t('smart.upgradeBtn')}</span><AppIcon name="smart" size={17} />
          </button>
        )}
      </section>

      <section className="section smart-ops" data-testid="smart-ops-section">
        <div className="section-head"><h2>{t('smart.opsTitle')}</h2><button type="button" className="link-btn refresh-link" onClick={() => void load()}><AppIcon name="refresh" size={14} /><span>{t('common.refresh')}</span></button></div>
        {!smart || smart.ops.length === 0 ? (
          <div className="empty-state compact"><div className="empty-icon"><AppIcon name="smart" size={21} /></div><p>{t('smart.noOps')}</p></div>
        ) : (
          <ul className="tx-list" data-testid="smart-ops-list">
            {smart.ops.map((op) => (
              <li key={op.userOpHash} className="tx-item" data-testid={`smart-op-${op.userOpHash}`} data-userop-hash={op.userOpHash} data-status={op.status}>
                <div className="tx-row static-row">
                  <span className={`dir ${op.status === 'failed' ? 'out' : 'in'}`}><AppIcon name="smart" size={16} /></span>
                  <span className="tx-main">
                    <strong>{formatAssetAmount(op.valueWei, 6)} QMS → {shortAddress(op.to, 6, 4)}</strong>
                    <span className="tx-sub mono">{op.userOpHash.slice(0, 18)}… · {formatTimestamp(op.createdAt, locale)}</span>
                  </span>
                  <span className="tx-side"><span className={`badge status-${op.status === 'finalized' ? 'finalized' : op.status === 'failed' ? 'reverted' : op.status === 'included' ? 'included' : 'pending'}`} data-testid="smart-op-status">{t(OP_LABEL[op.status])}</span></span>
                </div>
                {op.txHash && <div className="tx-details op-tx-link"><span>tx</span><a className="link mono small break" href={`https://testnet.qmsscan.io/tx/${op.txHash}`} target="_blank" rel="noreferrer">{op.txHash}</a></div>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="surface-card settings-card smart-bundler-card" data-testid="smart-bundler-section">
        <div className="card-title-row">
          <span className="setting-icon"><AppIcon name="globe" size={18} /></span>
          <div className="smart-bundler-head"><h3>{t('smart.bundler')}</h3><span className="rpc-status" data-testid="smart-bundler-current">{bundlerHost}</span></div>
        </div>
        <details className="disclosure">
          <summary><span>{t('smart.bundlerConfig')}</span><AppIcon name="chevronDown" size={15} /></summary>
          <div className="rpc-input-row">
            <input data-testid="smart-bundler-input" type="password" autoComplete="off" spellCheck={false} placeholder={t('smart.bundlerPlaceholder')} value={bundlerInput} onChange={(e) => setBundlerInput(e.target.value)} />
            <button type="button" className="btn ghost small-btn" data-testid="smart-bundler-save-btn" disabled={busy !== null || !bundlerInput.trim()} onClick={() => void saveBundler()}>{t('smart.bundlerSave')}</button>
          </div>
        </details>
      </section>
    </div>
  );
}

void hexToBytes;
