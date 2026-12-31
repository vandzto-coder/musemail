export interface MuseVirtualDirectory {
  id: string;
  name: string;
  kind?: 'customer' | 'project' | 'category' | 'system' | string;
  accountId?: string;
  realFolderId?: string;
  realFolderPath?: string;
  realFolderRole?: string;
  protocolV1Mount?: boolean;
  museMailIds?: string[];
  children?: MuseVirtualDirectory[];
}

export interface MuseMailMapping {
  museMailId: string;
  localMessageId: string;
}

export interface MuseVirtualDirectoryData {
  virtualRoots: MuseVirtualDirectory[];
  mailMappings: MuseMailMapping[];
}

export interface ResolvedMuseMessages {
  messageIds: string[];
  unresolved: { museMailId: string; reason: 'missing-mapping' | 'ambiguous-mapping' }[];
}

/** Validate the deliberately small local prototype format before replacing live state. */
export function parseMuseVirtualDirectoryData(value: unknown): MuseVirtualDirectoryData {
  if (!value || typeof value !== 'object') {
    throw new Error('Expected a JSON object.');
  }
  const candidate = value as Partial<MuseVirtualDirectoryData>;
  if (!Array.isArray(candidate.virtualRoots) || !Array.isArray(candidate.mailMappings)) {
    throw new Error('Expected virtualRoots and mailMappings arrays.');
  }

  const idsByScope = new Map<string, Set<string>>();
  const validateDirectory = (directory: unknown, isRoot: boolean, scope: string) => {
    if (!directory || typeof directory !== 'object') {
      throw new Error('Every virtual directory must be an object.');
    }
    const item = directory as MuseVirtualDirectory;
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new Error('Every virtual directory must have a non-empty id.');
    }
    if (typeof item.name !== 'string' || item.name.trim().length === 0) {
      throw new Error(`Virtual directory ${item.id} must have a non-empty name.`);
    }
    const scopes = idsByScope.get(item.id) || new Set<string>();
    if (scopes.has('*') || (scope === '*' && scopes.size > 0) || scopes.has(scope)) {
      throw new Error(`Virtual directory id ${item.id} is not unique within its account scope.`);
    }
    scopes.add(scope);
    idsByScope.set(item.id, scopes);
    if (item.accountId != null && typeof item.accountId !== 'string') {
      throw new Error(`Virtual directory ${item.id} has an invalid accountId.`);
    }
    if (isRoot && !item.realFolderId && !item.realFolderPath) {
      throw new Error(`Root virtual directory ${item.id} must identify a real folder mount.`);
    }
    if (item.realFolderId != null && typeof item.realFolderId !== 'string') {
      throw new Error(`Virtual directory ${item.id} has an invalid realFolderId.`);
    }
    if (item.realFolderPath != null && typeof item.realFolderPath !== 'string') {
      throw new Error(`Virtual directory ${item.id} has an invalid realFolderPath.`);
    }
    if (
      item.museMailIds != null &&
      (!Array.isArray(item.museMailIds) ||
        item.museMailIds.some((id) => typeof id !== 'string' || id.length === 0))
    ) {
      throw new Error(`Virtual directory ${item.id} has invalid museMailIds.`);
    }
    if (item.children != null && !Array.isArray(item.children)) {
      throw new Error(`Virtual directory ${item.id} has invalid children.`);
    }
    (item.children || []).forEach((child) => validateDirectory(child, false, scope));
  };

  candidate.virtualRoots.forEach((root) => {
    const scope = (root as MuseVirtualDirectory).accountId || '*';
    validateDirectory(root, true, scope);
  });
  for (const mapping of candidate.mailMappings) {
    if (
      !mapping ||
      typeof mapping !== 'object' ||
      typeof mapping.museMailId !== 'string' ||
      mapping.museMailId.length === 0 ||
      typeof mapping.localMessageId !== 'string' ||
      mapping.localMessageId.length === 0
    ) {
      throw new Error(
        'Every mail mapping must contain non-empty museMailId and localMessageId values.'
      );
    }
  }

  return candidate as MuseVirtualDirectoryData;
}

export function rootsForRealFolder(
  data: MuseVirtualDirectoryData,
  realFolderId: string,
  realFolderPath: string,
  accountId: string,
  realFolderRole?: string
) {
  return data.virtualRoots.filter(
    (root) =>
      ((root.protocolV1Mount && root.realFolderRole && root.realFolderRole === realFolderRole) ||
        (root.realFolderId && root.realFolderId === realFolderId) ||
        (root.realFolderPath && root.realFolderPath === realFolderPath)) &&
      (!root.accountId || root.accountId === accountId)
  );
}

export function resolveMuseMessages(
  museMailIds: string[] = [],
  mappings: MuseMailMapping[] = []
): ResolvedMuseMessages {
  const targets = new Map<string, Set<string>>();
  for (const mapping of mappings) {
    if (
      !mapping ||
      typeof mapping.museMailId !== 'string' ||
      typeof mapping.localMessageId !== 'string'
    ) {
      continue;
    }
    const localIds = targets.get(mapping.museMailId) || new Set<string>();
    localIds.add(mapping.localMessageId);
    targets.set(mapping.museMailId, localIds);
  }

  const messageIds = new Set<string>();
  const unresolved = [];
  for (const museMailId of new Set(museMailIds)) {
    const localIds = targets.get(museMailId);
    if (!localIds) {
      unresolved.push({ museMailId, reason: 'missing-mapping' as const });
    } else if (localIds.size !== 1) {
      unresolved.push({ museMailId, reason: 'ambiguous-mapping' as const });
    } else {
      messageIds.add([...localIds][0]);
    }
  }
  return { messageIds: [...messageIds], unresolved };
}
