import { MailboxPerspective } from 'mailspring-exports';

export interface ISidebarItem {
  id: string;
  name: string;
  title?: string;
  className?: string;
  contextMenuLabel: string;
  count: number;
  iconName: string;
  children: ISidebarItem[];
  perspective: MailboxPerspective;
  selected: boolean;
  collapsed: boolean;
  counterStyle: string;
  status?: { label: string; icon: string };
  onDelete?: () => void;
  onEdited?: (item, name: string) => void;
  onExport?: () => void;
  onExportMbox?: () => void;
  onMarkAllAsRead?: (item: ISidebarItem) => void;
  onCreateChild?: (item, childName: string) => void;
  onCollapseToggled: () => void;
  onDrop: (item, event) => void;
  shouldAcceptDrop: (item, event) => void;
  onSelect: (item) => void;

  deletable?: boolean;
  editable?: boolean;
  exportable?: boolean;
  deleted?: boolean;
}

export interface ISidebarSection {
  title: string;
  items: ISidebarItem[];
  iconName?: string;
  collapsed?: boolean;
  titleColor?: string;
  onCollapseToggled?: () => void;
  onItemCreated?: (displayName) => void;
}
