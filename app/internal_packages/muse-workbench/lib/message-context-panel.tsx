import React from 'react';
import {
  FocusedContentStore,
  FocusedPerspectiveStore,
  MessageStore,
  localized,
} from 'mailspring-exports';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import {
  businessContextForMessage,
  dateOrPendingField,
  dateOnlyField,
  exactLinkForMessage,
  loadExactProjectMessages,
  stringField,
} from './workbench-data';

interface PanelProps {
  active?: boolean;
  claimActive?: (claim: boolean) => void;
}

interface PanelState {
  messageId: string | null;
  accountId: string | null;
  context: any;
  revision: number | null;
  tab: 'status' | 'project';
  selectedProjectId: string | null;
  relatedMessages: any[];
  previewMessageId: string | null;
}

const PANEL_TAB_KEY = 'muse.workbench.businessPanelTab';
const dateLabels: Record<string, string> = {
  pmc: 'PMC',
  customer_promised: '客户承诺',
  planned_ship: '计划出货',
  actual_ship: '实际出货',
};

function displayDate(value: unknown) {
  if (typeof value !== 'string') return null;
  const dateOnly = dateOnlyField(value);
  if (dateOnly) return dateOnly;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(timestamp))
    : null;
}

function messageDate(message: any) {
  const value = message?.date instanceof Date ? message.date : new Date(message?.date || 0);
  if (Number.isNaN(value.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(value);
}

function contactLabel(contact: any) {
  return contact?.displayName?.({ compact: true }) || contact?.email || '未知往来对象';
}

export default class MuseMessageContextPanel extends React.Component<PanelProps, PanelState> {
  static displayName = 'MuseMessageContextPanel';
  static sidebarPanel = { id: 'muse-context', title: 'Muse 业务信息', preferred: true };

  _unlistenFocus?: () => void;
  _unlistenMessages?: () => void;
  _unlistenSnapshot?: () => void;
  _relatedRequest = 0;

  state: PanelState = {
    messageId: null,
    accountId: null,
    context: null,
    revision: MuseVirtualDirectoryStore.protocolSnapshotRevision(),
    tab: AppEnv.config.get(PANEL_TAB_KEY) === 'project' ? 'project' : 'status',
    selectedProjectId: null,
    relatedMessages: [],
    previewMessageId: null,
  };

  componentDidMount() {
    this._unlistenFocus = FocusedContentStore.listen(this._refresh);
    this._unlistenMessages = MessageStore.listen(this._refresh);
    this._unlistenSnapshot = MuseVirtualDirectoryStore.listen(this._refresh);
    this._refresh();
  }

  componentWillUnmount() {
    this._relatedRequest += 1;
    this._unlistenFocus?.();
    this._unlistenMessages?.();
    this._unlistenSnapshot?.();
    this.props.claimActive?.(false);
  }

  _refresh = () => {
    const focused: any = FocusedContentStore.focused('thread');
    const current: any = MessageStore.thread();
    const perspective: any = FocusedPerspectiveStore.current();
    const focusedId = focused?.id;
    const currentId = current?.id;
    const accountId = focused?.accountId || current?.accountId || null;
    const accountAllowed = Boolean(accountId && perspective?.accountIds?.includes(accountId));
    if (!focused || !current || focusedId !== currentId || !accountAllowed) {
      this._relatedRequest += 1;
      this.setState({
        messageId: null,
        accountId: null,
        context: null,
        revision: MuseVirtualDirectoryStore.protocolSnapshotRevision(),
        selectedProjectId: null,
        relatedMessages: [],
        previewMessageId: null,
      });
      return;
    }

    const visible = MessageStore.items().filter((message) => !message.draft);
    const virtualMessageId = focused.virtualMessageId;
    const message = virtualMessageId
      ? visible.find((item) => item.id === virtualMessageId)
      : visible[visible.length - 1];
    if (!message || message.accountId !== accountId) {
      this._relatedRequest += 1;
      this.setState({
        messageId: null,
        accountId,
        context: null,
        revision: MuseVirtualDirectoryStore.protocolSnapshotRevision(),
        selectedProjectId: null,
        relatedMessages: [],
        previewMessageId: null,
      });
      return;
    }

    const context = businessContextForMessage(message.id, accountId);
    const projects = Array.isArray(context.projects) ? context.projects : [];
    const directory = context.available
      ? MuseVirtualDirectoryStore.boundSnapshot()?.snapshot.directories.find(
          (item) => item.dir_id === perspective?.virtualFolderId
        )
      : null;
    const preferredProjectId = directory?.project_id;
    const currentSelectedProjectId = this.state.selectedProjectId;
    const selectedProjectId = projects.some(
      (project: any) => project.project_id === preferredProjectId
    )
      ? preferredProjectId
      : projects.some((project: any) => project.project_id === currentSelectedProjectId)
        ? currentSelectedProjectId
        : projects.length === 1
          ? projects[0].project_id
          : null;
    const sameContext =
      this.state.messageId === message.id &&
      this.state.accountId === accountId &&
      this.state.revision === context.revision &&
      this.state.selectedProjectId === selectedProjectId;
    if (sameContext) return;

    this._relatedRequest += 1;
    const request = this._relatedRequest;
    this.setState(
      {
        messageId: message.id,
        accountId,
        context,
        revision: context.revision,
        selectedProjectId,
        relatedMessages: [],
        previewMessageId: null,
      },
      () => this._loadRelatedMessages(request, context, accountId, selectedProjectId)
    );
  };

  async _loadRelatedMessages(request: number, context: any, accountId: string, projectId: string) {
    if (!projectId || !context?.available) return;
    const messages = await loadExactProjectMessages(projectId, accountId).catch(() => []);
    if (
      request !== this._relatedRequest ||
      this.state.messageId == null ||
      this.state.accountId !== accountId ||
      this.state.selectedProjectId !== projectId ||
      this.state.revision !== context.revision ||
      MuseVirtualDirectoryStore.protocolSnapshotRevision() !== context.revision
    ) {
      return;
    }
    const relatedMessages = messages
      .map((message) => ({ message, link: exactLinkForMessage(message.id, accountId) }))
      .filter((item) => Boolean(item.link))
      .sort((a, b) => {
        const left =
          a.message.date instanceof Date ? a.message.date.getTime() : Number(a.message.date) || 0;
        const right =
          b.message.date instanceof Date ? b.message.date.getTime() : Number(b.message.date) || 0;
        return right - left;
      })
      .slice(0, 5);
    this.setState({ relatedMessages });
  }

  _setTab = (tab: 'status' | 'project') => {
    AppEnv.config.set(PANEL_TAB_KEY, tab);
    this.setState({ tab });
  };

  _onProjectChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const selectedProjectId = event.currentTarget.value || null;
    this.setState({ selectedProjectId, relatedMessages: [], previewMessageId: null }, () => {
      if (selectedProjectId && this.state.context) {
        const request = ++this._relatedRequest;
        this._loadRelatedMessages(
          request,
          this.state.context,
          this.state.accountId,
          selectedProjectId
        );
      }
    });
  };

  _close = () => AppEnv.commands.dispatch('muse-workbench:hide-business');

  render() {
    const {
      context,
      messageId,
      revision,
      tab,
      selectedProjectId,
      relatedMessages,
      previewMessageId,
    } = this.state;
    const projects = Array.isArray(context?.projects) ? context.projects : [];
    const customers = Array.isArray(context?.customers) ? context.customers : [];
    const project = projects.find((item: any) => item.project_id === selectedProjectId);
    const customer = project
      ? customers.find((item: any) => item.customer_id === project.customer_id)
      : customers.length === 1
        ? customers[0]
        : null;
    const snapshot = MuseVirtualDirectoryStore.boundSnapshot()?.snapshot;
    const currentLink = context?.link;

    return (
      <div className="muse-context-panel" aria-label="Muse 业务信息">
        <header className="muse-context-header">
          <strong>Muse 业务信息</strong>
          <button type="button" aria-label="关闭 Muse 业务信息" title="关闭" onClick={this._close}>
            ×
          </button>
        </header>
        <div className="muse-context-tabs" role="tablist" aria-label="Muse 信息类别">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'status'}
            className={tab === 'status' ? 'active' : ''}
            onClick={() => this._setTab('status')}
          >
            当前状态
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'project'}
            className={tab === 'project' ? 'active' : ''}
            onClick={() => this._setTab('project')}
          >
            项目
          </button>
        </div>
        <div className="muse-context-content">
          {!snapshot ? (
            <p className="muse-context-empty">尚未导入 Muse 快照。邮件收发和阅读仍可正常使用。</p>
          ) : !messageId ? (
            <p className="muse-context-empty">选择一封邮件后查看其业务关联。</p>
          ) : context?.matchStatus !== 'exact' || !currentLink ? (
            <div className="muse-context-state">
              <strong>尚未精确关联项目</strong>
              <p>此邮件没有可安全展示的精确关联。</p>
            </div>
          ) : projects.length === 0 ? (
            <div className="muse-context-state">
              <strong>尚未关联项目</strong>
              {stringField(currentLink.summary) && (
                <div className="muse-context-field">
                  <span>当前邮件摘要</span>
                  <p>{currentLink.summary}</p>
                </div>
              )}
              {stringField(currentLink.todo) && (
                <div className="muse-context-field">
                  <span>本封邮件待办</span>
                  <p>{currentLink.todo}</p>
                </div>
              )}
            </div>
          ) : (
            <>
              {projects.length > 1 && (
                <label className="muse-context-project-choice">
                  <span>邮件关联项目</span>
                  <select value={selectedProjectId || ''} onChange={this._onProjectChange}>
                    <option value="">请选择项目</option>
                    {projects.map((item: any) => (
                      <option key={item.project_id} value={item.project_id}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {tab === 'status' ? (
                <div className="muse-context-section" data-testid="muse-current-status">
                  <div className="muse-context-section-heading">当前邮件</div>
                  {stringField(currentLink.summary) ? (
                    <p className="muse-context-summary">{currentLink.summary}</p>
                  ) : (
                    <p className="muse-context-empty-inline">
                      暂无逐封摘要；以下项目字段表示快照中的当前项目现状。
                    </p>
                  )}
                  {stringField(currentLink.todo) && (
                    <div className="muse-context-field">
                      <span>本封邮件待办</span>
                      <p>{currentLink.todo}</p>
                    </div>
                  )}
                  {displayDate(currentLink.deadline) && (
                    <div className="muse-context-field">
                      <span>本封邮件截止日期</span>
                      <p>{displayDate(currentLink.deadline)}</p>
                    </div>
                  )}
                  {stringField(project?.status) && (
                    <div className="muse-context-field">
                      <span>当前项目状态</span>
                      <p>{project.status}</p>
                    </div>
                  )}
                  {stringField(project?.next_step) && (
                    <div className="muse-context-field">
                      <span>项目下一步</span>
                      <p>{project.next_step}</p>
                    </div>
                  )}
                  {currentLink.urgent === true && (
                    <div className="muse-context-badge muse-context-risk">Muse 标记：紧急</div>
                  )}
                </div>
              ) : (
                <div className="muse-context-section" data-testid="muse-project-details">
                  <div className="muse-context-section-heading">项目</div>
                  {customer && <div className="muse-context-customer">{customer.name}</div>}
                  {stringField(project?.title) && (
                    <h3 className="muse-context-project">{project.title}</h3>
                  )}
                  {stringField(project?.po) && (
                    <div className="muse-context-field">
                      <span>PO</span>
                      <p>{project.po}</p>
                    </div>
                  )}
                  {stringField(project?.status) && (
                    <div className="muse-context-field">
                      <span>项目状态</span>
                      <p>{project.status}</p>
                    </div>
                  )}
                  {stringField(project?.next_step) && (
                    <div className="muse-context-field">
                      <span>下一步</span>
                      <p>{project.next_step}</p>
                    </div>
                  )}
                  {Object.entries(dateLabels).map(([key, label]) => {
                    const date = dateOrPendingField(project?.key_dates?.[key]);
                    return project ? (
                      <div className="muse-context-date" key={key}>
                        <span>{label}</span>
                        <strong>{date}</strong>
                      </div>
                    ) : null;
                  })}
                  {selectedProjectId && (
                    <section className="muse-context-related" aria-label="相关邮件">
                      <div className="muse-context-section-heading">相关邮件（最多 5 封）</div>
                      {relatedMessages.length === 0 ? (
                        <p className="muse-context-empty-inline">暂无精确匹配的相关邮件。</p>
                      ) : (
                        relatedMessages.map(({ message, link }) => (
                          <button
                            type="button"
                            className="muse-context-related-mail"
                            key={message.id}
                            aria-expanded={previewMessageId === message.id}
                            onClick={() =>
                              this.setState({
                                previewMessageId:
                                  previewMessageId === message.id ? null : message.id,
                              })
                            }
                          >
                            <span className="muse-context-related-topline">
                              <time>{messageDate(message)}</time>
                              <span>
                                {link.direction === 'out'
                                  ? '发出'
                                  : link.direction === 'in'
                                    ? '收到'
                                    : '方向未知'}
                              </span>
                            </span>
                            <strong>{contactLabel(message.from?.[0])}</strong>
                            <span className="muse-context-related-subject">
                              {message.subject || '（无主题）'}
                            </span>
                            {previewMessageId === message.id && (
                              <span className="muse-context-related-preview">
                                {stringField(link.summary) || '此邮件没有 Muse 逐封摘要。'}
                              </span>
                            )}
                          </button>
                        ))
                      )}
                    </section>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <footer className="muse-context-footnote">
          {revision != null
            ? `快照更新于 ${displayDate(snapshot?.manifest.updated_at) || '时间未知'} · revision ${revision}`
            : '尚无可用快照'}
          {messageId &&
            ` · ${context?.matchStatus === 'exact' ? '本封邮件精确关联' : '本封邮件未精确关联'}`}
        </footer>
      </div>
    );
  }
}
