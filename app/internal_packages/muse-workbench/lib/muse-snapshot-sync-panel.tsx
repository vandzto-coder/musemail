import React from 'react';
import { FolderSyncProgressStore } from 'mailspring-exports';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import MuseSnapshotSyncStore from './muse-snapshot-sync-store';
import {
  SnapshotMatchSummary,
  SnapshotSyncKind,
  SnapshotSyncSettings,
  SnapshotSyncStatus,
} from './snapshot-sync';

interface PanelState {
  open: boolean;
  settingsOpen: boolean;
  settings: SnapshotSyncSettings;
  settingsDirty: boolean;
  token: string;
  tokenSaved: boolean;
  saving: boolean;
  manualCheckPending: boolean;
  error: string | null;
  status: SnapshotSyncStatus;
  stale: boolean;
  matchSummary: SnapshotMatchSummary | null;
}

interface SnapshotSyncPanelProps {
  mailboxStatus?: string;
}

const labels: Record<SnapshotSyncKind, string> = {
  unconfigured: 'Muse 未配置',
  checking: 'Muse 检查中',
  normal: 'Muse 正常',
  'offline-cache': 'Muse 离线缓存',
  'authentication-required': 'Muse 需要认证',
  'rate-limited': 'Muse 请求限流',
  'snapshot-corrupt': 'Muse 快照异常',
  'sync-error': 'Muse 同步异常',
};

function formatTime(value: number | string | null) {
  if (value == null) return '未提供';
  const date = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return '未提供';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export default class MuseSnapshotSyncPanel extends React.Component<
  SnapshotSyncPanelProps,
  PanelState
> {
  private _unsubscribers: Array<() => void> = [];
  private _isMounted = false;
  private _freshnessTimer: NodeJS.Timeout | null = null;
  private _tokenStatusRequestId = 0;

  constructor(props) {
    super(props);
    this.state = {
      open: false,
      settingsOpen: false,
      settings: MuseSnapshotSyncStore.settings(),
      settingsDirty: false,
      token: '',
      tokenSaved: false,
      saving: false,
      manualCheckPending: false,
      error: null,
      status: MuseSnapshotSyncStore.status(),
      stale: MuseSnapshotSyncStore.stale(),
      matchSummary: this._matchSummary(),
    };
  }

  componentDidMount() {
    this._isMounted = true;
    this._freshnessTimer = setInterval(() => {
      const stale = MuseSnapshotSyncStore.stale();
      if (this._isMounted && stale !== this.state.stale) this.setState({ stale });
    }, 60_000);
    this._unsubscribers.push(
      MuseSnapshotSyncStore.listen(() => {
        const storedSettings = MuseSnapshotSyncStore.settings();
        this.setState((state) => ({
          status: MuseSnapshotSyncStore.status(),
          // Store notifications can arrive while a user is editing. Keep that draft until it is
          // saved or cancelled; status and match updates must not reset a controlled checkbox.
          settings: state.settingsOpen && state.settingsDirty ? state.settings : storedSettings,
          settingsDirty: state.settingsOpen && state.settingsDirty,
          stale: MuseSnapshotSyncStore.stale(),
          matchSummary: MuseSnapshotSyncStore.matchSummary(),
        }));
      })
    );
    const refreshMatchSummary = () => {
      if (this._isMounted) this.setState({ matchSummary: this._matchSummary() });
    };
    this._unsubscribers.push(
      MuseVirtualDirectoryStore.listen(refreshMatchSummary),
      FolderSyncProgressStore.listen(refreshMatchSummary)
    );
    void this._refreshTokenSaved();
  }

  private _matchSummary() {
    return MuseSnapshotSyncStore.matchSummary();
  }

  private async _refreshTokenSaved() {
    const requestId = ++this._tokenStatusRequestId;
    const tokenSaved = await MuseSnapshotSyncStore.hasSavedToken();
    if (this._isMounted && requestId === this._tokenStatusRequestId) {
      this.setState({ tokenSaved });
    }
    return tokenSaved;
  }

  private _updateSettings = (patch: Partial<SnapshotSyncSettings>) => {
    this.setState((state) => ({
      settings: { ...state.settings, ...patch },
      settingsDirty: true,
    }));
  };

  componentWillUnmount() {
    this._isMounted = false;
    this._tokenStatusRequestId += 1;
    if (this._freshnessTimer) clearInterval(this._freshnessTimer);
    this._freshnessTimer = null;
    this._unsubscribers.forEach((unsubscribe) => unsubscribe());
  }

  private _openSettings = () => {
    this.setState({
      settingsOpen: true,
      settings: MuseSnapshotSyncStore.settings(),
      settingsDirty: false,
      token: '',
      error: null,
    });
    void this._refreshTokenSaved();
  };

  private _toggleWorkDay = (day: number) => {
    this.setState((state) => {
      const workDays = new Set(state.settings.workDays);
      if (workDays.has(day)) workDays.delete(day);
      else workDays.add(day);
      return {
        settings: { ...state.settings, workDays: [...workDays].sort() },
        settingsDirty: true,
      };
    });
  };

  private _save = async (event: React.FormEvent) => {
    event.preventDefault();
    this.setState({ saving: true, error: null });
    try {
      await MuseSnapshotSyncStore.saveConfiguration(this.state.settings, this.state.token);
      const tokenSaved = await this._refreshTokenSaved();
      if (this._isMounted) {
        this.setState({
          token: '',
          tokenSaved,
          settingsOpen: false,
          settingsDirty: false,
          settings: MuseSnapshotSyncStore.settings(),
        });
      }
    } catch (error) {
      if (this._isMounted) {
        this.setState({ error: error instanceof Error ? error.message : '设置未能保存。' });
      }
    } finally {
      if (this._isMounted) this.setState({ saving: false });
    }
  };

  private _clearToken = async () => {
    this.setState({ saving: true, error: null });
    try {
      await MuseSnapshotSyncStore.clearSavedToken();
      this._tokenStatusRequestId += 1;
      if (this._isMounted) this.setState({ token: '', tokenSaved: false });
    } catch {
      if (this._isMounted) this.setState({ error: '无法从系统安全存储中移除 PAT。' });
    } finally {
      if (this._isMounted) this.setState({ saving: false });
    }
  };

  private _manualCheck = async () => {
    if (this.state.manualCheckPending) return;
    this.setState({ manualCheckPending: true });
    try {
      await MuseSnapshotSyncStore.pollNow(true);
    } finally {
      if (this._isMounted) this.setState({ manualCheckPending: false });
    }
  };

  private _exportDiagnostics = async () => {
    this.setState({ saving: true, error: null });
    try {
      const { dialog } = require('@electron/remote');
      const result = await dialog.showSaveDialog({
        title: '导出 Muse 同步诊断日志',
        defaultPath: 'Muse-Workbench-sync-diagnostics.jsonl',
        filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
      });
      if (!result.canceled && result.filePath) {
        await MuseSnapshotSyncStore.exportDiagnosticLog(result.filePath);
      }
    } catch {
      if (this._isMounted) this.setState({ error: '无法导出诊断日志。' });
    } finally {
      if (this._isMounted) this.setState({ saving: false });
    }
  };

  private _cancelSettings = () =>
    this.setState({
      settingsOpen: false,
      settingsDirty: false,
      settings: MuseSnapshotSyncStore.settings(),
      token: '',
    });

  private _close = () => {
    this._cancelSettings();
    this.setState({ open: false });
  };

  render() {
    const { status, settings, open, settingsOpen, tokenSaved, error } = this.state;
    const matchSummary = this._matchSummary() || this.state.matchSummary;
    const snapshotGenerated = formatTime(status.snapshotUpdatedAt);
    const lastPoll = formatTime(status.lastSuccessfulPollAt);
    const coverage =
      status.mailCoverageStartAt && status.mailCoverageEndAt
        ? `${formatTime(status.mailCoverageStartAt)} 至 ${formatTime(status.mailCoverageEndAt)}`
        : '协议数据未提供';
    const label = labels[status.kind];
    return (
      <div className="mw-snapshot-sync-control">
        <button
          type="button"
          className={`mw-snapshot-sync-state state-${status.kind}${this.state.stale ? ' is-stale' : ''}`}
          aria-label={label}
          aria-expanded={open}
          aria-controls="mw-snapshot-sync-details"
          title="查看 Muse 快照同步状态"
          onClick={() =>
            this.setState((state) => ({
              open: !state.open,
              settingsOpen: false,
              matchSummary: this._matchSummary(),
            }))
          }
          data-testid="muse-snapshot-sync-status"
        >
          <span className="mw-sync-dot" />
          <span className="mw-snapshot-sync-label" data-testid="muse-snapshot-sync-label">
            {label}
          </span>
        </button>
        {this.state.stale && (
          <span className="mw-snapshot-stale-indicator" role="status" data-testid="snapshot-stale">
            快照超过 30 分钟
          </span>
        )}
        {open && (
          <div
            id="mw-snapshot-sync-details"
            className="mw-snapshot-sync-details"
            role="dialog"
            aria-label="Muse 快照同步状态"
          >
            <div className="mw-snapshot-sync-heading">
              <strong>自动快照同步</strong>
              <button type="button" aria-label="关闭快照同步状态" onClick={this._close}>
                ×
              </button>
            </div>
            <div className={`mw-snapshot-sync-summary state-${status.kind}`}>
              {labels[status.kind]}
            </div>
            {this.state.stale && (
              <div className="mw-snapshot-sync-warning" role="status">
                快照生成时间已超过 30 分钟；轮询状态单独显示。
              </div>
            )}
            {status.detailCode && (
              <div className="mw-snapshot-sync-detail-code">诊断代码：{status.detailCode}</div>
            )}
            <dl className="mw-snapshot-sync-times">
              <div>
                <dt>邮箱连接状态</dt>
                <dd>{this.props.mailboxStatus || '状态未知'}</dd>
              </div>
              <div>
                <dt>快照拉取状态</dt>
                <dd>{labels[status.kind]}</dd>
              </div>
              <div>
                <dt>快照数据新鲜度</dt>
                <dd>
                  {status.snapshotUpdatedAt
                    ? this.state.stale
                      ? '已超过 30 分钟'
                      : '30 分钟内'
                    : '尚无已接受快照'}
                </dd>
              </div>
              <div>
                <dt>最近成功轮询</dt>
                <dd>{lastPoll}</dd>
              </div>
              <div>
                <dt>快照生成时间</dt>
                <dd>{snapshotGenerated}</dd>
              </div>
              <div>
                <dt>邮件分析覆盖时间</dt>
                <dd>{coverage}</dd>
              </div>
              <div>
                <dt>邮件分析时间</dt>
                <dd>{status.mailAnalysisAt ? formatTime(status.mailAnalysisAt) : '协议未提供'}</dd>
              </div>
              <div>
                <dt>当前 revision</dt>
                <dd>{status.revision == null ? '未加载' : `r${status.revision}`}</dd>
              </div>
            </dl>
            {matchSummary && (
              <section className="mw-snapshot-match-summary" aria-label="本地邮件匹配状态">
                <strong>本地邮件匹配</strong>
                <div className="mw-snapshot-match-counts">
                  <span>精确 {matchSummary.exact}</span>
                  <span title="邮箱文件夹同步中，或本地匹配结果尚未更新">
                    等待邮件同步 {matchSummary.waitingForEmailSync}
                  </span>
                  <span>长期未匹配 {matchSummary.longUnmatched}</span>
                  <span>待核查 {matchSummary.unmatched}</span>
                  <span>候选 {matchSummary.candidate}</span>
                  <span>歧义 {matchSummary.ambiguous}</span>
                  <span>冲突 {matchSummary.conflict}</span>
                </div>
                <div className="mw-snapshot-match-note">
                  长期未匹配：邮件日期超过 7 天且本地邮件同步空闲。只有精确关联会挂载。
                </div>
              </section>
            )}
            <div className="mw-snapshot-sync-actions">
              <button
                type="button"
                data-testid="muse-snapshot-manual-check"
                aria-busy={this.state.manualCheckPending || status.kind === 'checking'}
                disabled={this.state.manualCheckPending || status.kind === 'checking'}
                onClick={() => void this._manualCheck()}
              >
                {this.state.manualCheckPending || status.kind === 'checking'
                  ? '检查中…'
                  : '立即检查'}
              </button>
              <button type="button" onClick={() => void this._exportDiagnostics()}>
                导出诊断日志
              </button>
              <button type="button" onClick={this._openSettings}>
                同步设置
              </button>
            </div>
            {settingsOpen && (
              <form className="mw-snapshot-sync-settings" onSubmit={this._save}>
                <label className="mw-snapshot-sync-toggle">
                  <input
                    type="checkbox"
                    checked={settings.enabled}
                    onChange={(event) =>
                      this._updateSettings({ enabled: event.currentTarget.checked })
                    }
                  />
                  启用自动快照轮询
                </label>
                <label>
                  仓库所有者
                  <input
                    value={settings.owner}
                    autoComplete="off"
                    onChange={(event) => this._updateSettings({ owner: event.currentTarget.value })}
                    spellCheck={false}
                  />
                </label>
                <label>
                  私有仓库
                  <input
                    value={settings.repository}
                    autoComplete="off"
                    onChange={(event) =>
                      this._updateSettings({ repository: event.currentTarget.value })
                    }
                    spellCheck={false}
                  />
                </label>
                <label>
                  分支
                  <input
                    value={settings.branch}
                    autoComplete="off"
                    onChange={(event) =>
                      this._updateSettings({ branch: event.currentTarget.value })
                    }
                    spellCheck={false}
                  />
                </label>
                <label>
                  工作时段
                  <span className="mw-snapshot-sync-time-range">
                    <input
                      type="time"
                      value={settings.workStart}
                      aria-label="工作时段开始时间"
                      onChange={(event) =>
                        this._updateSettings({ workStart: event.currentTarget.value })
                      }
                    />
                    <span>至</span>
                    <input
                      type="time"
                      value={settings.workEnd}
                      aria-label="工作时段结束时间"
                      onChange={(event) =>
                        this._updateSettings({ workEnd: event.currentTarget.value })
                      }
                    />
                  </span>
                </label>
                <div className="mw-snapshot-sync-days" aria-label="工作日">
                  {[
                    ['一', 1],
                    ['二', 2],
                    ['三', 3],
                    ['四', 4],
                    ['五', 5],
                    ['六', 6],
                    ['日', 0],
                  ].map(([dayLabel, day]) => (
                    <label key={day}>
                      <input
                        type="checkbox"
                        checked={settings.workDays.includes(day as number)}
                        onChange={() => this._toggleWorkDay(day as number)}
                      />
                      周{dayLabel}
                    </label>
                  ))}
                </div>
                <div className="mw-snapshot-sync-intervals">
                  <label>
                    工作时段间隔（秒）
                    <input
                      type="number"
                      min={15}
                      max={3600}
                      value={settings.workIntervalSeconds}
                      onChange={(event) =>
                        this._updateSettings({
                          workIntervalSeconds: Number(event.currentTarget.value),
                        })
                      }
                    />
                  </label>
                  <label>
                    非工作时段间隔（秒）
                    <input
                      type="number"
                      min={60}
                      max={7200}
                      value={settings.offHoursIntervalSeconds}
                      onChange={(event) =>
                        this._updateSettings({
                          offHoursIntervalSeconds: Number(event.currentTarget.value),
                        })
                      }
                    />
                  </label>
                </div>
                <label>
                  只读 GitHub PAT
                  <input
                    type="password"
                    value={this.state.token}
                    autoComplete="new-password"
                    placeholder={tokenSaved ? '留空保留已保存 PAT' : '粘贴只读 PAT'}
                    onChange={(event) => this.setState({ token: event.currentTarget.value })}
                    spellCheck={false}
                  />
                </label>
                <div className="mw-snapshot-sync-token-note">
                  {tokenSaved ? '已有 PAT 保存在 Windows 安全存储中。' : 'PAT 尚未保存。'}{' '}
                  建议仅授予此私有仓库 Contents 只读权限。
                </div>
                <div className="mw-snapshot-sync-token-note">
                  诊断导出只包含轮询时间、结果代码和 revision，不包含 PAT。
                </div>
                {error && (
                  <div className="mw-snapshot-sync-form-error" role="alert">
                    {error}
                  </div>
                )}
                <div className="mw-snapshot-sync-form-actions">
                  {tokenSaved && (
                    <button
                      type="button"
                      onClick={() => void this._clearToken()}
                      disabled={this.state.saving}
                    >
                      删除 PAT
                    </button>
                  )}
                  <button type="button" onClick={this._cancelSettings}>
                    取消
                  </button>
                  <button type="submit" disabled={this.state.saving}>
                    {this.state.saving ? '保存中…' : '保存设置'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    );
  }
}
