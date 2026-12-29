import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { isAddress } from 'viem';
import {
  formatAssetAmount,
  formatGweiAmount,
  formatGweiWithUnit,
  formatTimestamp,
  parseDecimalAmount,
  parseGweiToWei,
  safeJsonStringify,
  shortAddress,
} from '../shared/format';
import { hasTranslation, translate, translateError, translateWarning, type TranslationKey, type Locale } from '../shared/i18n';
import type {
  BackupSessionView,
  ChainPublicInfo,
  DappRequestView,
  FeeQuote,
  Hex,
  HistoryResponse,
  PreparedTx,
  ReplacementMode,
  ReplacementQuote,
  TxRecord,
  WalletState,
  WarningItem,
} from '../shared/types';
import { copyText, errorToText, onUiEvent, sendUi, UiError } from '../shared/ui-client';
import { validateRpcUrl } from '../shared/rpc-url';
import { AppIcon, type IconName } from '../shared/icons';
import { SmartTab } from './smart-tab';

type T = (key: TranslationKey, params?: Record<string, string | number>) => string;

function useLocale(state: WalletState | null): { locale: Locale; t: T; err: (e: unknown) => string } {
  const locale = state?.settings.locale ?? 'en-US';
  const t: T = useCallback((key, params) => translate(locale, key, params), [locale]);
  const err = useCallback((e: unknown) => (e instanceof UiError ? translateError(locale, e) : e instanceof Error ? translateError(locale, { code: 'DEFAULT', message: e.message }) : translateError(locale, { code: 'DEFAULT', message: '' })), [locale]);
  return { locale, t, err };
}

function BrandHeader({ locale, onToggleLocale, right }: { locale: Locale; onToggleLocale: () => void; right?: React.ReactNode }) {
  return (
    <header className="app-header">
      <div className="brand">
        <img src="icons/icon-32.png" alt="" width={34} height={34} />
        <div>
          <strong>{translate(locale, 'app.name')}</strong>
          <span>{translate(locale, 'app.tagline')}</span>
        </div>
      </div>
      <div className="header-actions">
        {right}
        <button type="button" className="language-pill" onClick={onToggleLocale} data-testid="language-toggle">
          {locale === 'zh-CN' ? 'EN' : '中文'}
        </button>
      </div>
    </header>
  );
}

function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return <div className="banner danger" role="alert" data-testid="error-banner">{message}</div>;
}

function Warnings({ items, locale }: { items: WarningItem[]; locale: Locale }) {
  if (items.length === 0) return null;
  return (
    <ul className="warnings" data-testid="warnings">
      {items.map((w, i) => (
        <li key={`${w.code}-${i}`} className={`warning ${w.severity}`} data-warning-code={w.code}>
          {translateWarning(locale, w.code, w.params)}
        </li>
      ))}
    </ul>
  );
}

function FlowSteps({ labels, current }: { labels: string[]; current: number }) {
  return (
    <ol className="flow-steps" aria-label={labels.join(' → ')}>
      {labels.map((label, index) => {
        const state = index < current ? 'done' : index === current ? 'current' : 'upcoming';
        return (
          <li key={label} className={`flow-step ${state}`} aria-current={index === current ? 'step' : undefined}>
            <span className="flow-step-mark">{index < current ? <AppIcon name="check" size={13} strokeWidth={2.4} /> : index + 1}</span>
            <small>{label}</small>
          </li>
        );
      })}
    </ol>
  );
}

function PageHeading({ eyebrow, title, subtitle, onBack, backLabel, action }: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="page-heading">
      <div className="page-heading-row">
        <div className="page-heading-copy">
          {onBack && <button type="button" className="back-icon-btn" onClick={onBack} aria-label={backLabel} title={backLabel}><AppIcon name="arrowLeft" size={19} /></button>}
          <div>
            {eyebrow && <span className="eyebrow">{eyebrow}</span>}
            <h1>{title}</h1>
          </div>
        </div>
        {action && <div className="page-heading-action">{action}</div>}
      </div>
      {subtitle && <p className="page-subtitle">{subtitle}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Onboarding / lock
// ---------------------------------------------------------------------------

function Onboarding({ state, setState, locale, t, err }: { state: WalletState; setState: (s: WalletState) => void; locale: Locale; t: T; err: (e: unknown) => string }) {
  const [mode, setMode] = useState<'welcome' | 'create' | 'import'>('welcome');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mnemonic, setMnemonic] = useState('');
  const [wordCount, setWordCount] = useState<12 | 24>(12);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggleLocale() {
    try {
      setState(await sendUi({ type: 'wallet.updateSettings', patch: { locale: locale === 'zh-CN' ? 'en-US' : 'zh-CN' } }));
    } catch {
      /* language toggle is non-critical */
    }
  }

  async function submit() {
    setError(null);
    if (password.length < 8) return setError(t('onboarding.passwordTooShort'));
    if (password !== confirm) return setError(t('onboarding.passwordMismatch'));
    setBusy(true);
    try {
      const next = mode === 'create'
        ? await sendUi({ type: 'wallet.createVault', password, wordCount })
        : await sendUi({ type: 'wallet.importVault', password, mnemonic });
      setPassword('');
      setConfirm('');
      setMnemonic('');
      setState(next);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen onboarding-screen">
      <BrandHeader locale={locale} onToggleLocale={toggleLocale} />
      <main className="screen-body onboarding-body">
        {mode === 'welcome' && (
          <section className="welcome" data-testid="welcome-screen">
            <div className="welcome-visual" aria-hidden="true">
              <span className="welcome-ring ring-one" />
              <span className="welcome-ring ring-two" />
              <span className="welcome-orbit-dot dot-one" />
              <span className="welcome-orbit-dot dot-two" />
              <div className="welcome-logo"><img src="icons/icon-128.png" alt="" width={84} height={84} /></div>
            </div>
            <div className="welcome-copy">
              <span className="eyebrow">{t('onboarding.eyebrow')}</span>
              <h1>{t('onboarding.welcomeTitle')}</h1>
              <p>{t('onboarding.welcomeSubtitle')}</p>
            </div>
            <div className="welcome-trust">
              <span><AppIcon name="shield" size={15} />{t('onboarding.trustLocal')}</span>
              <span><AppIcon name="globe" size={15} />{t('onboarding.trustNetwork')}</span>
            </div>
            <div className="welcome-actions stack">
              <button type="button" className="btn primary btn-with-icon" data-testid="create-wallet-btn" onClick={() => setMode('create')}><span>{t('onboarding.create')}</span><AppIcon name="chevronRight" size={18} /></button>
              <button type="button" className="btn ghost btn-with-icon" data-testid="import-wallet-btn" onClick={() => setMode('import')}><span>{t('onboarding.import')}</span><AppIcon name="chevronRight" size={18} /></button>
            </div>
            <p className="welcome-note">{t('onboarding.note')}</p>
          </section>
        )}
        {mode !== 'welcome' && (
          <section className="card form-card onboarding-form">
            <button type="button" className="back-link" onClick={() => { setMode('welcome'); setError(null); }}><AppIcon name="arrowLeft" size={16} />{t('onboarding.backToWelcome')}</button>
            <div className="form-intro">
              <span className="eyebrow">{t(mode === 'create' ? 'onboarding.trustLocal' : 'onboarding.trustNetwork')}</span>
              <h2>{t(mode === 'create' ? 'onboarding.createTitle' : 'onboarding.importTitle')}</h2>
              <p className="muted small">{t(mode === 'create' ? 'onboarding.createNext' : 'onboarding.importNote')}</p>
            </div>
            <ErrorBanner message={error} />
            {mode === 'import' && (
              <label className="field">
                <span>{t('onboarding.mnemonicLabel')}</span>
                <textarea
                  data-testid="mnemonic-input"
                  rows={4}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t('onboarding.mnemonicPlaceholder')}
                  value={mnemonic}
                  onChange={(e) => setMnemonic(e.target.value)}
                />
              </label>
            )}
            {mode === 'create' && (
              <label className="field">
                <span>{t('onboarding.wordCount')}</span>
                <select data-testid="word-count-select" value={wordCount} onChange={(e) => setWordCount(Number(e.target.value) === 24 ? 24 : 12)}>
                  <option value={12}>{t('onboarding.words12')}</option>
                  <option value={24}>{t('onboarding.words24')}</option>
                </select>
              </label>
            )}
            <label className="field">
              <span>{t('onboarding.password')}</span>
              <input data-testid="password-input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <label className="field">
              <span>{t('onboarding.confirmPassword')}</span>
              <input data-testid="password-confirm-input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />
            </label>
            <p className="form-hint"><AppIcon name="info" size={14} /><span>{t('onboarding.passwordHint')}</span></p>
            <button type="button" className="btn primary btn-with-icon" data-testid="submit-onboarding-btn" disabled={busy} onClick={() => void submit()}>
              <span>{busy ? t('common.loading') : t(mode === 'create' ? 'onboarding.createButton' : 'onboarding.importButton')}</span><AppIcon name="chevronRight" size={18} />
            </button>
          </section>
        )}
      </main>
    </div>
  );
}

function LockScreen({ state, setState, locale, t, err }: { state: WalletState; setState: (s: WalletState) => void; locale: Locale; t: T; err: (e: unknown) => string }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = state.selectedAddress;

  async function unlock() {
    setError(null);
    setBusy(true);
    try {
      const next = await sendUi({ type: 'wallet.unlock', password });
      setPassword('');
      setState(next);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggleLocale() {
    try {
      setState(await sendUi({ type: 'wallet.updateSettings', patch: { locale: locale === 'zh-CN' ? 'en-US' : 'zh-CN' } }));
    } catch { /* ignore */ }
  }

  return (
    <div className="screen">
      <BrandHeader locale={locale} onToggleLocale={toggleLocale} />
      <main className="screen-body lock-layout">
        <section className="card form-card lock-card" data-testid="lock-screen">
          <div className="lock-visual"><AppIcon name="lock" size={30} /></div>
          <span className="eyebrow">{t('lock.eyebrow')}</span>
          <h2>{t('lock.title')}</h2>
          <p className="muted">{t('lock.subtitle')}</p>
          {address && <div className="address-chip">{shortAddress(address, 10, 6)}</div>}
          <ErrorBanner message={error} />
          <label className="field">
            <span>{t('onboarding.password')}</span>
            <input data-testid="unlock-password-input" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void unlock(); }} />
          </label>
          <button type="button" className="btn primary btn-with-icon" data-testid="unlock-btn" disabled={busy || !password} onClick={() => void unlock()}>
            <span>{busy ? t('lock.unlocking') : t('lock.unlock')}</span><AppIcon name="chevronRight" size={18} />
          </button>
        </section>
      </main>
    </div>
  );
}

function BackupFlow({ state, setState, locale, t, err }: { state: WalletState; setState: (s: WalletState) => void; locale: Locale; t: T; err: (e: unknown) => string }) {
  const session = state.backupSession as BackupSessionView;
  const [phase, setPhase] = useState<'reveal' | 'confirm'>('reveal');
  const [mode, setMode] = useState<'safe' | 'full'>('safe');
  const [index, setIndex] = useState(0);
  const [word, setWord] = useState<string | null>(null);
  const [fullWords, setFullWords] = useState<string[]>([]);
  const [fullLoading, setFullLoading] = useState(false);
  const [fullAttempt, setFullAttempt] = useState(0);
  const [seen, setSeen] = useState<Set<number>>(new Set());
  const [answers, setAnswers] = useState<string[]>(() => session.challengeIndices.map(() => ''));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode !== 'full' || phase !== 'reveal') return undefined;
    let cancelled = false;
    setFullLoading(true);
    setError(null);
    setFullWords([]);
    setSeen(new Set());
    void (async () => {
      try {
        const words: string[] = [];
        for (let i = 0; i < session.wordCount; i++) {
          // Keep the same one-word-per-request capability API; collect them only for this view.
          const res = await sendUi({ type: 'wallet.backupWord', sessionId: session.id, index: i });
          if (cancelled) return;
          words.push(res.word);
        }
        if (cancelled) return;
        setFullWords(words);
        setSeen(new Set(words.map((_, i) => i)));
      } catch (e) {
        if (!cancelled) setError(err(e));
      } finally {
        if (!cancelled) setFullLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [mode, phase, fullAttempt, session.id, session.wordCount, err]);

  async function reveal() {
    setError(null);
    try {
      const res = await sendUi({ type: 'wallet.backupWord', sessionId: session.id, index });
      setWord(res.word);
      setSeen((prev) => new Set(prev).add(index));
    } catch (e) {
      setError(err(e));
    }
  }
  function next() {
    setWord(null);
    setIndex((i) => Math.min(i + 1, session.wordCount - 1));
  }
  function selectMode(nextMode: 'safe' | 'full') {
    if (nextMode === mode) return;
    setError(null);
    setWord(null);
    setIndex(0);
    setSeen(new Set());
    setFullWords([]);
    setFullLoading(nextMode === 'full');
    setMode(nextMode);
  }
  function goConfirm() {
    if (seen.size < session.wordCount) return;
    setError(null);
    setWord(null);
    setFullWords([]);
    setFullLoading(false);
    setPhase('confirm');
  }
  function retryFull() {
    setError(null);
    setFullLoading(true);
    setFullAttempt((attempt) => attempt + 1);
  }
  async function confirm() {
    setError(null);
    setBusy(true);
    try {
      const nextState = await sendUi({
        type: 'wallet.confirmBackup',
        sessionId: session.id,
        answers: session.challengeIndices.map((idx, i) => ({ index: idx, word: answers[i] ?? '' })),
      });
      setState(nextState);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  }

  const fullLoadingVisible = fullLoading || (mode === 'full' && fullWords.length === 0 && !error);

  return (
    <div className="screen">
      <BrandHeader locale={locale} onToggleLocale={() => undefined} />
      <main className="screen-body backup-body">
        <FlowSteps labels={[t('backup.stepWrite'), t('backup.stepVerify')]} current={phase === 'reveal' ? 0 : 1} />
        {phase === 'reveal' ? (
          <section className="card form-card backup-card" data-testid="backup-reveal">
            <div className="form-intro">
              <span className="eyebrow">{t('backup.stepWrite')}</span>
              <h2>{t('backup.title')}</h2>
              <p className="muted small">{t('backup.subtitle')}</p>
            </div>
            <ErrorBanner message={error} />
            <div className="backup-modes" role="group" aria-label={t('backup.modeLabel')}>
              <button type="button" className={`backup-mode-btn ${mode === 'safe' ? 'active' : ''}`} aria-pressed={mode === 'safe'} data-testid="backup-mode-safe" onClick={() => selectMode('safe')}>
                <span className="backup-mode-icon"><AppIcon name="shield" size={16} /></span><span>{t('backup.modeSafe')}</span>
              </button>
              <button type="button" className={`backup-mode-btn ${mode === 'full' ? 'active' : ''}`} aria-pressed={mode === 'full'} data-testid="backup-mode-full" onClick={() => selectMode('full')}>
                <span className="backup-mode-icon"><AppIcon name="eye" size={16} /></span><span>{t('backup.modeFull')}</span>
              </button>
            </div>
            <p className={`backup-mode-hint ${mode}`}>{t(mode === 'safe' ? 'backup.safeHint' : 'backup.fullHint')}</p>
            <div className="secret-toolbar">
              <span className="backup-counter">{mode === 'safe' ? t('backup.wordOf', { current: index + 1, total: session.wordCount }) : t('backup.fullAll')}</span>
              <span className="secret-count">{seen.size}/{session.wordCount} {t('settings.revealed')}</span>
            </div>
            {mode === 'safe' ? (
              <>
                <div className="word-progress" aria-hidden="true">
                  {Array.from({ length: session.wordCount }, (_, dot) => <span key={dot} className={`${dot === index ? 'current' : ''} ${seen.has(dot) ? 'seen' : ''}`} />)}
                </div>
                <div className={`secret-word ${word ? 'shown' : ''}`} data-testid="backup-word">{word ?? '••••••'}</div>
                <div className="button-row single">
                  {word === null ? (
                    <button type="button" className="btn primary btn-with-icon" data-testid="backup-reveal-btn" onClick={() => void reveal()}><span>{t('backup.reveal')}</span><AppIcon name="eye" size={18} /></button>
                  ) : index < session.wordCount - 1 ? (
                    <button type="button" className="btn primary btn-with-icon" data-testid="backup-next-btn" onClick={next}><span>{t('common.next')}</span><AppIcon name="chevronRight" size={18} /></button>
                  ) : (
                    <button type="button" className="btn primary btn-with-icon" data-testid="backup-to-confirm-btn" disabled={seen.size < session.wordCount} onClick={goConfirm}><span>{t('backup.seenAll')}</span><AppIcon name="chevronRight" size={18} /></button>
                  )}
                </div>
              </>
            ) : fullLoadingVisible ? (
              <div className="backup-full-loading" data-testid="backup-full-loading" role="status">
                <div className="spinner" />
                <span>{t('backup.fullLoading')}</span>
              </div>
            ) : fullWords.length > 0 ? (
              <>
                <ol className="backup-mnemonic" data-testid="backup-full-words">
                  {fullWords.map((item, i) => (
                    <li key={i} data-testid="backup-full-word"><span>{i + 1}</span><strong>{item}</strong></li>
                  ))}
                </ol>
                <button type="button" className="btn primary btn-with-icon" data-testid="backup-full-to-confirm-btn" onClick={goConfirm}><span>{t('backup.fullToConfirm')}</span><AppIcon name="check" size={17} /></button>
              </>
            ) : (
              <div className="backup-full-empty">
                <button type="button" className="btn ghost" data-testid="backup-full-retry" onClick={retryFull}>{t('common.retry')}</button>
              </div>
            )}
            <p className={`form-hint ${mode === 'full' ? 'warning' : ''}`}>
              <AppIcon name={mode === 'full' ? 'warning' : 'shield'} size={14} />
              <span>{t(mode === 'full' ? 'backup.fullWarning' : 'settings.revealNote')}</span>
            </p>
          </section>
        ) : (
          <section className="card form-card backup-card" data-testid="backup-confirm">
            <div className="form-intro">
              <span className="eyebrow">{t('backup.stepVerify')}</span>
              <h2>{t('backup.confirmTitle')}</h2>
              <p className="muted small">{t('backup.confirmSubtitle')}</p>
            </div>
            <ErrorBanner message={error} />
            {session.challengeIndices.map((idx, i) => (
              <label className="field" key={idx}>
                <span>{t('backup.challenge', { index: idx + 1 })}</span>
                <input
                  data-testid={`challenge-input-${i}`}
                  autoComplete="off"
                  spellCheck={false}
                  value={answers[i] ?? ''}
                  onChange={(e) => setAnswers((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
                />
              </label>
            ))}
            <div className="button-row">
              <button type="button" className="btn ghost" onClick={() => setPhase('reveal')}>{t('common.back')}</button>
              <button type="button" className="btn primary btn-with-icon" data-testid="backup-confirm-btn" disabled={busy} onClick={() => void confirm()}><span>{busy ? t('common.loading') : t('backup.confirmButton')}</span><AppIcon name="check" size={17} /></button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main wallet
// ---------------------------------------------------------------------------

type Tab = 'home' | 'send' | 'receive' | 'activity' | 'smart' | 'settings';

function StatusBadge({ tx, t }: { tx: TxRecord; t: T }) {
  return <span className={`badge status-${tx.status}`} data-status={tx.status}>{t(`activity.${tx.status}` as TranslationKey)}</span>;
}

function activityTitle(tx: TxRecord, address: string, chain: ChainPublicInfo, t: T): string {
  if (tx.source === 'withdrawal' || tx.method === 'withdrawal') return t('activity.withdrawal');
  if (tx.to === null) return t('activity.contractCreation');
  const from = tx.from.toLowerCase();
  const to = tx.to.toLowerCase();
  const me = address.toLowerCase();
  if (from === me && to === me) return t('activity.self');
  if (to === me) return t('activity.incoming');
  return t('activity.outgoing');
}

function ActivityList({ activity, address, chain, t, locale, compact = false, hideAmounts = false, onReplace, emptyText }: {
  activity: HistoryResponse | null; address: string; chain: ChainPublicInfo; t: T; locale: Locale; compact?: boolean;
  hideAmounts?: boolean; onReplace?: (tx: TxRecord, mode: ReplacementMode) => void;
  emptyText?: string;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  if (!activity) return <div className="muted small">{t('activity.loading')}</div>;
  const toggle = (id: string) => setExpanded((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const items = compact ? activity.items.slice(0, 3) : activity.items;
  const banner = activity.history.status === 'degraded'
    ? t('activity.degraded', { message: activity.history.message ?? '' })
    : activity.history.status === 'local-only'
      ? t('activity.localOnly', { message: activity.history.message === 'ETHERSCAN_API_KEY_MISSING' ? 'Etherscan API key not set' : activity.history.message ?? '' })
      : null;
  return (
    <div className={`activity-wrap ${compact ? 'activity-wrap-compact' : ''}`} data-testid="activity-list">
      {banner && <div className="banner warn" data-testid="history-banner">{banner}</div>}
      {items.length === 0 && (
        <div className="empty-state" data-testid="activity-empty">
          <div className="empty-icon"><AppIcon name="activity" size={22} /></div>
          <p>{emptyText ?? t('activity.empty', { chain: chain.name })}</p>
        </div>
      )}
      <ul className="tx-list">
        {items.map((tx) => {
          const isOpen = expanded.has(tx.id);
          const title = activityTitle(tx, address, chain, t);
          const isOutgoing = tx.from.toLowerCase() === address.toLowerCase() && tx.to?.toLowerCase() !== address.toLowerCase();
          const sign = tx.source === 'withdrawal' || !isOutgoing ? '+' : '−';
          const rawAmountText = tx.source === 'withdrawal' || tx.valueWei !== '0' ? `${sign}${formatAssetAmount(tx.valueWei, 6)} ${chain.symbol}` : tx.data !== '0x' ? t('send.contractCall') : `0 ${chain.symbol}`;
          const amountText = hideAmounts && (tx.source === 'withdrawal' || tx.valueWei !== '0') ? `•••• ${chain.symbol}` : rawAmountText;
          const date = formatTimestamp(tx.createdAt, locale);
          const explorer = tx.hash ? `${chain.explorerUrl}/tx/${tx.hash}` : null;
          return (
            <li key={tx.id} className="tx-item" data-testid={`activity-item-${tx.id}`} data-status={tx.status} data-hash={tx.hash ?? undefined}>
              <button type="button" className="tx-row" aria-expanded={isOpen} onClick={() => toggle(tx.id)}>
                <span className={`dir ${isOutgoing ? 'out' : 'in'}`}><AppIcon name={isOutgoing ? 'send' : 'receive'} size={16} /></span>
                <span className="tx-main">
                  <strong>{title}</strong>
                  <span className="tx-sub">{tx.to ? shortAddress(tx.to, 8, 6) : '—'} · {date}</span>
                </span>
                <span className="tx-side">
                  <strong className={isOutgoing ? 'amount-out' : 'amount-in'}>{amountText}</strong>
                  <StatusBadge tx={tx} t={t} />
                </span>
                {!compact && <span className={`tx-chevron ${isOpen ? 'open' : ''}`}><AppIcon name="chevronDown" size={15} /></span>}
              </button>
              {isOpen && (
                <div className="tx-details" data-testid="tx-details">
                  <dl>
                    {tx.hash && <><dt>{t('common.hash')}</dt><dd className="mono break">{tx.hash}</dd></>}
                    <dt>{t('common.from')}</dt><dd className="mono break">{tx.from}</dd>
                    <dt>{t('common.to')}</dt><dd className="mono break">{tx.to ?? '—'}</dd>
                    <dt>{t('common.value')}</dt><dd>{hideAmounts && tx.valueWei !== '0' ? `•••• ${chain.symbol}` : `${formatAssetAmount(tx.valueWei, 8)} ${chain.symbol}`}</dd>
                    <dt>{t('common.nonce')}</dt><dd>{tx.nonce < 0 ? '—' : tx.nonce}</dd>
                    {tx.blockNumber && <><dt>{t('activity.blockNumber')}</dt><dd>{tx.blockNumber}</dd></>}
                    {tx.gasUsed && <><dt>{t('activity.gasUsed')}</dt><dd>{tx.gasUsed}</dd></>}
                    {tx.feeWei && <><dt>{t('activity.feePaid')}</dt><dd>{hideAmounts ? `•••• ${chain.symbol}` : `${formatAssetAmount(tx.feeWei, 10)} ${chain.symbol}`}</dd></>}
                    {tx.method && <><dt>Method</dt><dd className="mono">{tx.method}</dd></>}
                    {tx.origin && <><dt>{t('approval.origin')}</dt><dd className="mono">{tx.origin}</dd></>}
                    <dt>{t('common.status')}</dt>
                    <dd>
                      <StatusBadge tx={tx} t={t} />{' '}
                      <span className="muted small">{hasTranslation(locale, `activity.${tx.status}Note`) ? t(`activity.${tx.status}Note` as TranslationKey) : ''}</span>
                    </dd>
                  </dl>
                  {!compact && tx.status === 'pending' && tx.hash && onReplace && tx.source !== 'history' && tx.source !== 'withdrawal' && (
                    <div className="replace-actions">
                      <button type="button" className="btn ghost small-btn" data-testid={`replace-speedup-${tx.hash}`} onClick={() => onReplace(tx, 'speedup')}>{t('replace.speedUp')}</button>
                      <button type="button" className="btn danger-ghost small-btn" data-testid={`replace-cancel-${tx.hash}`} onClick={() => onReplace(tx, 'cancel')}>{t('replace.cancel')}</button>
                    </div>
                  )}
                  {explorer && <a className="link external-link" href={explorer} target="_blank" rel="noreferrer">{t('activity.explorer')}<AppIcon name="external" size={14} /></a>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function HomeTab({ state, chain, t, locale, onNavigate }: { state: WalletState; chain: ChainPublicInfo; t: T; locale: Locale; onNavigate: (tab: Tab) => void }) {
  const [balances, setBalances] = useState<Record<number, string>>({});
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [activity, setActivity] = useState<HistoryResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [privacyRevealed, setPrivacyRevealed] = useState(false);
  const privacyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const address = state.selectedAddress;
  const privacyMode = state.settings.privacyMode === true;
  const hideAmounts = privacyMode && !privacyRevealed;
  const activitySeq = useRef(0);

  useEffect(() => {
    if (!privacyMode) setPrivacyRevealed(false);
  }, [privacyMode]);
  useEffect(() => () => { if (privacyTimer.current) clearTimeout(privacyTimer.current); }, []);
  function togglePrivacyReveal() {
    if (privacyTimer.current) clearTimeout(privacyTimer.current);
    if (privacyRevealed) {
      setPrivacyRevealed(false);
      return;
    }
    setPrivacyRevealed(true);
    privacyTimer.current = setTimeout(() => setPrivacyRevealed(false), 15_000);
  }

  const loadBalances = useCallback(async () => {
    try {
      const res = await sendUi({ type: 'assets.balances' });
      setBalances(Object.fromEntries(res.items.map((i) => [i.chainId, i.balanceWei])));
      setBalanceError(res.errors.length ? res.errors[0]?.message ?? 'RPC error' : null);
    } catch (e) {
      setBalanceError(e instanceof Error ? e.message : 'RPC error');
    }
  }, []);

  const loadActivity = useCallback(async () => {
    const seq = ++activitySeq.current;
    try {
      const res = await sendUi({ type: 'tx.activity', chainId: chain.chainId });
      // Ignore a slower response from a previously selected chain/account.
      if (seq === activitySeq.current) setActivity(res);
    } catch {
      /* keep previous activity for the same chain */
    }
  }, [chain.chainId, address]);

  useEffect(() => { void loadBalances(); }, [loadBalances, address, chain.chainId]);
  useEffect(() => {
    setActivity(null);
    void loadActivity();
  }, [loadActivity]);
  useEffect(() => {
    if (!activity?.items.some((tx) => tx.status === 'pending' || tx.status === 'included')) return;
    const timer = setInterval(() => { void loadActivity(); void loadBalances(); }, 3500);
    return () => clearInterval(timer);
  }, [activity, loadActivity, loadBalances]);

  if (!address) return null;
  const balance = balances[chain.chainId];
  return (
    <div className="tab-body home-tab" data-testid="home-tab">
      <section className="balance-card">
        <div className="balance-orb" aria-hidden="true" />
        <div className="balance-head">
          <span className="balance-label">{t('main.totalAsset')}</span>
          {privacyMode && (
            <button type="button" className="privacy-toggle" data-testid="privacy-reveal-btn" onClick={togglePrivacyReveal}>
              <AppIcon name={privacyRevealed ? 'eyeOff' : 'eye'} size={14} />
              <span>{privacyRevealed ? t('privacy.hide') : t('privacy.show')}</span>
            </button>
          )}
        </div>
        <div className="balance-amount" data-testid="home-balance">{hideAmounts && balance !== undefined ? '••••••' : balance !== undefined ? formatAssetAmount(balance, 6) : balanceError ? '—' : '…'} <span>{chain.symbol}</span></div>
        <div className="balance-network">
          <span className="network-dot" />
          <span>{t('main.balanceOn', { symbol: chain.symbol, chain: chain.name })}</span>
        </div>
        <div className="address-row">
          <span className="mono address-text" data-testid="account-address">{shortAddress(address, 12, 8)}</span>
          <button type="button" className="address-copy" data-testid="home-copy-address" onClick={async () => { setCopied(await copyText(address)); setTimeout(() => setCopied(false), 1500); }}><AppIcon name={copied ? 'check' : 'copy'} size={14} /><span>{copied ? t('common.copied') : t('common.copy')}</span></button>
        </div>
        {balanceError && <div className="banner warn small">{t('main.balanceUnavailable')}</div>}
      </section>

      <div className="quick-actions">
        <button type="button" className="quick-action quick-action-primary" data-testid="home-send-btn" onClick={() => onNavigate('send')}>
          <span className="action-icon" data-testid="nav-send"><AppIcon name="send" size={21} /></span>
          <span className="action-copy"><strong>{t('nav.send')}</strong><small>{t('home.sendHint')}</small></span>
        </button>
        <button type="button" className="quick-action quick-action-secondary" data-testid="home-receive-btn" onClick={() => onNavigate('receive')}>
          <span className="action-icon" data-testid="nav-receive"><AppIcon name="receive" size={21} /></span>
          <span className="action-copy"><strong>{t('nav.receive')}</strong><small>{t('home.receiveHint')}</small></span>
        </button>
      </div>

      <div className="testnet-note"><AppIcon name="shield" size={14} /><span>{t('home.testnetNote')}</span></div>

      <section className="section">
        <div className="section-head">
          <h2>{t('main.recentActivity')}</h2>
          <button type="button" className="section-link" onClick={() => onNavigate('activity')}>{t('home.viewAll')}<AppIcon name="chevronRight" size={15} /></button>
        </div>
        <ActivityList activity={activity} address={address} chain={chain} t={t} locale={locale} compact hideAmounts={hideAmounts} />
      </section>
      <p className="home-footnote"><AppIcon name="shield" size={13} /><span>{t('home.localSecurity')}</span></p>
    </div>
  );
}

function SendTab({ state, chain, t, locale, err, onDone }: { state: WalletState; chain: ChainPublicInfo; t: T; locale: Locale; err: (e: unknown) => string; onDone: (tab: Tab) => void }) {
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [priority, setPriority] = useState('');
  const [maxFee, setMaxFee] = useState('');
  const [gasLimit, setGasLimit] = useState('');
  const [quote, setQuote] = useState<PreparedTx | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<TxRecord | null>(null);
  const [balanceWei, setBalanceWei] = useState<string | null>(null);
  const address = state.selectedAddress;

  useEffect(() => { window.scrollTo(0, 0); }, [quote, sent]);
  useEffect(() => {
    let cancelled = false;
    setBalanceWei(null);
    void sendUi({ type: 'assets.balances' })
      .then((res) => { if (!cancelled) setBalanceWei(res.items.find((i) => i.chainId === chain.chainId)?.balanceWei ?? null); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [chain.chainId, address]);

  function invalidate() { setQuote(null); setAck(false); setError(null); if (sent) setSent(null); }

  function buildOverrides(): { gasLimit?: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string } {
    const o: { gasLimit?: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string } = {};
    if (gasLimit.trim()) {
      if (!/^\d+$/.test(gasLimit.trim())) throw new Error('gas');
      o.gasLimit = gasLimit.trim();
    }
    if (priority.trim()) o.maxPriorityFeePerGas = parseGweiToWei(priority).toString();
    if (maxFee.trim()) o.maxFeePerGas = parseGweiToWei(maxFee).toString();
    return o;
  }

  async function review() {
    setError(null);
    setSent(null);
    if (!address) return;
    if (!isAddress(to.trim())) return setError(t('error.INVALID_ADDRESS'));
    let valueWei: string;
    try {
      valueWei = parseDecimalAmount(amount, chain.decimals).toString();
    } catch {
      return setError(t('error.INVALID_AMOUNT'));
    }
    let overrides;
    try {
      overrides = buildOverrides();
    } catch {
      return setError(t('error.INVALID_FEE_OVERRIDE'));
    }
    setBusy(true);
    try {
      const prepared = await sendUi({ type: 'tx.prepare', chainId: chain.chainId, to: to.trim(), valueWei, overrides });
      setQuote(prepared);
      setAck(false);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmSend() {
    if (!quote || !address) return;
    setError(null);
    setBusy(true);
    try {
      const overrides = {
        gasLimit: quote.gasLimit,
        maxFeePerGas: quote.maxFeePerGas,
        maxPriorityFeePerGas: quote.maxPriorityFeePerGas,
      };
      const record = await sendUi({ type: 'tx.send', chainId: chain.chainId, to: quote.to, valueWei: quote.valueWei, data: quote.data, overrides });
      setSent(record);
      setQuote(null);
      setTo('');
      setAmount('');
      setPriority('');
      setMaxFee('');
      setGasLimit('');
      setAck(false);
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(false);
    }
  }

  const needsAck = !!quote && quote.warnings.some((w) => w.severity === 'warn' || w.severity === 'danger');
  const recipientValid = isAddress(to.trim());

  if (sent) {
    return (
      <div className="tab-body send-success-tab" data-testid="send-success">
        <FlowSteps labels={[t('send.stepInput'), t('send.stepReview'), t('send.stepDone')]} current={2} />
        <section className="card success-card">
          <div className="success-icon"><AppIcon name="check" size={28} strokeWidth={2.3} /></div>
          <span className="eyebrow">{t('send.successEyebrow')}</span>
          <h2>{t('send.sent')}</h2>
          <p className="muted">{t('send.sentBody')}</p>
          <dl className="success-summary">
            {sent.to && <div><dt>{t('common.to')}</dt><dd className="mono break">{shortAddress(sent.to, 10, 6)}</dd></div>}
            <div><dt>{t('common.amount')}</dt><dd>{formatAssetAmount(sent.valueWei, chain.decimals)} {chain.symbol}</dd></div>
          </dl>
          <div className="hash-block">
            <span>{t('common.hash')}</span>
            <div className="mono break small hash-box" data-testid="sent-hash">{sent.hash}</div>
          </div>
          <div className="button-row success-actions">
            <button type="button" className="btn primary btn-with-icon" data-testid="send-view-activity" onClick={() => onDone('activity')}><span>{t('send.viewActivity')}</span><AppIcon name="activity" size={17} /></button>
            <button type="button" className="btn ghost" onClick={() => setSent(null)}>{t('send.another')}</button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="tab-body send-tab" data-testid="send-tab">
      <PageHeading
        eyebrow={t('nav.send')}
        title={t('send.title', { symbol: chain.symbol })}
        onBack={() => onDone('home')}
        backLabel={t('common.back')}
        action={<span className="network-pill"><span className="network-dot" />{chain.name}</span>}
      />
      <FlowSteps labels={[t('send.stepInput'), t('send.stepReview'), t('send.stepDone')]} current={quote ? 1 : 0} />
      <ErrorBanner message={error} />
      {!quote && (
        <section className="surface-card form-card send-form">
          <label className="field">
            <span className="field-label">{t('send.recipient')}</span>
            <div className={`input-shell ${to.trim() ? (recipientValid ? 'valid' : 'invalid') : ''}`}>
              <AppIcon name="globe" size={16} />
              <input data-testid="send-to-input" className="mono input-with-icon" autoComplete="off" spellCheck={false} placeholder={t('send.recipientPlaceholder')} aria-invalid={to.trim() ? !recipientValid : undefined} value={to} onChange={(e) => { setTo(e.target.value); invalidate(); }} />
              {recipientValid && <span className="input-status"><AppIcon name="check" size={15} strokeWidth={2.3} /></span>}
            </div>
            <small className="field-hint">{t('send.recipientHint')}</small>
          </label>
          <label className="field">
            <span className="field-label">{t('send.amount')}</span>
            <div className="amount-input">
              <input data-testid="send-amount-input" inputMode="decimal" autoComplete="off" placeholder={t('send.amountPlaceholder')} value={amount} onChange={(e) => { setAmount(e.target.value); invalidate(); }} />
              <span>{chain.symbol}</span>
            </div>
            <span className="available-line" data-testid="send-available">{t('send.available', { amount: balanceWei !== null ? formatAssetAmount(balanceWei, 6) : '…', symbol: chain.symbol })}</span>
          </label>
          <button type="button" className="advanced-toggle" data-testid="send-advanced-toggle" aria-expanded={advanced} onClick={() => { setAdvanced((v) => !v); invalidate(); }}>
            <span><AppIcon name="settings" size={15} />{t('send.advanced')}</span>
            <AppIcon name="chevronDown" size={16} className={advanced ? 'rotated' : ''} />
          </button>
          {advanced && (
            <div className="advanced-grid" data-testid="send-advanced">
              <label className="field"><span>{t('send.priority')}</span><input data-testid="send-priority-input" inputMode="decimal" placeholder={t('send.auto')} value={priority} onChange={(e) => { setPriority(e.target.value); invalidate(); }} /></label>
              <label className="field"><span>{t('send.maxFee')}</span><input data-testid="send-max-fee-input" inputMode="decimal" placeholder={t('send.auto')} value={maxFee} onChange={(e) => { setMaxFee(e.target.value); invalidate(); }} /></label>
              <label className="field"><span>{t('send.gasLimit')}</span><input data-testid="send-gas-limit-input" inputMode="numeric" placeholder={t('send.auto')} value={gasLimit} onChange={(e) => { setGasLimit(e.target.value); invalidate(); }} /></label>
            </div>
          )}
          <button type="button" className="btn primary btn-with-icon send-cta" data-testid="send-review-btn" disabled={busy || !to.trim() || !amount.trim()} onClick={() => void review()}><span>{busy ? t('common.loading') : t('send.review')}</span><AppIcon name="chevronRight" size={18} /></button>
        </section>
      )}
      {quote && (
        <div className="review-stack" data-testid="send-review">
          <section className="review-hero">
            <span className="eyebrow">{t('send.reviewEyebrow')}</span>
            <div className="review-amount">{quote.summary.kind === 'native_transfer' ? `${quote.summary.amount} ${chain.symbol}` : t('send.contractCall')}</div>
            <div className="review-recipient">
              <span>{t('common.to')}</span>
              <strong className="mono break">{quote.to}</strong>
            </div>
            <p>{t('send.reviewSubtitle')}</p>
          </section>
          <section className="surface-card summary-card">
            <h3>{t('send.reviewTitle')}</h3>
            <dl className="summary-rows">
              <div><dt>{t('common.from')}</dt><dd className="mono">{shortAddress(quote.from, 10, 6)}</dd></div>
              <div><dt>{t('send.summary')}</dt><dd>{quote.summary.kind === 'native_transfer' ? `${t('send.nativeTransfer')} · ${quote.summary.amount} ${chain.symbol}` : t('send.contractCallTo', { to: shortAddress(quote.to, 8, 6) })}</dd></div>
              <div><dt>{t('common.chain')}</dt><dd>{chain.name} ({chain.chainId})</dd></div>
              <div className="summary-emphasis"><dt>{t('send.maxCost')}</dt><dd>{t('send.maxCostValue', { amount: formatAssetAmount(quote.maxTotalCostWei, 10), symbol: chain.symbol })}</dd></div>
              <div><dt>{t('send.estimatedFee')}</dt><dd>{formatAssetAmount(quote.estimatedFeeWei, 10)} {chain.symbol}</dd></div>
            </dl>
            <p className="gas-note"><AppIcon name="info" size={14} /><span>{t('send.gasEstimate', { estimate: quote.estimatedGas, limit: quote.gasLimit, buffer: quote.gasBufferBps / 100 })}</span></p>
            <details className="disclosure">
              <summary><span>{t('send.feeDetails')}</span><AppIcon name="chevronDown" size={15} /></summary>
              <dl className="detail-list">
                <div><dt>{t('send.nextBaseFee')}</dt><dd>{formatGweiWithUnit(quote.nextBaseFeePerGas)}</dd></div>
                <div><dt>{t('send.priority')}</dt><dd>{formatGweiWithUnit(quote.maxPriorityFeePerGas)}</dd></div>
                <div><dt>{t('send.maxFee')}</dt><dd>{formatGweiWithUnit(quote.maxFeePerGas)}</dd></div>
                <div><dt>{t('send.recommendedMaxFee')}</dt><dd>{formatGweiWithUnit(quote.recommendedMaxFeePerGas)}</dd></div>
              </dl>
              <p className="muted tiny">{t('send.feeNote')}</p>
            </details>
          </section>
          <Warnings items={quote.warnings} locale={locale} />
          {needsAck && (
            <label className="check-row" data-testid="send-warning-ack-row">
              <input type="checkbox" data-testid="send-warning-ack" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <span>{t('send.ackWarnings')}</span>
            </label>
          )}
          <div className="button-row review-actions">
            <button type="button" className="btn ghost" onClick={() => { setQuote(null); setAck(false); }}>{t('send.edit')}</button>
            <button type="button" className="btn primary btn-with-icon" data-testid="send-confirm-btn" disabled={busy || (needsAck && !ack)} onClick={() => void confirmSend()}><span>{busy ? t('send.sending') : t('send.confirm')}</span><AppIcon name="check" size={17} /></button>
          </div>
        </div>
      )}
    </div>
  );
}

function ReceiveTab({ state, chain, t, onBack }: { state: WalletState; chain: ChainPublicInfo; t: T; onBack: () => void }) {
  const [copied, setCopied] = useState(false);
  const address = state.selectedAddress ?? '';
  return (
    <div className="tab-body receive-tab" data-testid="receive-tab">
      <PageHeading
        eyebrow={t('receive.eyebrow')}
        title={t('receive.title', { symbol: chain.symbol })}
        subtitle={t('receive.subtitle', { chain: chain.name, chainId: chain.chainId })}
        onBack={onBack}
        backLabel={t('common.back')}
      />
      <section className="surface-card receive-card">
        <div className="receive-visual" aria-hidden="true">
          <div className="receive-emblem">
            <img src="icons/icon-128.png" alt="" width={68} height={68} />
            <span className="receive-symbol">{chain.symbol}</span>
          </div>
        </div>
        <div className="receive-address-head">
          <span>{t('receive.addressFor', { chain: chain.name })}</span>
          <span className="network-pill"><span className="network-dot" />{chain.name}</span>
        </div>
        <div className="address-panel">
          <span className="address-panel-label">{t('receive.eyebrow')}</span>
          <span className="address-full mono break" data-testid="receive-address">{address}</span>
        </div>
        <button type="button" className="btn primary btn-with-icon" data-testid="receive-copy-btn" onClick={async () => { setCopied(await copyText(address)); setTimeout(() => setCopied(false), 1500); }}>
          <span>{copied ? t('receive.copied') : t('receive.copyAddress')}</span><AppIcon name={copied ? 'check' : 'copy'} size={17} />
        </button>
        {chain.faucetUrl && <a className="btn ghost btn-with-icon" href={chain.faucetUrl} target="_blank" rel="noreferrer" data-testid="faucet-link"><span>{t('receive.faucet')}</span><AppIcon name="external" size={16} /></a>}
      </section>
      <div className="notice-card"><AppIcon name="shield" size={18} /><p>{t('receive.note', { symbol: chain.symbol, chain: chain.name })}</p></div>
      <p className="receive-rpc"><AppIcon name="globe" size={13} /><span className="mono">{chain.rpcHost}</span></p>
    </div>
  );
}

interface ReplaceState {
  original: TxRecord;
  mode: ReplacementMode;
  quote: ReplacementQuote | null;
  priority: string;
  maxFee: string;
  error: string | null;
  busy: boolean;
}

function ActivityTab({ state, chain, t, locale, err }: { state: WalletState; chain: ChainPublicInfo; t: T; locale: Locale; err: (e: unknown) => string }) {
  const [activity, setActivity] = useState<HistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'active' | 'done'>('all');
  const [privacyRevealed, setPrivacyRevealed] = useState(false);
  const privacyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [replaceState, setReplaceState] = useState<ReplaceState | null>(null);
  const address = state.selectedAddress;
  const privacyMode = state.settings.privacyMode === true;
  const hideAmounts = privacyMode && !privacyRevealed;
  const activitySeq = useRef(0);

  useEffect(() => {
    if (!privacyMode) setPrivacyRevealed(false);
  }, [privacyMode]);
  useEffect(() => () => { if (privacyTimer.current) clearTimeout(privacyTimer.current); }, []);
  useEffect(() => { setReplaceState(null); setFilter('all'); }, [chain.chainId, address]);
  function togglePrivacyReveal() {
    if (privacyTimer.current) clearTimeout(privacyTimer.current);
    if (privacyRevealed) { setPrivacyRevealed(false); return; }
    setPrivacyRevealed(true);
    privacyTimer.current = setTimeout(() => setPrivacyRevealed(false), 15_000);
  }

  const load = useCallback(async () => {
    const seq = ++activitySeq.current;
    try {
      const res = await sendUi({ type: 'tx.activity', chainId: chain.chainId });
      if (seq !== activitySeq.current) return;
      setActivity(res);
      setError(null);
    } catch (e) {
      if (seq === activitySeq.current) setError(e instanceof Error ? e.message : 'error');
    }
  }, [chain.chainId, address]);
  useEffect(() => { setActivity(null); setError(null); void load(); }, [load]);
  useEffect(() => {
    if (!activity?.items.some((tx) => tx.status === 'pending' || tx.status === 'included')) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [activity, load]);

  const hasPending = !!activity?.items.some((tx) => tx.status === 'pending' || tx.status === 'included' || tx.status === 'cancelled' || tx.status === 'replaced');
  void hasPending;
  const replaceOpen = replaceState !== null;
  useEffect(() => {
    if (!replaceOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setReplaceState(null); };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [replaceOpen]);
  const filterCounts = useMemo(() => {
    const items = activity?.items ?? [];
    const active = items.filter((tx) => tx.status === 'pending' || tx.status === 'included').length;
    return { all: items.length, active, done: items.length - active };
  }, [activity]);
  const filteredActivity = useMemo(() => {
    if (!activity || filter === 'all') return activity;
    const wantActive = filter === 'active';
    return { ...activity, items: activity.items.filter((tx) => wantActive === (tx.status === 'pending' || tx.status === 'included')) };
  }, [activity, filter]);

  function replaceOverrides(st: ReplaceState): { maxPriorityFeePerGas?: string; maxFeePerGas?: string } {
    const o: { maxPriorityFeePerGas?: string; maxFeePerGas?: string } = {};
    if (st.priority.trim()) o.maxPriorityFeePerGas = parseGweiToWei(st.priority).toString();
    if (st.maxFee.trim()) o.maxFeePerGas = parseGweiToWei(st.maxFee).toString();
    return o;
  }

  async function openReplace(tx: TxRecord, mode: ReplacementMode) {
    setError(null);
    const base: ReplaceState = { original: tx, mode, quote: null, priority: '', maxFee: '', error: null, busy: true };
    setReplaceState(base);
    try {
      const quote = await sendUi({ type: 'tx.replacementQuote', chainId: chain.chainId, hash: tx.hash as string, mode });
      setReplaceState({ ...base, quote, priority: formatGweiAmount(quote.maxPriorityFeePerGas, 6), maxFee: formatGweiAmount(quote.maxFeePerGas, 6), busy: false });
    } catch (e) {
      setReplaceState({ ...base, busy: false, error: err(e) });
    }
  }

  async function recalcReplace() {
    const st = replaceState;
    if (!st || !st.original.hash) return;
    setReplaceState({ ...st, busy: true, error: null });
    try {
      const overrides = replaceOverrides(st);
      const quote = await sendUi({ type: 'tx.replacementQuote', chainId: chain.chainId, hash: st.original.hash, mode: st.mode, overrides });
      setReplaceState({ ...st, quote, busy: false, error: null });
    } catch (e) {
      setReplaceState({ ...st, busy: false, error: err(e) });
    }
  }

  async function confirmReplace() {
    const st = replaceState;
    if (!st || !st.original.hash) return;
    setReplaceState({ ...st, busy: true, error: null });
    try {
      const overrides = replaceOverrides(st);
      await sendUi({ type: 'tx.replace', chainId: chain.chainId, hash: st.original.hash, mode: st.mode, overrides });
      setReplaceState(null);
      await load();
    } catch (e) {
      setReplaceState({ ...st, busy: false, error: err(e) });
    }
  }

  if (!address) return null;
  return (
    <div className="tab-body activity-tab" data-testid="activity-tab">
      <PageHeading
        eyebrow={t('nav.activity')}
        title={t('activity.title')}
        subtitle={t('activity.subtitle')}
        action={<div className="heading-actions">
          {privacyMode && <button type="button" className="mini-btn icon-text-btn" data-testid="activity-privacy-reveal-btn" onClick={togglePrivacyReveal}><AppIcon name={privacyRevealed ? 'eyeOff' : 'eye'} size={14} /><span>{privacyRevealed ? t('privacy.hide') : t('privacy.show')}</span></button>}
          <button type="button" className="mini-btn icon-only-btn" onClick={() => void load()} aria-label={t('common.refresh')} title={t('common.refresh')}><AppIcon name="refresh" size={15} /></button>
        </div>}
      />
      <div className="filter-tabs" role="group" aria-label={t('nav.activity')}>
        {([
          ['all', t('activity.filterAll'), filterCounts.all],
          ['active', t('activity.filterPending'), filterCounts.active],
          ['done', t('activity.filterDone'), filterCounts.done],
        ] as const).map(([id, label, count]) => (
          <button type="button" key={id} className={`filter-chip ${filter === id ? 'active' : ''}`} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            <span>{label}</span><small>{count}</small>
          </button>
        ))}
      </div>
      <ErrorBanner message={error} />
      {replaceState && (
        <div className="sheet-backdrop">
          <section className="card review-card replace-card sheet" data-testid="replace-panel" role="dialog" aria-modal="true" aria-labelledby="replace-panel-title">
            <div className="sheet-heading">
              <div>
                <span className="eyebrow">{replaceState.mode === 'cancel' ? t('replace.cancel') : t('replace.speedUp')}</span>
                <h2 id="replace-panel-title">{t('replace.panelTitle')}</h2>
              </div>
              <button type="button" className="icon-btn" onClick={() => setReplaceState(null)} aria-label={t('common.cancel')} title={t('common.cancel')}><AppIcon name="close" size={18} /></button>
            </div>
            <p className="muted small">{t('replace.panelHint')}</p>
            <dl className="summary-rows compact-rows">
              <div><dt>{t('replace.mode')}</dt><dd data-testid="replace-mode">{t(replaceState.mode === 'cancel' ? 'replace.modeCancel' : 'replace.modeSpeedup')}</dd></div>
              <div><dt>{t('replace.original')}</dt><dd className="mono break small">{replaceState.original.hash}</dd></div>
              <div><dt>{t('replace.oldFees')}</dt><dd data-testid="replace-old-fees">{formatGweiAmount(replaceState.original.maxPriorityFeePerGas, 6)} / {formatGweiAmount(replaceState.original.maxFeePerGas, 6)} gwei</dd></div>
              {replaceState.quote && (
                <div><dt>{t('replace.minFees')}</dt><dd data-testid="replace-min-fees">{formatGweiAmount(replaceState.quote.minMaxPriorityFeePerGas, 6)} / {formatGweiAmount(replaceState.quote.minMaxFeePerGas, 6)} gwei</dd></div>
              )}
            </dl>
            {replaceState.quote && (
              <p className="gas-note"><AppIcon name="info" size={14} /><span>{t('send.gasEstimate', { estimate: replaceState.quote.estimatedGas, limit: replaceState.quote.gasLimit, buffer: replaceState.quote.gasBufferBps / 100 })}</span></p>
            )}
            <div className="advanced-grid two">
              <label className="field"><span>{t('replace.priority')}</span><input data-testid="replace-priority-input" inputMode="decimal" value={replaceState.priority} onChange={(e) => setReplaceState({ ...replaceState, priority: e.target.value, error: null })} /></label>
              <label className="field"><span>{t('replace.maxFee')}</span><input data-testid="replace-maxfee-input" inputMode="decimal" value={replaceState.maxFee} onChange={(e) => setReplaceState({ ...replaceState, maxFee: e.target.value, error: null })} /></label>
            </div>
            {replaceState.quote && <Warnings items={replaceState.quote.warnings} locale={locale} />}
            {replaceState.error && <div className="banner danger" role="alert" data-testid="replace-error">{replaceState.error}</div>}
            <div className="button-row sheet-actions">
              <button type="button" className="btn ghost small-btn" data-testid="replace-review-btn" disabled={replaceState.busy} onClick={() => void recalcReplace()}>{t('replace.recalculate')}</button>
              <button type="button" className="btn primary small-btn" data-testid="replace-confirm-btn" disabled={replaceState.busy || !replaceState.quote} onClick={() => void confirmReplace()}>{replaceState.busy ? t('replace.confirming') : t('replace.confirm')}</button>
            </div>
          </section>
        </div>
      )}
      {!activity && !error && <div className="muted small">{t('activity.loading')}</div>}
      {activity && <ActivityList activity={filteredActivity} address={address} chain={chain} t={t} locale={locale} hideAmounts={hideAmounts} onReplace={(tx, mode) => void openReplace(tx, mode)} emptyText={filter === 'all' ? t('activity.empty', { chain: chain.name }) : t('activity.noMatching')} />}
    </div>
  );
}

function SettingsTab({ state, setState, locale, t, err }: { state: WalletState; setState: (s: WalletState) => void; locale: Locale; t: T; err: (e: unknown) => string }) {
  const [autoLock, setAutoLock] = useState(state.settings.autoLockMinutes);
  const [etherscanKey, setEtherscanKey] = useState('');
  const [rpcInputs, setRpcInputs] = useState<Record<number, string>>({});
  const [rpcBusy, setRpcBusy] = useState<number | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revealPassword, setRevealPassword] = useState('');
  const [reveal, setReveal] = useState<{ sessionId: string; wordCount: number } | null>(null);
  const [revealed, setRevealed] = useState<Record<number, string>>({});
  const [revealError, setRevealError] = useState<string | null>(null);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { setAutoLock(state.settings.autoLockMinutes); }, [state.settings.autoLockMinutes]);
  useEffect(() => { setSavedMsg(null); }, [locale]);
  useEffect(() => () => { if (revealTimer.current) clearTimeout(revealTimer.current); }, []);

  async function saveSettings(patch: { locale?: Locale; autoLockMinutes?: number; etherscanApiKey?: string; privacyMode?: boolean; customRpc?: { chainId: number; url: string | null } }) {
    setError(null); setSavedMsg(null); setBusy(true);
    try {
      const next = await sendUi({ type: 'wallet.updateSettings', patch });
      setState(next);
      setEtherscanKey('');
      setSavedMsg(t('common.saved'));
      setTimeout(() => setSavedMsg(null), 2000);
    } catch (e) {
      setError(err(e));
    } finally { setBusy(false); }
  }

  async function saveCustomRpc(chain: ChainPublicInfo) {
    setError(null); setSavedMsg(null);
    const url = (rpcInputs[chain.chainId] ?? '').trim();
    const check = validateRpcUrl(url);
    if (!check.ok || !check.originPattern) {
      setError(t(`error.${check.error ?? 'RPC_URL_INVALID'}` as TranslationKey));
      return;
    }
    setRpcBusy(chain.chainId);
    try {
      // chrome.permissions.request must run in the popup's user-gesture task, before any await.
      const granted = await chrome.permissions.request({ origins: [check.originPattern] });
      if (!granted) {
        setError(t('error.RPC_PERMISSION_DENIED'));
        return;
      }
      const next = await sendUi({ type: 'wallet.updateSettings', patch: { customRpc: { chainId: chain.chainId, url } } });
      setState(next);
      setRpcInputs((prev) => ({ ...prev, [chain.chainId]: '' }));
      setSavedMsg(t('settings.customRpcSavedMsg'));
      setTimeout(() => setSavedMsg(null), 2500);
    } catch (e) {
      setError(err(e));
    } finally {
      setRpcBusy(null);
    }
  }

  async function clearCustomRpc(chain: ChainPublicInfo) {
    setError(null); setSavedMsg(null);
    const current = state.settings.rpcOverrides[String(chain.chainId)];
    setRpcBusy(chain.chainId);
    try {
      const next = await sendUi({ type: 'wallet.updateSettings', patch: { customRpc: { chainId: chain.chainId, url: null } } });
      setState(next);
      setRpcInputs((prev) => ({ ...prev, [chain.chainId]: '' }));
      if (current) {
        try {
          const check = validateRpcUrl(current);
          if (check.originPattern) await chrome.permissions.remove({ origins: [check.originPattern] });
        } catch { /* permission may belong to another chain or be a built-in host */ }
      }
    } catch (e) {
      setError(err(e));
    } finally {
      setRpcBusy(null);
    }
  }

  async function startReveal() {
    setRevealError(null);
    try {
      const res = await sendUi({ type: 'wallet.startReveal', password: revealPassword });
      setRevealPassword('');
      setRevealed({});
      setReveal({ sessionId: res.sessionId, wordCount: res.wordCount });
      if (revealTimer.current) clearTimeout(revealTimer.current);
      revealTimer.current = setTimeout(() => { void endReveal(); }, 60_000);
    } catch (e) { setRevealError(err(e)); }
  }
  async function revealIndex(i: number) {
    if (!reveal) return;
    setRevealError(null);
    try {
      const res = await sendUi({ type: 'wallet.revealWord', sessionId: reveal.sessionId, index: i });
      setRevealed((prev) => ({ ...prev, [i]: res.word }));
    } catch (e) { setRevealError(err(e)); }
  }
  async function endReveal() {
    if (reveal) { try { await sendUi({ type: 'wallet.endReveal', sessionId: reveal.sessionId }); } catch { /* ignore */ } }
    setReveal(null); setRevealed({});
    if (revealTimer.current) { clearTimeout(revealTimer.current); revealTimer.current = null; }
  }

  return (
    <div className="tab-body settings-tab" data-testid="settings-tab">
      <PageHeading eyebrow={t('nav.settings')} title={t('settings.title')} subtitle={t('settings.subtitle')} />
      <ErrorBanner message={error} />
      {savedMsg && <div className="banner ok">{savedMsg}</div>}
      <section className="settings-group">
        <div className="group-heading"><h2>{t('settings.general')}</h2><p>{t('settings.generalHint')}</p></div>
        <div className="surface-card settings-card">
          <div className="setting-row">
            <span className="setting-icon"><AppIcon name="globe" size={18} /></span>
            <label className="setting-control"><span>{t('settings.language')}</span>
              <select data-testid="settings-language" value={locale} onChange={(e) => void saveSettings({ locale: e.target.value as Locale })}>
                <option value="en-US">English</option>
                <option value="zh-CN">简体中文</option>
              </select>
            </label>
          </div>
          <div className="setting-row">
            <span className="setting-icon"><AppIcon name="lock" size={18} /></span>
            <label className="setting-control"><span>{t('settings.autoLock')}</span>
              <select data-testid="settings-autolock" value={autoLock} onChange={(e) => setAutoLock(Number(e.target.value))}>
                {[1, 5, 15, 30, 60].map((m) => <option key={m} value={m}>{t('settings.minutes', { n: m })}</option>)}
              </select>
            </label>
          </div>
          <button type="button" className="btn ghost small-btn settings-save" data-testid="settings-save-btn" disabled={busy} onClick={() => void saveSettings({ autoLockMinutes: autoLock })}>{t('settings.saveSettings')}</button>
        </div>
        <label className="surface-card setting-toggle">
          <span className="setting-icon"><AppIcon name="eye" size={18} /></span>
          <span className="setting-toggle-copy"><strong>{t('privacy.mode')}</strong><small>{t('privacy.hint')}</small></span>
          <input type="checkbox" className="switch-input" data-testid="settings-privacy-toggle" checked={state.settings.privacyMode} onChange={(e) => void saveSettings({ privacyMode: e.target.checked })} />
        </label>
      </section>

      <section className="settings-group">
        <div className="group-heading"><h2>{t('settings.networkSection')}</h2><p>{t('settings.networkHint')}</p></div>
        <section className="surface-card settings-card" data-testid="custom-rpc-section">
          <div className="card-title-row"><span className="setting-icon"><AppIcon name="globe" size={18} /></span><h3>{t('settings.customRpcTitle')}</h3></div>
          <p className="card-hint">{t('settings.customRpcHint')}</p>
          {state.chains.map((c) => {
            const custom = state.settings.rpcOverrides[String(c.chainId)];
            let host = c.rpcHost;
            if (custom) { try { host = new URL(custom).host; } catch { host = c.rpcHost; } }
            return (
              <div className="rpc-row" key={c.chainId} data-testid={`custom-rpc-row-${c.chainId}`}>
                <div className="rpc-head">
                  <strong>{c.name}</strong>
                  <span className="rpc-status" data-testid={`custom-rpc-current-${c.chainId}`}><span className={`network-dot ${custom ? 'custom' : ''}`} />{custom ? t('settings.customRpcSaved', { host }) : t('settings.customRpcBuiltIn', { host })}</span>
                </div>
                <div className="rpc-input-row">
                  <input
                    data-testid={`custom-rpc-input-${c.chainId}`}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t('settings.customRpcPlaceholder')}
                    value={rpcInputs[c.chainId] ?? ''}
                    onChange={(e) => setRpcInputs((prev) => ({ ...prev, [c.chainId]: e.target.value }))}
                  />
                  <button type="button" className="btn primary small-btn" data-testid={`custom-rpc-save-${c.chainId}`} disabled={rpcBusy === c.chainId || !(rpcInputs[c.chainId] ?? '').trim()} onClick={() => void saveCustomRpc(c)}>{t('settings.customRpcSave')}</button>
                </div>
                {custom && <button type="button" className="link-btn" data-testid={`custom-rpc-clear-${c.chainId}`} disabled={rpcBusy === c.chainId} onClick={() => void clearCustomRpc(c)}>{t('settings.customRpcClear')}</button>}
              </div>
            );
          })}
        </section>

        <section className="surface-card settings-card">
          <div className="card-title-row"><span className="setting-icon"><AppIcon name="activity" size={18} /></span><h3>{t('settings.etherscanKey')}</h3></div>
          <p className="card-hint">{t('settings.etherscanKeyHint')}</p>
          {state.settings.etherscanApiKeySet && <div className="banner ok small">{t('settings.etherscanKeySet')}</div>}
          <label className="field">
            <span>{t('settings.etherscanKey')}</span>
            <input data-testid="settings-etherscan-input" type="password" autoComplete="off" placeholder={t('settings.etherscanKeyPlaceholder')} value={etherscanKey} onChange={(e) => setEtherscanKey(e.target.value)} />
          </label>
          <div className="button-row">
            <button type="button" className="btn primary small-btn" data-testid="settings-save-key-btn" disabled={busy || !etherscanKey.trim()} onClick={() => void saveSettings({ etherscanApiKey: etherscanKey })}>{t('common.save')}</button>
            {state.settings.etherscanApiKeySet && <button type="button" className="btn ghost small-btn" data-testid="settings-clear-key-btn" onClick={() => void saveSettings({ etherscanApiKey: '' })}>{t('settings.clearKey')}</button>}
          </div>
        </section>
      </section>

      <section className="settings-group">
        <div className="group-heading"><h2>{t('settings.recoverySection')}</h2></div>
        <section className="surface-card settings-card" data-testid="backup-reveal-section">
          <div className="card-title-row"><span className="setting-icon warning-tone"><AppIcon name="key" size={18} /></span><h3>{t('settings.backupTitle')}</h3></div>
          <p className="card-hint">{t('settings.backupHint')}</p>
          <div className="notice-card warning compact"><AppIcon name="warning" size={17} /><p>{t('settings.revealNote')}</p></div>
          {!reveal ? (
            <>
              <label className="field"><span>{t('settings.backupPassword')}</span><input data-testid="reveal-password-input" type="password" autoComplete="current-password" value={revealPassword} onChange={(e) => setRevealPassword(e.target.value)} /></label>
              <button type="button" className="btn ghost btn-with-icon" data-testid="start-reveal-btn" disabled={!revealPassword} onClick={() => void startReveal()}><span>{t('settings.startReveal')}</span><AppIcon name="key" size={17} /></button>
            </>
          ) : (
            <>
              <div className="word-grid" data-testid="reveal-word-grid">
                {Array.from({ length: reveal.wordCount }, (_, i) => (
                  <button type="button" key={i} className={`word-cell ${revealed[i] ? 'open' : ''}`} data-testid={`reveal-word-${i}`} onClick={() => void revealIndex(i)}>
                    <span>{i + 1}</span>{revealed[i] ?? '••••'}
                  </button>
                ))}
              </div>
              <button type="button" className="btn ghost" data-testid="end-reveal-btn" onClick={() => void endReveal()}>{t('settings.endReveal')}</button>
            </>
          )}
          {revealError && <div className="banner danger" role="alert">{revealError}</div>}
        </section>
        <details className="surface-card info-disclosure">
          <summary><span><AppIcon name="shield" size={17} />{t('settings.securityTitle')}</span><AppIcon name="chevronDown" size={16} /></summary>
          <p>{t('settings.securityText')}</p>
        </details>
        <details className="surface-card info-disclosure">
          <summary><span><AppIcon name="info" size={17} />{t('settings.aboutTitle')}</span><AppIcon name="chevronDown" size={16} /></summary>
          <p>{t('settings.aboutText')}</p>
        </details>
      </section>
    </div>
  );
}

function WalletManager({ state, setState, t, err, onClose, onWalletChanged }: {
  state: WalletState;
  setState: (s: WalletState) => void;
  t: T;
  err: (e: unknown) => string;
  onClose: () => void;
  onWalletChanged: () => void;
}) {
  const [view, setView] = useState<'list' | 'add'>('list');
  const [addMode, setAddMode] = useState<'import' | 'create'>('import');
  const [name, setName] = useState('');
  const [mnemonic, setMnemonic] = useState('');
  const [wordCount, setWordCount] = useState<12 | 24>(12);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose(); };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [busy, onClose]);

  function openAdd() {
    setAddMode('import');
    setName('');
    setMnemonic('');
    setWordCount(12);
    setPassword('');
    setError(null);
    setView('add');
  }
  function backToList() {
    if (busy) return;
    setError(null);
    setMnemonic('');
    setPassword('');
    setView('list');
  }
  async function chooseWallet(walletId: string) {
    if (busy || walletId === state.activeWalletId) return;
    setError(null);
    setBusy('switch');
    try {
      const next = await sendUi({ type: 'wallet.selectWallet', walletId });
      onWalletChanged();
      setState(next);
      onClose();
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(null);
    }
  }
  async function addWallet() {
    if (busy || !password || (addMode === 'import' && !mnemonic.trim())) return;
    setError(null);
    setBusy('add');
    try {
      const next = addMode === 'import'
        ? await sendUi({ type: 'wallet.importAdditional', password, mnemonic: mnemonic.trim(), name: name.trim() || undefined })
        : await sendUi({ type: 'wallet.createAdditional', password, wordCount, name: name.trim() || undefined });
      setPassword('');
      setMnemonic('');
      onWalletChanged();
      setState(next);
      onClose();
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section className="card sheet wallet-sheet" data-testid="wallet-sheet" role="dialog" aria-modal="true" aria-labelledby="wallet-sheet-title">
        <div className="sheet-heading">
          <div>
            {view === 'add'
              ? <button type="button" className="back-link wallet-back-link" data-testid="wallet-add-back" disabled={busy !== null} onClick={backToList}><AppIcon name="arrowLeft" size={15} />{t('wallet.backToList')}</button>
              : <span className="eyebrow">{t('onboarding.eyebrow')}</span>}
            <h2 id="wallet-sheet-title">{t(view === 'list' ? 'wallet.managerTitle' : 'wallet.addTitle')}</h2>
          </div>
          <button type="button" className="icon-btn" data-testid="wallet-sheet-close" disabled={busy !== null} onClick={onClose} aria-label={t('common.close')} title={t('common.close')}><AppIcon name="close" size={18} /></button>
        </div>

        {view === 'list' ? (
          <>
            <p className="wallet-sheet-lead">{t('wallet.managerSubtitle')}</p>
            <ErrorBanner message={error} />
            <div className="wallet-list" data-testid="wallet-list">
              {state.wallets.map((wallet, index) => {
                const active = wallet.id === state.activeWalletId;
                const tone = wallet.address ? parseInt(wallet.address.slice(2, 4), 16) % 4 : 0;
                const initial = wallet.name.trim().charAt(0).toUpperCase() || 'W';
                return (
                  <button type="button" key={wallet.id} className={`wallet-option ${active ? 'active' : ''}`} data-testid={`wallet-option-${index}`} data-wallet-id={wallet.id} aria-current={active ? 'true' : undefined} disabled={busy !== null || active} onClick={() => void chooseWallet(wallet.id)}>
                    <span className={`account-avatar wallet-avatar tone-${tone}`}>{initial}</span>
                    <span className="wallet-option-copy">
                      <strong>{wallet.name}</strong>
                      <small className="mono">{wallet.address ? shortAddress(wallet.address, 8, 6) : '—'}</small>
                    </span>
                    {active
                      ? <span className="wallet-active-badge"><AppIcon name="check" size={12} strokeWidth={2.4} />{t('wallet.active')}</span>
                      : <span className="wallet-option-arrow"><AppIcon name="chevronRight" size={17} /></span>}
                  </button>
                );
              })}
            </div>
            <button type="button" className="btn primary btn-with-icon" data-testid="wallet-add-btn" disabled={busy !== null || state.wallets.length >= 10} onClick={openAdd}><span>{t('wallet.add')}</span><AppIcon name="plus" size={18} /></button>
          </>
        ) : (
          <>
            <p className="wallet-sheet-lead">{t('wallet.addSubtitle')}</p>
            <div className="wallet-add-modes" role="group" aria-label={t('wallet.add')}>
              <button type="button" className={`wallet-add-mode ${addMode === 'import' ? 'active' : ''}`} aria-pressed={addMode === 'import'} data-testid="wallet-add-import" disabled={busy !== null} onClick={() => { setAddMode('import'); setError(null); }}><AppIcon name="key" size={15} />{t('wallet.importTab')}</button>
              <button type="button" className={`wallet-add-mode ${addMode === 'create' ? 'active' : ''}`} aria-pressed={addMode === 'create'} data-testid="wallet-add-create" disabled={busy !== null} onClick={() => { setAddMode('create'); setError(null); }}><AppIcon name="sparkle" size={15} />{t('wallet.createTab')}</button>
            </div>
            <ErrorBanner message={error} />
            <div className="wallet-add-form">
              <label className="field">
                <span>{t('wallet.name')}</span>
                <input data-testid="wallet-name-input" autoComplete="off" maxLength={32} placeholder={t('wallet.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              {addMode === 'import' ? (
                <label className="field">
                  <span>{t('onboarding.mnemonicLabel')}</span>
                  <textarea data-testid="wallet-mnemonic-input" rows={3} autoComplete="off" spellCheck={false} placeholder={t('onboarding.mnemonicPlaceholder')} value={mnemonic} onChange={(e) => setMnemonic(e.target.value)} />
                  <small className="field-hint">{t('wallet.importHint')}</small>
                </label>
              ) : (
                <label className="field">
                  <span>{t('onboarding.wordCount')}</span>
                  <select data-testid="wallet-word-count-select" value={wordCount} onChange={(e) => setWordCount(Number(e.target.value) === 24 ? 24 : 12)}>
                    <option value={12}>{t('onboarding.words12')}</option>
                    <option value={24}>{t('onboarding.words24')}</option>
                  </select>
                </label>
              )}
              <label className="field">
                <span>{t('wallet.password')}</span>
                <input data-testid="wallet-password-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void addWallet(); }} />
              </label>
              <p className="form-hint"><AppIcon name="shield" size={14} /><span>{t('wallet.passwordHint')}</span></p>
              <button type="button" className="btn primary btn-with-icon" data-testid="wallet-add-submit" disabled={busy !== null || !password || (addMode === 'import' && !mnemonic.trim())} onClick={() => void addWallet()}>
                <span>{busy === 'add' ? t('common.loading') : t(addMode === 'import' ? 'wallet.importSubmit' : 'wallet.createSubmit')}</span><AppIcon name="chevronRight" size={18} />
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function Main({ state, setState, locale, t, err }: { state: WalletState; setState: (s: WalletState) => void; locale: Locale; t: T; err: (e: unknown) => string }) {
  const [tab, setTab] = useState<Tab>('home');
  const [walletSheetOpen, setWalletSheetOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const chain = state.chains.find((c) => c.chainId === state.selectedChainId) ?? (state.chains[0] as ChainPublicInfo);
  useEffect(() => { window.scrollTo(0, 0); }, [tab]);

  async function selectChain(chainId: number) {
    setAccountError(null);
    try { setState(await sendUi({ type: 'wallet.selectChain', chainId })); } catch (e) { setAccountError(err(e)); }
  }
  async function selectAccount(index: number) {
    setAccountError(null);
    try { setState(await sendUi({ type: 'wallet.selectAccount', index })); } catch (e) { setAccountError(err(e)); }
  }
  async function addAccount() {
    setAccountError(null); setAdding(true);
    try { setState(await sendUi({ type: 'wallet.addAccount', name: newName.trim() || undefined })); setNewName(''); } catch (e) { setAccountError(err(e)); } finally { setAdding(false); }
  }
  async function renameAccount() {
    if (!state.selectedAddress) return;
    setAccountError(null);
    try { setState(await sendUi({ type: 'wallet.renameAccount', index: state.selectedIndex, name: newName.trim() })); setRenaming(false); setNewName(''); } catch (e) { setAccountError(err(e)); }
  }
  async function lock() { try { setState(await sendUi({ type: 'wallet.lock' })); } catch { /* ignore */ } }

  type PrimaryTab = Exclude<Tab, 'send' | 'receive'>;
  const tabs: Array<{ id: PrimaryTab; label: string; icon: IconName }> = [
    { id: 'home', label: t('nav.home'), icon: 'home' },
    { id: 'activity', label: t('nav.activity'), icon: 'activity' },
    { id: 'smart', label: t('nav.smart'), icon: 'smart' },
    { id: 'settings', label: t('nav.settings'), icon: 'settings' },
  ];
  const activePrimary: PrimaryTab = tab === 'send' || tab === 'receive' ? 'home' : tab;
  const selectedAccount = state.accounts.find((a) => a.index === state.selectedIndex) ?? state.accounts[0];
  const activeWallet = state.wallets.find((wallet) => wallet.id === state.activeWalletId) ?? state.wallets[0];
  const activeWalletName = activeWallet?.name ?? 'Wallet 1';
  const accountInitial = (selectedAccount?.name.trim().charAt(0) || 'Q').toUpperCase();
  const avatarTone = state.selectedAddress ? parseInt(state.selectedAddress.slice(2, 4), 16) % 4 : 0;

  return (
    <div className="screen main-screen" data-testid="main-screen">
      <header className="main-header">
        <div className="brand small-brand">
          <img src="icons/icon-32.png" alt="" width={34} height={34} />
          <div className="main-brand-copy"><strong>{t('app.name')}</strong><span>{t('onboarding.eyebrow')}</span></div>
        </div>
        <div className="header-actions">
          <div className="network-select">
            <AppIcon name="globe" size={14} />
            <select className="chain-select" data-testid="chain-select" value={chain.chainId} onChange={(e) => void selectChain(Number(e.target.value))} aria-label={t('common.chain')}>
              {state.chains.map((c) => <option key={c.chainId} value={c.chainId}>{c.name}{c.testnet ? ' · Testnet' : ''}</option>)}
            </select>
            <AppIcon name="chevronDown" size={13} />
          </div>
          <button type="button" className="icon-btn lock-btn" data-testid="lock-btn" onClick={() => void lock()} aria-label={t('common.lock')} title={t('common.lock')}><AppIcon name="lock" size={18} /></button>
        </div>
      </header>

      <div className="account-bar">
        <span className={`account-avatar tone-${avatarTone}`} aria-hidden="true">{accountInitial}</span>
        <div className="account-select-wrap">
          <button type="button" className="wallet-switch-link" data-testid="wallet-switch-btn" aria-label={t('wallet.switchCurrent', { name: activeWalletName })} title={t('wallet.switchCurrent', { name: activeWalletName })} onClick={() => setWalletSheetOpen(true)}>
            <span>{activeWalletName}</span><AppIcon name="chevronDown" size={11} />
          </button>
          <select data-testid="account-select" value={state.selectedIndex} onChange={(e) => void selectAccount(Number(e.target.value))} aria-label={t('common.account')}>
            {state.accounts.map((a) => <option key={a.index} value={a.index}>{a.name} · {shortAddress(a.address, 6, 4)}</option>)}
          </select>
          <AppIcon name="chevronDown" size={14} />
        </div>
        <button type="button" className="icon-btn account-action" data-testid="rename-account-btn" onClick={() => { setRenaming((v) => !v); setNewName(state.accounts.find((a) => a.index === state.selectedIndex)?.name ?? ''); }} aria-label={t('main.rename')} title={t('main.rename')}><AppIcon name="edit" size={16} /></button>
        <button type="button" className="icon-btn account-action" data-testid="add-account-btn" disabled={adding} onClick={() => void addAccount()} aria-label={t('main.addAccount')} title={t('main.addAccount')}><AppIcon name="plus" size={17} /></button>
      </div>
      {renaming && (
        <div className="inline-form">
          <input data-testid="account-name-input" autoComplete="off" autoFocus placeholder={t('common.account')} value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void renameAccount(); }} />
          <button type="button" className="btn primary small-btn" data-testid="save-account-name-btn" onClick={() => void renameAccount()}>{t('main.saveName')}</button>
        </div>
      )}
      <ErrorBanner message={accountError} />

      <main className="main-body">
        {tab === 'home' && <HomeTab state={state} chain={chain} t={t} locale={locale} onNavigate={setTab} />}
        {tab === 'send' && <SendTab state={state} chain={chain} t={t} locale={locale} err={err} onDone={setTab} />}
        {tab === 'receive' && <ReceiveTab state={state} chain={chain} t={t} onBack={() => setTab('home')} />}
        {tab === 'activity' && <ActivityTab state={state} chain={chain} t={t} locale={locale} err={err} />}
        {tab === 'smart' && <SmartTab state={state} chain={chain} setState={setState} />}
        {tab === 'settings' && <SettingsTab state={state} setState={setState} locale={locale} t={t} err={err} />}
      </main>

      <nav className="bottom-nav" aria-label={locale === 'zh-CN' ? '主导航' : 'Main navigation'}>
        {tabs.map((item) => (
          <button type="button" key={item.id} className={activePrimary === item.id ? 'active' : ''} data-testid={`nav-${item.id}`} aria-current={activePrimary === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}>
            <span className="nav-icon"><AppIcon name={item.icon} size={20} /></span>
            <small>{item.label}</small>
          </button>
        ))}
      </nav>
      {walletSheetOpen && (
        <WalletManager
          state={state}
          setState={setState}
          t={t}
          err={err}
          onClose={() => setWalletSheetOpen(false)}
          onWalletChanged={() => setTab('home')}
        />
      )}
    </div>
  );
}

function App() {
  const [state, setState] = useState<WalletState | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const { locale, t, err } = useLocale(state);

  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

  const loadState = useCallback(async () => {
    try {
      setState(await sendUi({ type: 'wallet.state' }));
      setFatal(null);
    } catch (e) {
      setFatal(errorToText(e, (x) => translateError(locale, x)));
    }
  }, [locale]);

  useEffect(() => {
    void loadState();
    const off = onUiEvent((ev) => { if (ev.event === 'state') void loadState(); });
    const timer = setInterval(() => { void loadState(); }, 20_000);
    return () => { off(); clearInterval(timer); };
  }, [loadState]);

  if (fatal && !state) {
    return <div className="screen"><main className="screen-body"><div className="banner danger">{fatal}</div><button type="button" className="btn primary" onClick={() => void loadState()}>{t('common.retry')}</button></main></div>;
  }
  if (!state) {
    return <div className="screen"><main className="screen-body center"><div className="spinner" /><p className="muted">{t('common.loading')}</p></main></div>;
  }

  if (!state.initialized) return <Onboarding state={state} setState={setState} locale={locale} t={t} err={err} />;
  if (state.locked) return <LockScreen state={state} setState={setState} locale={locale} t={t} err={err} />;
  if (!state.backupConfirmed && state.backupSession) return <BackupFlow state={state} setState={setState} locale={locale} t={t} err={err} />;
  return <Main state={state} setState={setState} locale={locale} t={t} err={err} />;
}

createRoot(document.getElementById('root') as HTMLElement).render(<React.StrictMode><App /></React.StrictMode>);
