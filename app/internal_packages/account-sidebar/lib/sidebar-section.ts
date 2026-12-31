/*
 * decaffeinate suggestions:
 * DS102: Remove unnecessary code created because of implicit returns
 * DS207: Consider shorter variations of null checks
 * Full docs: https://github.com/decaffeinate/decaffeinate/blob/master/docs/suggestions.md
 */
import _ from 'underscore';
import {
  Account,
  Category,
  CategoryStore,
  Label,
  ExtensionRegistry,
  RegExpUtils,
  localized,
} from 'mailspring-exports';
import { AccountColorBar } from 'mailspring-component-kit';

import SidebarItem, { createCategory } from './sidebar-item';
import MuseVirtualDirectoryStore from './muse-virtual-directory-store';
import { MuseVirtualDirectory } from './muse-virtual-directory-model';
import * as SidebarActions from './sidebar-actions';
import { ISidebarSection, ISidebarItem } from './types';

function isSectionCollapsed(title: string) {
  if (AppEnv.savedState.sidebarKeysCollapsed[title] !== undefined) {
    return AppEnv.savedState.sidebarKeysCollapsed[title];
  } else {
    return false;
  }
}

function toggleSectionCollapsed(section: ISidebarSection) {
  if (!section) {
    return;
  }
  SidebarActions.setKeyCollapsed(section.title, !isSectionCollapsed(section.title));
}

function createMuseItem(
  accountId: string,
  realFolderId: string,
  folder: MuseVirtualDirectory,
  parentNames: string[] = [],
  mountPath = ''
): ISidebarItem {
  const resolved = MuseVirtualDirectoryStore.resolve(folder.museMailIds || []);
  return SidebarItem.forMuseVirtualDirectory(
    accountId,
    realFolderId,
    folder.id,
    folder.name,
    resolved.messageIds,
    resolved.unresolved.length,
    (folder.children || []).map((child) =>
      createMuseItem(accountId, realFolderId, child, [...parentNames, folder.name], mountPath)
    ),
    folder.kind,
    [mountPath, ...parentNames, folder.name].filter(Boolean).join(' / ')
  );
}

function addMuseChildren(item: ISidebarItem, category: Category) {
  item.children = item.children || [];
  item.children.push(
    ...MuseVirtualDirectoryStore.rootsForRealFolder(
      category.id,
      category.path,
      category.accountId,
      category.role
    ).map((root) => createMuseItem(category.accountId, category.id, root, [], category.path))
  );
  return item;
}

class SidebarSection {
  static empty(title: string): ISidebarSection {
    return {
      title,
      items: [],
    };
  }

  static standardSectionForAccount(account: Account): ISidebarSection {
    if (!account) {
      throw new Error('standardSectionForAccount: You must pass an account.');
    }

    const cats = CategoryStore.standardCategories(account);
    if (cats.length === 0) {
      return this.empty(account.label);
    }

    const items = _.reject(cats, (cat) => cat.role === 'drafts').map((cat) =>
      addMuseChildren(SidebarItem.forCategories([cat], { editable: false, deletable: false }), cat)
    );

    const unreadItem = SidebarItem.forUnread([account.id]);
    const starredItem = SidebarItem.forStarred([account.id]);
    const draftsItem = SidebarItem.forDrafts([account.id]);
    const draftsCategory = CategoryStore.getCategoryByRole(account, 'drafts');
    if (draftsCategory) {
      draftsItem.children.push(
        ...MuseVirtualDirectoryStore.rootsForRealFolder(
          draftsCategory.id,
          draftsCategory.path,
          account.id,
          draftsCategory.role
        ).map((root) => createMuseItem(account.id, draftsCategory.id, root))
      );
    }

    // Order correctly: Inbox, Unread, Starred, rest... , Drafts
    items.splice(1, 0, unreadItem, starredItem);
    items.push(draftsItem);

    ExtensionRegistry.AccountSidebar.extensions()
      .filter((ext) => ext.sidebarItem != null)
      .forEach((ext) => {
        const { id, name, iconName, perspective, insertAtTop } = ext.sidebarItem([account.id]);
        const item = SidebarItem.forPerspective(id, perspective, { name, iconName });
        if (insertAtTop) {
          return items.splice(3, 0, item);
        } else {
          return items.push(item);
        }
      });

    return {
      title: account.label,
      items,
    };
  }

  static standardSectionForAccounts(accounts?: Account[]): ISidebarSection {
    let children;
    if (!accounts || accounts.length === 0) {
      return this.empty(localized('All Accounts'));
    }
    if (CategoryStore.categories().length === 0) {
      return this.empty(localized('All Accounts'));
    }
    if (accounts.length === 1) {
      return this.standardSectionForAccount(accounts[0]);
    }

    const standardNames = [
      'inbox',
      'important',
      'sent',
      ['archive', 'all'],
      'spam',
      'trash',
      'snoozed',
    ];
    const items = [];

    for (const nameOrNames of standardNames) {
      const names = Array.isArray(nameOrNames) ? nameOrNames : [nameOrNames];
      const categories = CategoryStore.getCategoriesWithRoles(accounts, ...names);
      if (categories.length === 0) {
        continue;
      }

      children = [];
      // eslint-disable-next-line
      accounts.forEach((acc) => {
        const cat = _.first(
          (names as string[])
            .map((name) => CategoryStore.getCategoryByRole(acc, name))
            .filter(Boolean)
        );
        if (!cat) {
          return;
        }
        children.push(
          addMuseChildren(
            SidebarItem.forCategories([cat], {
              name: acc.label,
              editable: false,
              deletable: false,
            }),
            cat
          )
        );
      });

      items.push(
        SidebarItem.forCategories(categories, { children, editable: false, deletable: false })
      );
    }

    const accountIds = accounts.map((a) => a.id);

    const starredItem = SidebarItem.forStarred(accountIds, {
      children: accounts.map((acc) => SidebarItem.forStarred([acc.id], { name: acc.label })),
    });
    const unreadItem = SidebarItem.forUnread(accountIds, {
      children: accounts.map((acc) => SidebarItem.forUnread([acc.id], { name: acc.label })),
    });
    const draftsItem = SidebarItem.forDrafts(accountIds, {
      children: accounts.map((acc) => {
        const item = SidebarItem.forDrafts([acc.id], { name: acc.label });
        const category = CategoryStore.getCategoryByRole(acc, 'drafts');
        if (category) {
          item.children.push(
            ...MuseVirtualDirectoryStore.rootsForRealFolder(
              category.id,
              category.path,
              acc.id,
              category.role
            ).map((root) => createMuseItem(acc.id, category.id, root))
          );
        }
        return item;
      }),
    });

    // Order correctly: Inbox, Unread, Starred, rest... , Drafts
    items.splice(1, 0, unreadItem, starredItem);
    items.push(draftsItem);

    ExtensionRegistry.AccountSidebar.extensions()
      .filter((ext) => ext.sidebarItem != null)
      .forEach((ext) => {
        const { id, name, iconName, perspective, insertAtTop } = ext.sidebarItem(accountIds);
        const item = SidebarItem.forPerspective(id, perspective, {
          name,
          iconName,
          children: accounts.map((acc) => {
            const subItem = ext.sidebarItem([acc.id]);
            return SidebarItem.forPerspective(subItem.id + `-${acc.id}`, subItem.perspective, {
              name: acc.label,
              iconName: subItem.iconName,
            });
          }),
        });
        if (insertAtTop) {
          items.splice(3, 0, item);
        } else {
          items.push(item);
        }
      });

    return {
      title: localized('All Accounts'),
      titleColor: AccountColorBar.colorFor(),
      items,
    };
  }

  static forUserCategories(
    account: Account,
    { title, collapsible }: { title?: string; collapsible?: boolean } = {}
  ): ISidebarSection {
    let onCollapseToggled;
    if (!account) {
      return;
    }
    // Compute hierarchy for user categories using known "path" separators
    // NOTE: This code uses the fact that userCategoryItems is a sorted set, eg:
    //
    // Inbox
    // Inbox.FolderA
    // Inbox.FolderA.FolderB
    // Inbox.FolderB
    //
    const items: ISidebarItem[] = [];
    const seenItems: { [key: string]: ISidebarItem } = {};
    const itemsByCategoryId: { [key: string]: ISidebarItem } = {};
    for (const category of CategoryStore.userCategories(account)) {
      // https://regex101.com/r/jK8cC2/1
      let item: ISidebarItem = null;
      const re = RegExpUtils.subcategorySplitRegex();
      const itemKey = category.displayName.replace(re, '/');

      let parent = null;
      let parentKey: string = null;
      const parentComponents = itemKey.split('/');
      for (let i = parentComponents.length; i >= 1; i--) {
        parentKey = parentComponents.slice(0, i).join('/');
        parent = seenItems[parentKey];
        if (parent) {
          break;
        }
      }

      if (parent) {
        const itemDisplayName = category.displayName.substr(parentKey.length + 1);
        item = SidebarItem.forCategories([category], { name: itemDisplayName });
        parent.children.push(item);
      } else {
        item = SidebarItem.forCategories([category]);
        items.push(item);
      }
      seenItems[itemKey] = item;
      itemsByCategoryId[category.id] = item;
    }

    for (const category of CategoryStore.userCategories(account)) {
      const item = itemsByCategoryId[category.id];
      if (!item) continue;
      addMuseChildren(item, category);
    }

    const inbox = CategoryStore.getInboxCategory(account);
    let iconName = null;

    if (inbox && inbox.constructor === Label) {
      if (title == null) {
        title = localized('Labels');
      }
      iconName = 'tag.png';
    } else {
      if (title == null) {
        title = localized('Folders');
      }
      iconName = 'folder.png';
    }
    const collapsed = isSectionCollapsed(title);
    if (collapsible) {
      onCollapseToggled = toggleSectionCollapsed;
    }
    const titleColor = AccountColorBar.colorFor(account.id);

    return {
      title,
      iconName,
      items,
      collapsed,
      titleColor,
      onCollapseToggled,
      onItemCreated(displayName: string) {
        createCategory(account.id, displayName);
      },
    };
  }
}

export default SidebarSection;
