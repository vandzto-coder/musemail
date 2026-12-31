import { DatabaseStore, Message, CategoryStore } from 'mailspring-exports';
import MuseVirtualDirectoryStore from '../../account-sidebar/lib/muse-virtual-directory-store';
import { incomingLocalMessageIds } from '../../../src/virtual-message-filter';

export function boundWorkbenchData() {
  const bound = MuseVirtualDirectoryStore.boundSnapshot();
  if (!bound) return null;
  return bound;
}

export function exactLocalMessageIdsForProject(projectId: string, accountId: string) {
  const bound = boundWorkbenchData();
  if (!bound || bound.accountId !== accountId) return [];
  const exactByMailKey = new Map(
    MuseVirtualDirectoryStore.matchRecords()
      .filter((match) => match.status === 'exact' && match.local_message_id)
      .map((match) => [match.mail_key, match.local_message_id])
  );
  const ids = bound.snapshot.mail_links
    .filter((link) => link.project_ids.includes(projectId))
    .map((link) => exactByMailKey.get(link.mail_key))
    .filter((id): id is string => Boolean(id));
  return [...new Set(ids)];
}

export async function loadExactProjectMessages(projectId: string, accountId: string) {
  const ids = new Set(exactLocalMessageIdsForProject(projectId, accountId));
  if (ids.size === 0) return [];
  const messages = await DatabaseStore.findAll<Message>(Message)
    .where(Message.attributes.id.in([...ids]))
    .limit(0);
  return messages.filter(
    (message) => message.accountId === accountId && !message.draft && !message.isHidden()
  );
}

export async function loadAllIncomingMessages(accountId: string) {
  const categories = CategoryStore.categories(accountId);
  const bound = boundWorkbenchData();
  const outboundIds = new Set<string>();
  if (bound?.accountId === accountId) {
    const exactByMailKey = new Map(
      MuseVirtualDirectoryStore.matchRecords()
        .filter((match) => match.status === 'exact' && match.local_message_id)
        .map((match) => [match.mail_key, match.local_message_id])
    );
    for (const link of bound.snapshot.mail_links) {
      const id = exactByMailKey.get(link.mail_key);
      if (id && link.direction === 'out') outboundIds.add(id);
    }
  }
  const messages = await DatabaseStore.findAll<Message>(Message, { accountId });
  const ids = incomingLocalMessageIds(messages, accountId, categories, outboundIds);
  const byId = new Map(messages.map((message) => [message.id, message]));
  return ids.map((id) => byId.get(id)).filter(Boolean) as Message[];
}

export function exactLinkForMessage(messageId: string, accountId: string) {
  const bound = boundWorkbenchData();
  if (!bound || bound.accountId !== accountId) return null;
  const exactMatch = MuseVirtualDirectoryStore.matchRecords().find(
    (match) => match.status === 'exact' && match.local_message_id === messageId
  );
  if (!exactMatch) return null;
  const link = bound.snapshot.mail_links.find((item) => item.mail_key === exactMatch.mail_key);
  return link || null;
}

export function businessContextForMessage(messageId: string, accountId: string) {
  const bound = boundWorkbenchData();
  if (!bound || bound.accountId !== accountId) {
    return { available: false as const, revision: null, updatedAt: null };
  }
  const match = MuseVirtualDirectoryStore.matchRecords().find(
    (item) => item.status === 'exact' && item.local_message_id === messageId
  );
  if (!match) {
    return {
      available: true as const,
      revision: bound.snapshot.manifest.revision,
      updatedAt: bound.snapshot.manifest.updated_at,
      matchStatus: 'unmatched',
      link: null,
      projects: [],
      customers: [],
    };
  }
  const link = bound.snapshot.mail_links.find((item) => item.mail_key === match.mail_key);
  if (!link) {
    return {
      available: true as const,
      revision: bound.snapshot.manifest.revision,
      updatedAt: bound.snapshot.manifest.updated_at,
      matchStatus: 'unmatched',
      link: null,
      projects: [],
      customers: [],
    };
  }
  const projects = bound.snapshot.projects.filter((project) =>
    link.project_ids.includes(project.project_id)
  );
  const customerIds = new Set(link.customer_ids);
  projects.forEach((project) => customerIds.add(project.customer_id));
  const customers = bound.snapshot.customers.filter((customer) =>
    customerIds.has(customer.customer_id)
  );
  return {
    available: true as const,
    revision: bound.snapshot.manifest.revision,
    updatedAt: bound.snapshot.manifest.updated_at,
    matchStatus: 'exact',
    link,
    projects,
    customers,
  };
}

export function threadListBusinessMetadata(row: any) {
  const messages = (row?.__messages || []) as Message[];
  const isVirtual = typeof row?.virtualMessageId === 'string';
  const messagesToUse = isVirtual
    ? messages.filter((message) => message.id === row.virtualMessageId)
    : messages;
  if (messagesToUse.length === 0) return { projectLabel: null, stateLabel: null, summary: null };

  const links = messagesToUse.map((message) => exactLinkForMessage(message.id, message.accountId));
  // Never apply a single message's business data to a multi-message conversation. A shared
  // project badge is safe only when every loaded message has an exact link to that same project.
  const canSummarizeThread = isVirtual || messagesToUse.length === 1;
  if (
    !isVirtual &&
    (links.some((link) => !link) || messagesToUse.some((message) => message.draft))
  ) {
    return {
      projectLabel: null,
      stateLabel: null,
      summary: canSummarizeThread ? null : row.snippet,
    };
  }

  const projectIds = [...new Set(links.flatMap((link) => link?.project_ids || []))];
  if (projectIds.length === 0) {
    return {
      projectLabel: null,
      stateLabel: null,
      summary: canSummarizeThread
        ? links[0]?.summary || messagesToUse[0]?.snippet || null
        : row.snippet,
    };
  }
  if (projectIds.length > 1) {
    return {
      projectLabel: '多个项目',
      stateLabel: null,
      summary: canSummarizeThread
        ? links[0]?.summary || messagesToUse[0]?.snippet || null
        : row.snippet,
    };
  }

  const project = boundWorkbenchData()?.snapshot.projects.find(
    (item) => item.project_id === projectIds[0]
  );
  const projectLabel = stringField(project?.title) || stringField(project?.po) || projectIds[0];
  const stateLabel = stringField(project?.status) || (links[0]?.urgent === true ? '紧急' : null);
  return {
    projectLabel,
    stateLabel,
    summary: canSummarizeThread
      ? links[0]?.summary || messagesToUse[0]?.snippet || null
      : row.snippet,
  };
}

export function projectAndCustomerForMessage(messageId: string, accountId: string) {
  const bound = boundWorkbenchData();
  const link = exactLinkForMessage(messageId, accountId);
  if (!bound || !link || link.project_ids.length !== 1) return null;
  const project = bound.snapshot.projects.find((item) => item.project_id === link.project_ids[0]);
  const customer = project
    ? bound.snapshot.customers.find((item) => item.customer_id === project.customer_id)
    : null;
  return project ? { project, customer, link } : null;
}

export function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function dateOnlyField(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  return value;
}

export function dateOrPendingField(value: unknown) {
  return dateOnlyField(value) || '待确认';
}
