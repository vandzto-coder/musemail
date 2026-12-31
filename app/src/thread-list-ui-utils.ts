export type MuseListFilter = 'all' | 'unread' | 'attachments';
export type MailDirection = 'in' | 'out' | 'unknown';

export function dateGroupFor(value: Date | number | string | null | undefined, now = new Date()) {
  if (value == null) return '更早';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '更早';

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const messageDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayOffset = Math.round((today - messageDay) / 86400000);
  if (dayOffset <= 0) return '今天';
  if (dayOffset === 1) return '昨天';

  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const mondayOffset = (weekStart.getDay() + 6) % 7;
  weekStart.setDate(weekStart.getDate() - mondayOffset);
  if (messageDay >= weekStart.getTime()) return '本周';
  return '更早';
}

export function attachDateGroupMetadata<T extends object>(
  items: T[],
  timestampForItem: (item: T) => Date | number | string | null | undefined,
  now = new Date()
): Array<T & { museTimeGroup: string; museStartsTimeGroup: boolean }> {
  let previousGroup: string | null = null;
  return items.map((item) => {
    const group = dateGroupFor(timestampForItem(item), now);
    (item as any).museTimeGroup = group;
    (item as any).museStartsTimeGroup = group !== previousGroup;
    previousGroup = group;
    return item as T & { museTimeGroup: string; museStartsTimeGroup: boolean };
  });
}

export function mailDirectionFromAddresses(
  message: {
    from?: Array<{ email?: string } | string>;
    to?: Array<{ email?: string } | string>;
    cc?: Array<{ email?: string } | string>;
    bcc?: Array<{ email?: string } | string>;
  },
  account: { emailAddress?: string; aliases?: string[] },
  protocolDirection?: string | null
): MailDirection {
  const normalize = (value: unknown) => {
    if (typeof value !== 'string') return null;
    const address = value.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
    return address ? address.toLowerCase() : null;
  };
  const addressOf = (contact: { email?: string } | string) =>
    normalize(typeof contact === 'string' ? contact : contact?.email);
  const ownAddresses = new Set(
    [account.emailAddress, ...(account.aliases || [])].map(normalize).filter(Boolean)
  );
  const from = (message.from || []).map(addressOf).filter(Boolean);
  const recipients = [...(message.to || []), ...(message.cc || []), ...(message.bcc || [])]
    .map(addressOf)
    .filter(Boolean);

  let localDirection: MailDirection = 'unknown';
  if (from.length === 1 && ownAddresses.has(from[0])) {
    localDirection = 'out';
  } else if (from.length > 0 && from.every((address) => !ownAddresses.has(address))) {
    if (recipients.some((address) => ownAddresses.has(address))) localDirection = 'in';
  }

  const protocol =
    protocolDirection === 'in' || protocolDirection === 'out' ? protocolDirection : null;
  if (protocol && localDirection !== 'unknown' && protocol !== localDirection) return 'unknown';
  return localDirection !== 'unknown' ? localDirection : protocol || 'unknown';
}

export function counterpartIsInternal(
  direction: MailDirection,
  message: {
    from?: Array<{ email?: string } | string>;
    to?: Array<{ email?: string } | string>;
    cc?: Array<{ email?: string } | string>;
    bcc?: Array<{ email?: string } | string>;
  },
  account: { emailAddress?: string; aliases?: string[] }
) {
  if (direction === 'unknown') return false;
  const emailOf = (contact: { email?: string } | string) =>
    (typeof contact === 'string' ? contact : contact?.email || '')
      .match(/@([^\s>]+)/)?.[1]
      ?.toLowerCase();
  const ownDomains = new Set(
    [account.emailAddress, ...(account.aliases || [])]
      .map((address) => (typeof address === 'string' ? emailOf(address) : null))
      .filter(Boolean)
  );
  const counterpart =
    direction === 'in'
      ? message.from || []
      : [...(message.to || []), ...(message.cc || []), ...(message.bcc || [])];
  const domains = counterpart.map(emailOf);
  return domains.length > 0 && domains.every((domain) => Boolean(domain && ownDomains.has(domain)));
}

export function contactLabel(
  contact: { name?: string; email?: string } | string | null | undefined
) {
  if (typeof contact === 'string') return contact.trim() || null;
  return contact?.name?.trim() || contact?.email?.trim() || null;
}
