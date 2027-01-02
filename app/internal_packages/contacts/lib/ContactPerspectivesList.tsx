import React from 'react';
import {
  Account,
  AccountStore,
  ContactGroup,
  ContactBook,
  Rx,
  Actions,
  DestroyContactGroupTask,
  SyncbackContactGroupTask,
  ChangeContactGroupMembershipTask,
  ContactStore,
  localized,
} from 'mailspring-exports';
import {
  ContactsPerspective,
  Store,
  ContactsPerspectiveForGroup,
  accountContactsPerspective,
  foundInMailPerspective,
  removedSuggestionsPerspective,
} from './Store';
import {
  ScrollRegion,
  OutlineView,
  ListensToFluxStore,
  ListensToObservable,
  IOutlineViewItem,
  AccountColorBar,
} from 'mailspring-component-kit';
import { isEqual } from 'underscore';
import { showGPeopleReadonlyNotice } from './GoogleSupport';
import { importEnterpriseContactsCsv } from './EnterpriseDirectory';

interface ContactsPerspectivesProps {
  accounts: Account[];
  groups: ContactGroup[];
  books: ContactBook[];
  findInMailDisabled: string[];
  removedSuggestions: string[];
  enterpriseAccountId: string | null;
  contactMode: 'enterprise' | 'personal';
  selected: ContactsPerspective;
  onSelect: (item: ContactsPerspective) => void;
}

function perspectiveForGroup(g: ContactGroup): ContactsPerspectiveForGroup {
  return {
    accountId: g.accountId,
    type: 'group',
    groupId: g.id,
    label: g.name,
  };
}

interface OutlineViewForAccountProps {
  account: Account;
  groups: ContactGroup[];
  books: ContactBook[];
  findInMailDisabled: boolean;
  selected: ContactsPerspective | null;
  onSelect: (item: ContactsPerspective) => void;
  collapsed: boolean;
  onCollapseToggled?: () => void;
}

const OutlineViewForAccount = ({
  account,
  groups,
  books,
  selected,
  onSelect,
  findInMailDisabled,
  collapsed,
  onCollapseToggled,
}: OutlineViewForAccountProps) => {
  const items: IOutlineViewItem[] = [];

  if (books.length) {
    items.push({
      id: 'all-contacts',
      name: localized('Contacts'),
      iconName: 'person.png',
      children: [],
      selected: selected && selected.type === 'all',
      onSelect: () => onSelect(accountContactsPerspective(account)),
      shouldAcceptDrop: () => false,
    });

    for (const group of groups) {
      const perspective = perspectiveForGroup(group);
      const isSelectedGroup = selected?.type === 'group' && selected.groupId === group.id;
      items.push({
        id: group.id,
        name: perspective.label,
        iconName: 'label.png',
        children: [],
        selected: isSelectedGroup,
        onSelect: () => onSelect(perspective),
        onEdited: (item, value: string) => {
          if (showGPeopleReadonlyNotice(account.id)) {
            return false;
          }
          Actions.queueTask(SyncbackContactGroupTask.forRenaming(group, value));
        },
        onDelete: () => {
          if (showGPeopleReadonlyNotice(account.id)) {
            return false;
          }
          Actions.queueTask(DestroyContactGroupTask.forRemoving(group));
        },
        onDrop: (item, { dataTransfer }) => {
          const data = JSON.parse(dataTransfer.getData('mailspring-contacts-data'));
          const contacts = data.ids
            .map((i) => Store.filteredContacts().find((c) => c.id === i))
            .filter(Boolean);
          if (!contacts.length) {
            return false;
          }
          if (showGPeopleReadonlyNotice(contacts[0].accountId)) {
            return false;
          }
          Actions.queueTask(
            ChangeContactGroupMembershipTask.forMoving({
              direction: 'add',
              contacts,
              group,
            })
          );
        },
        shouldAcceptDrop: (item, { dataTransfer }) => {
          if (!dataTransfer.types.includes('mailspring-contacts-data')) {
            return false;
          }
          if (isSelectedGroup) {
            return false;
          }
          // We can't inspect the drag payload until drop, so we use a dataTransfer
          // type to encode the account IDs of threads currently being dragged.
          const accountsType = dataTransfer.types.find((t) => t.startsWith('mailspring-accounts='));
          const accountIds = (accountsType || '').replace('mailspring-accounts=', '').split(',');

          return isEqual(accountIds, [perspective.accountId]);
        },
      });
    }
  }

  items.push({
    id: 'found-in-mail',
    name: localized('Found in Mail'),
    iconName: 'inbox.png',
    children: [],
    className: findInMailDisabled ? 'found-in-mail-disabled' : '',
    selected: selected && selected.type === 'found-in-mail',
    shouldAcceptDrop: () => false,
    onSelect: () => onSelect(foundInMailPerspective(account)),
  });

  return (
    <OutlineView
      title={account.label}
      titleColor={AccountColorBar.colorFor(account.id)}
      items={items}
      collapsed={collapsed}
      onCollapseToggled={onCollapseToggled}
      onItemCreated={
        // Microsoft Graph has no contact groups.
        books.length > 0 && !books.some((b) => b.source === 'graph')
          ? (name) => {
              if (showGPeopleReadonlyNotice(account.id)) {
                return false;
              }
              Actions.queueTask(SyncbackContactGroupTask.forCreating(account.id, name));
            }
          : undefined
      }
    />
  );
};

const ContactsPerspectivesWithData: React.FunctionComponent<ContactsPerspectivesProps> = ({
  findInMailDisabled,
  removedSuggestions,
  enterpriseAccountId,
  contactMode,
  groups,
  books,
  accounts,
  selected,
  onSelect,
}) => {
  // Kept apart from mail's and calendar's, so hiding an account here leaves its folders and calendars.
  const [collapsedAccounts, setCollapsedAccounts] = React.useState<{
    [accountId: string]: boolean;
  }>(() => AppEnv.savedState.contactsAccountsCollapsed || {});
  const [compactDepartmentPicker, setCompactDepartmentPicker] = React.useState(
    () => window.innerWidth < 900
  );
  React.useEffect(() => {
    const update = () => setCompactDepartmentPicker(window.innerWidth < 900);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  const onCollapseToggled = (accountId: string) => {
    const next = { ...collapsedAccounts, [accountId]: !collapsedAccounts[accountId] };
    AppEnv.savedState.contactsAccountsCollapsed = next;
    setCollapsedAccounts(next);
  };
  const collapsible = accounts.length > 1;
  const setMode = (mode: 'enterprise' | 'personal') => Store.setContactMode(mode);
  const importEnterpriseDirectory = async (accountId: string) => {
    try {
      const imported = await importEnterpriseContactsCsv(AppEnv.getConfigDirPath(), accountId);
      if (imported) {
        Store.reloadEnterpriseContacts(accountId);
        Store.selectEnterpriseAccount(accountId);
        const details = [
          `已导入 ${imported.contacts.length} 条联系人记录。`,
          imported.invalidEmailRows.length
            ? `邮箱缺失或无效（不参与自动补全）的行：${imported.invalidEmailRows.join(', ')}`
            : '',
          imported.duplicateEmailRows.length
            ? `重复邮箱（记录已保留）的行：${imported.duplicateEmailRows.join(', ')}`
            : '',
        ].filter(Boolean);
        require('@electron/remote').dialog.showMessageBox({
          type:
            imported.invalidEmailRows.length || imported.duplicateEmailRows.length
              ? 'warning'
              : 'info',
          title: '企业通讯录已导入',
          message: details.join('\n'),
          buttons: ['确定'],
        });
      }
    } catch (error) {
      require('@electron/remote').dialog.showMessageBox({
        type: 'error',
        title: '企业通讯录导入失败',
        message: error instanceof Error ? error.message : String(error),
        buttons: ['确定'],
      });
    }
  };

  return (
    <ScrollRegion
      style={{ flex: 1 }}
      className={`contacts-perspective-list${contactMode === 'enterprise' ? ' enterprise-directory-mode-active' : ''}`}
    >
      <div className="contacts-directory-mode" role="tablist" aria-label="联系人类型">
        <button
          type="button"
          role="tab"
          aria-selected={contactMode === 'enterprise'}
          className={contactMode === 'enterprise' ? 'selected' : ''}
          onClick={() => setMode('enterprise')}
        >
          企业通讯录
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={contactMode === 'personal'}
          className={contactMode === 'personal' ? 'selected' : ''}
          onClick={() => setMode('personal')}
        >
          个人联系人
        </button>
      </div>
      {contactMode === 'enterprise' ? (
        accounts.length === 0 ? (
          <div className="enterprise-directory-no-account">请先添加邮件账户。</div>
        ) : (
          accounts.map((account) => {
            const count = Store.enterpriseCount(account.id);
            const departments = Store.enterpriseDepartments(account.id);
            const select = (department: string | null, label: string) => {
              Store.setPerspective({
                type: 'enterprise',
                accountId: account.id,
                department,
                label,
              });
            };
            return (
              <section className="enterprise-account-section" key={account.id}>
                <div className="enterprise-account-heading">
                  <span title={account.label}>{account.label}</span>
                  <button
                    type="button"
                    className="btn btn-toolbar"
                    onClick={() => importEnterpriseDirectory(account.id)}
                  >
                    {count ? '重新导入' : '导入 CSV'}
                  </button>
                </div>
                {count > 0 ? (
                  compactDepartmentPicker ? (
                    <select
                      className="enterprise-department-picker"
                      aria-label={`${account.label} 部门`}
                      value={
                        selected.type === 'enterprise' && selected.accountId === account.id
                          ? selected.department || ''
                          : ''
                      }
                      onChange={(event) => {
                        const department = event.currentTarget.value || null;
                        select(department, department || '企业通讯录');
                      }}
                    >
                      <option value="">全公司 {count}</option>
                      {departments.map((department) => (
                        <option key={department} value={department}>
                          {department} {Store.enterpriseDepartmentCount(account.id, department)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <OutlineView
                      title=""
                      items={[
                        {
                          id: `enterprise-all-${account.id}`,
                          name: `全公司 ${count}`,
                          iconName: 'people.png',
                          children: [],
                          selected:
                            selected.type === 'enterprise' &&
                            selected.accountId === account.id &&
                            !selected.department,
                          onSelect: () => select(null, '企业通讯录'),
                          shouldAcceptDrop: () => false,
                        },
                        ...departments.map((department) => ({
                          id: `enterprise-${account.id}-${department}`,
                          name: `${department} ${Store.enterpriseDepartmentCount(account.id, department)}`,
                          iconName: 'person.png',
                          children: [],
                          selected:
                            selected.type === 'enterprise' &&
                            selected.accountId === account.id &&
                            selected.department === department,
                          onSelect: () => select(department, department),
                          shouldAcceptDrop: () => false,
                        })),
                      ]}
                    />
                  )
                ) : (
                  <div className="enterprise-directory-empty-account">尚未导入企业通讯录</div>
                )}
              </section>
            );
          })
        )
      ) : (
        <>
          <OutlineView
            title={localized('All Accounts')}
            titleColor={AccountColorBar.colorFor()}
            items={[
              {
                id: 'unified',
                name: localized('All Contacts'),
                iconName: 'people.png',
                children: [],
                selected: selected.type === 'unified',
                onSelect: () => onSelect({ type: 'unified' }),
              },
              ...(removedSuggestions.length > 0
                ? [
                    {
                      id: 'removed-suggestions',
                      name: removedSuggestionsPerspective().label,
                      iconName: 'trash.png',
                      children: [],
                      selected: selected.type === 'removed-suggestions',
                      onSelect: () => onSelect(removedSuggestionsPerspective()),
                    },
                  ]
                : []),
            ]}
          />
          {accounts.map((a) => (
            <OutlineViewForAccount
              key={a.id}
              account={a}
              findInMailDisabled={findInMailDisabled.includes(a.id)}
              books={books.filter((b) => b.accountId === a.id)}
              groups={groups.filter((b) => b.accountId === a.id)}
              selected={'accountId' in selected && selected.accountId === a.id ? selected : null}
              onSelect={onSelect}
              collapsed={collapsible && !!collapsedAccounts[a.id]}
              onCollapseToggled={collapsible ? () => onCollapseToggled(a.id) : undefined}
            />
          ))}
        </>
      )}
    </ScrollRegion>
  );
};

export const ContactPerspectivesList = ListensToObservable(
  ListensToFluxStore(ContactsPerspectivesWithData, {
    stores: [AccountStore, Store],
    getStateFromStores: () => ({
      accounts: AccountStore.accounts(),
      books: Store.books(),
      enterpriseAccountId: Store.enterpriseAccountId(),
      contactMode: Store.contactMode(),
      groups: Store.groups(),
      selected: Store.perspective(),
      onSelect: (s) => Store.setPerspective(s),
    }),
  }),
  {
    getObservable: () => Rx.Observable.fromConfig('core.contacts'),
    getStateFromObservable: () => ({
      findInMailDisabled: AppEnv.config.get('core.contacts.findInMailDisabled'),
      removedSuggestions: ContactStore.removedSuggestions(),
    }),
  }
);

ContactPerspectivesList.displayName = 'ContactPerspectivesList';
ContactPerspectivesList.containerStyles = {
  minWidth: 220,
  maxWidth: 220,
};
