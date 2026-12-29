import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  formatAssetAmount,
  formatGweiWithUnit,
  safeJsonStringify,
  shortAddress,
} from '../shared/format';
import { translate, translateError, translateWarning, type Locale, type TranslationKey } from '../shared/i18n';
import type { DappRequestView, WalletState } from '../shared/types';
import { errorToText, onUiEvent, sendUi, UiError } from '../shared/ui-client';
import { AppIcon } from '../shared/icons';

function titleKey(kind: DappRequestView['kind']): TranslationKey {
  switch (kind) {
    case 'connect': return 'approval.connectTitle';
    case 'sendTransaction': return 'approval.sendTitle';
    case 'personal_sign': return 'approval.signTitle';
    case 'typed_data': return 'approval.typedTitle';
    case 'switch_chain': return 'approval.switchTitle';
  }
}

function sourceLabel(kind: DappRequestView['kind']): TranslationKey {
  switch (kind) {
    case 'connect': return 'approval.connectBody';
    case 'switch_chain': return 'approval.switchBody';
    case 'personal_sign': return 'approval.signNote';
    case 'typed_data': return 'approval.signNote';
    case 'sendTransaction': return 'approval.feeNote';
  }
}

function ApprovalApp() {
  const id = useMemo(() => new URLSearchParams(location.search).get('id') ?? '', []);
  const [view, setView] = useState<DappRequestView | null>(null);
  const [locale, setLocale] = useState<Locale>('en-US');
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const t = useCallback((key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params), [locale]);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

  const loadWalletLocale = useCallback(async () => {
    try {
      const state = await sendUi({ type: 'wallet.state' }) as WalletState;
      setLocale(state.settings.locale);
    } catch { /* default en-US */ }
  }, []);

  const load = useCallback(async () => {
    if (!id) { setExpired(true); return; }
    try {
      const pending = await sendUi({ type: 'dapp.getPending', id });
      setView(pending);
      setExpired(false);
    } catch (e) {
      if (e instanceof UiError && (e.code === 'REQUEST_EXPIRED' || e.code === 'BACKGROUND_UNAVAILABLE')) setExpired(true);
      else setError(errorToText(e, (x) => translateError(locale, x)));
    }
  }, [id, locale]);

  useEffect(() => {
    void loadWalletLocale();
    void load();
    const off = onUiEvent(() => { void load(); });
    const timer = setInterval(() => { void load(); }, 1500);
    return () => { off(); clearInterval(timer); };
  }, [load, loadWalletLocale]);

  async function resolve(approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      await sendUi({ type: 'dapp.resolve', id, approve, phishingAcknowledged: ack });
      if (!approve) {
        setView(null);
      }
    } catch (e) {
      setError(errorToText(e, (x) => translateError(locale, x)));
      void load();
    } finally {
      setBusy(false);
    }
  }

  if (expired) {
    return (
      <div className="approval-shell" data-testid="approval-expired">
        <header className="approval-header">
          <div className="approval-brand"><img src="icons/icon-32.png" alt="" width={34} height={34} /><div><strong>{t('app.name')}</strong><span>{t('approval.title')}</span></div></div>
        </header>
        <main className="approval-body center approval-state">
          <div className="state-visual neutral"><AppIcon name="activity" size={30} /></div>
          <h2>{t('approval.expired')}</h2>
          <p className="muted small">{t('approval.expiredHint')}</p>
        </main>
      </div>
    );
  }
  if (!view) {
    return (
      <div className="approval-shell" data-testid="approval-loading">
        <header className="approval-header">
          <div className="approval-brand"><img src="icons/icon-32.png" alt="" width={34} height={34} /><div><strong>{t('app.name')}</strong><span>{t('approval.title')}</span></div></div>
        </header>
        <main className="approval-body center approval-state"><div className="spinner" /><p className="muted">{t('common.loading')}</p>{error && <div className="banner danger">{error}</div>}</main>
      </div>
    );
  }

  const { phishing } = view;
  const p = view.preparedTx;
  const blockLevel = phishing.level === 'block';
  const needsAck = blockLevel;
  const disabled = busy || (needsAck && !ack);

  return (
    <div className="approval-shell" data-testid="approval-page">
      <header className="approval-header">
        <div className="approval-brand"><img src="icons/icon-32.png" alt="" width={34} height={34} /><div><strong>{t('app.name')}</strong><span>{t('approval.title')}</span></div></div>
        <span className="pill"><span className="network-dot" />{t('common.testnet')}</span>
      </header>
      <main className="approval-body">
        {phishing.level !== 'ok' && (
          <section className={`phishing-banner ${phishing.level}`} data-testid="phishing-banner" data-level={phishing.level}>
            <div className="phishing-head"><AppIcon name="warning" size={18} />{t('phishing.banner')}</div>
            {phishing.displayHost !== phishing.host && (
              <div className="phishing-domain">“{phishing.displayHost}” <span className="mono small">({phishing.host})</span></div>
            )}
            <ul>
              {phishing.warnings.map((w, i) => <li key={i}>{translateWarning(locale, w.code, w.params)}</li>)}
            </ul>
          </section>
        )}

        <section className="approval-card request-hero">
          <div className="request-kind"><span className="request-kind-icon"><AppIcon name="globe" size={14} /></span>{t('approval.dappRequest')} · {t(titleKey(view.kind))}</div>
          <h1 className="request-title">{view.summary}</h1>
          <div className="approval-origin-box">
            <span className="site-avatar"><AppIcon name="globe" size={19} /></span>
            <div className="origin-details" data-testid="approval-origin">
              <small>{t('approval.requestFrom')}</small>
              <strong>{phishing.displayHost}</strong>
              <span className="muted small mono break">{view.origin}</span>
            </div>
          </div>
          <dl className="request-meta">
            <div><dt>{t('approval.method')}</dt><dd className="mono">{view.method}</dd></div>
            <div><dt>{t('approval.chain')}</dt><dd>{view.chainName} ({view.chainId})</dd></div>
          </dl>
          <p className="request-note"><AppIcon name="info" size={15} /><span>{t(sourceLabel(view.kind), { from: view.chainName, to: view.targetChainName ?? '' })}</span></p>
        </section>

        {view.kind === 'connect' && (
          <section className="approval-card detail-card">
            <div className="card-title-row"><span className="setting-icon accent-tone"><AppIcon name="key" size={18} /></span><h3>{t('approval.account')}</h3></div>
            <div className="address-panel compact"><span className="mono break small" data-testid="approval-account">{String((view.params as { requestedAccount?: string } | null)?.requestedAccount ?? '')}</span></div>
          </section>
        )}

        {view.kind === 'sendTransaction' && p && (
          <section className="approval-card tx-review-card" data-testid="approval-tx">
            <div className="approval-section-title"><span className="eyebrow">{t('send.reviewTitle')}</span></div>
            <div className="approval-amount">
              <span>{t('approval.amountLabel')}</span>
              <strong>{formatAssetAmount(p.valueWei, 8)} <small>{p.summary.assetSymbol}</small></strong>
            </div>
            <div className="party-list">
              <div className="party-row"><span className="party-icon"><AppIcon name="send" size={16} /></span><div><small>{t('common.from')}</small><span className="mono break">{p.from}</span></div></div>
              <div className="party-row"><span className="party-icon accent"><AppIcon name="receive" size={16} /></span><div><small>{t('common.to')}</small><span className="mono break">{p.to}</span></div></div>
            </div>
            <dl className="summary-rows">
              <div><dt>{t('send.estimatedFee')}</dt><dd>{formatAssetAmount(p.estimatedFeeWei, 10)} {p.summary.assetSymbol}</dd></div>
              <div className="summary-emphasis"><dt>{t('send.maxCost')}</dt><dd>{formatAssetAmount(p.maxTotalCostWei, 10)} {p.summary.assetSymbol}</dd></div>
            </dl>
            <div className="banner ok small approval-sim" data-testid="approval-simulation"><AppIcon name="check" size={15} /><span>{t('approval.simulated', { gas: p.estimatedGas, limit: p.gasLimit })}</span></div>
            <details className="disclosure">
              <summary><span>{t('send.feeDetails')}</span><AppIcon name="chevronDown" size={15} /></summary>
              <dl className="detail-list">
                <div><dt>{t('send.nextBaseFee')}</dt><dd>{formatGweiWithUnit(p.nextBaseFeePerGas)}</dd></div>
                <div><dt>{t('send.priority')}</dt><dd>{formatGweiWithUnit(p.maxPriorityFeePerGas)}</dd></div>
                <div><dt>{t('send.maxFee')}</dt><dd>{formatGweiWithUnit(p.maxFeePerGas)}</dd></div>
              </dl>
              <p className="muted tiny">{t('send.gasEstimate', { estimate: p.estimatedGas, limit: p.gasLimit, buffer: p.gasBufferBps / 100 })}</p>
              <p className="muted tiny">{t('send.feeNote')}</p>
            </details>
          </section>
        )}

        {view.kind === 'personal_sign' && view.signMessage && (
          <section className="approval-card detail-card" data-testid="approval-message">
            <div className="card-title-row"><span className="setting-icon accent-tone"><AppIcon name="edit" size={18} /></span><h3>{t('approval.message')}</h3></div>
            <div className="address-panel compact"><span className="mono break small">{(view.signMessage as { address: string }).address}</span></div>
            <pre className="message-box">{view.signMessage.text}</pre>
          </section>
        )}

        {view.kind === 'typed_data' && view.typedData !== undefined && (
          <section className="approval-card detail-card" data-testid="approval-typed-data">
            <div className="card-title-row"><span className="setting-icon accent-tone"><AppIcon name="edit" size={18} /></span><h3>{t('approval.typedData')}</h3></div>
            <dl className="summary-rows compact-rows">
              <div><dt>{t('approval.primaryType')}</dt><dd className="mono break">{String((view.typedData as { primaryType?: string }).primaryType ?? '')}</dd></div>
              <div><dt>{t('approval.domain')}</dt><dd className="mono break">{safeJsonStringify((view.typedData as { domain?: unknown }).domain, 1200)}</dd></div>
            </dl>
            <pre className="message-box">{safeJsonStringify((view.typedData as { message?: unknown }).message, 2500)}</pre>
          </section>
        )}

        {view.kind === 'switch_chain' && (
          <section className="approval-card detail-card">
            <div className="switch-row">
              <div className="switch-network"><small>{t('common.from')}</small><strong>{view.chainName}</strong></div>
              <span className="switch-arrow"><AppIcon name="chevronRight" size={18} /></span>
              <div className="switch-network target"><small>{t('common.to')}</small><strong>{view.targetChainName} ({view.targetChainId})</strong></div>
            </div>
          </section>
        )}

        {view.warnings.length > 0 && (
          <ul className="warnings" data-testid="approval-warnings">
            {view.warnings.map((w, i) => <li key={`${w.code}-${i}`} className={`warning ${w.severity}`}>{translateWarning(locale, w.code, w.params)}</li>)}
          </ul>
        )}

        <details className="raw-details disclosure">
          <summary><span>{t('approval.rawParams')}</span><AppIcon name="chevronDown" size={15} /></summary>
          <pre data-testid="raw-params">{safeJsonStringify(view.params)}</pre>
          <p className="muted tiny">request id: <span className="mono">{view.id}</span></p>
        </details>

        {needsAck && (
          <label className="check-row danger-check" data-testid="phishing-ack-row">
            <input type="checkbox" data-testid="phishing-ack" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            <span>{t('phishing.ack')}</span>
          </label>
        )}

        {error && <div className="banner danger" role="alert" data-testid="approval-error">{error}</div>}

        <p className="approval-confirm-note"><AppIcon name="shield" size={15} /><span>{t('approval.confirmHint')}</span></p>
        <footer className="approval-actions">
          <button type="button" className="btn ghost" data-testid="approval-reject" disabled={busy} onClick={() => void resolve(false)}>{t('approval.reject')}</button>
          <button type="button" className="btn primary btn-with-icon" data-testid="approval-approve" disabled={disabled} onClick={() => void resolve(true)}>
            <span>{busy ? t('approval.processing') : t(view.kind === 'connect' ? 'approval.approveConnect' : 'approval.approve')}</span><AppIcon name="check" size={17} />
          </button>
        </footer>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<React.StrictMode><ApprovalApp /></React.StrictMode>);
