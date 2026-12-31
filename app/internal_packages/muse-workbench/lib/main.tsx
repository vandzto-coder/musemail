import React from 'react';
import { Actions, ComponentRegistry, WorkspaceStore, localized } from 'mailspring-exports';
import { NavRailItem } from 'mailspring-component-kit';
import MuseWorkbenchRoot from './project-workbench';
import MuseMessageContextPanel from './message-context-panel';
import MuseComposerReferencePanel from './composer-reference-panel';
import MuseWorkbenchToolbar from './workbench-toolbar';
import MuseSnapshotSyncStore from './muse-snapshot-sync-store';

const ProjectsNavItem = () => (
  <NavRailItem
    label="项目概览"
    icon={<span aria-hidden="true">▦</span>}
    order={6}
    onClick={() => Actions.selectRootSheet(WorkspaceStore.Sheet.MuseProjects)}
    isActive={() => WorkspaceStore.rootSheet() === WorkspaceStore.Sheet.MuseProjects}
  />
);
ProjectsNavItem.displayName = 'MuseProjectsNavItem';

export function activate() {
  WorkspaceStore.defineSheet(
    'MuseProjects',
    { root: true, name: '项目概览', backTitle: () => '项目概览' },
    { list: ['MuseProjectsContent'] }
  );
  ComponentRegistry.register(MuseWorkbenchRoot, {
    location: WorkspaceStore.Location.MuseProjectsContent,
  });
  ComponentRegistry.register(ProjectsNavItem, { role: 'NavRail:Item' });
  ComponentRegistry.register(MuseMessageContextPanel, { role: 'MessageListSidebar:Panel' });
  ComponentRegistry.register(MuseComposerReferencePanel, { role: 'Composer:MuseReference' });
  if (AppEnv.isMainWindow()) {
    ComponentRegistry.register(MuseWorkbenchToolbar, { role: 'MuseWorkbench:Toolbar' });
    MuseSnapshotSyncStore.start();
  }
  document.body.classList.add('muse-wb');
  window.dispatchEvent(new Event('resize'));
}

export function deactivate() {
  MuseSnapshotSyncStore.stop();
  ComponentRegistry.unregister(MuseWorkbenchRoot);
  ComponentRegistry.unregister(ProjectsNavItem);
  ComponentRegistry.unregister(MuseMessageContextPanel);
  ComponentRegistry.unregister(MuseComposerReferencePanel);
  ComponentRegistry.unregister(MuseWorkbenchToolbar);
  WorkspaceStore.undefineSheet('MuseProjects');
  document.body.classList.remove('muse-wb');
  window.dispatchEvent(new Event('resize'));
}
