import { useEffect, useMemo, useState } from 'react';
import {
  Navigate,
  type NavigateFunction,
  type SetURLSearchParams,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { OverviewView } from '../components/project-space/OverviewView';
import { TopNavTabs } from '../components/project-space/TopNavTabs';
import { ToolsView } from '../components/project-space/ToolsView';
import {
  MAX_MODULES_PER_PANE,
  buildClientReferences,
  buildCollaborators,
  createModuleId,
  createUniquePaneId,
  createSeedPanes,
  getNextModuleSequence,
  parseStoredPanes,
} from '../components/project-space/mockProjectSpace';
import type {
  AudienceMode,
  ClientReference,
  Collaborator,
  ModuleLens,
  ModuleTemplate,
  OverviewViewId,
  TopLevelProjectTab,
  WorkPane,
} from '../components/project-space/types';
import { WorkView } from '../components/project-space/WorkView';
import { useAuthz } from '../context/AuthzContext';
import { useProjects } from '../context/ProjectsContext';
import type { ProjectRecord } from '../types/domain';

const validOverviewViews = new Set<OverviewViewId>(['timeline', 'calendar', 'tasks']);

const moveItem = <T,>(items: T[], fromIndex: number, toIndex: number): T[] => {
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
};

const toOverviewViewId = (value: string | null): OverviewViewId => {
  if (value && validOverviewViews.has(value as OverviewViewId)) {
    return value as OverviewViewId;
  }
  return 'timeline';
};

const readInitialPinnedPaneIds = (pinStorageKey: string, paneIds: Set<string>): string[] => {
  if (typeof window === 'undefined') {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(pinStorageKey);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((item): item is string => typeof item === 'string' && paneIds.has(item));
  } catch {
    return [];
  }
};

interface ProjectSpacePageProps {
  activeTab: TopLevelProjectTab;
}

interface ProjectSpaceWorkspaceProps {
  activeTab: TopLevelProjectTab;
  project: ProjectRecord;
  projectId: string;
  paneId: string | undefined;
  collaborators: Collaborator[];
  clients: ClientReference[];
  sessionUserId: string;
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
  navigate: NavigateFunction;
}

const ProjectSpaceWorkspace = ({
  activeTab,
  project,
  projectId,
  paneId,
  collaborators,
  clients,
  sessionUserId,
  searchParams,
  setSearchParams,
  navigate,
}: ProjectSpaceWorkspaceProps) => {
  const collaboratorIds = useMemo(() => collaborators.map((member) => member.id), [collaborators]);
  const paneStorageKey = useMemo(() => `project-space:panes:${projectId}`, [projectId]);
  const pinStorageKey = useMemo(() => `project-space:pins:${sessionUserId}:${projectId}`, [projectId, sessionUserId]);

  const [panes, setPanes] = useState<WorkPane[]>(() => {
    if (typeof window === 'undefined') {
      return createSeedPanes(project.id, collaboratorIds);
    }

    const stored = parseStoredPanes(window.localStorage.getItem(paneStorageKey), collaboratorIds);
    const seed = createSeedPanes(project.id, collaboratorIds);
    return stored || seed;
  });

  const [pinnedPaneIds, setPinnedPaneIds] = useState<string[]>(() => {
    const paneIds = new Set(panes.map((pane) => pane.id));
    return readInitialPinnedPaneIds(pinStorageKey, paneIds);
  });

  useEffect(() => {
    if (typeof window === 'undefined' || panes.length === 0) {
      return;
    }

    window.localStorage.setItem(paneStorageKey, JSON.stringify(panes));
  }, [paneStorageKey, panes]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(pinStorageKey, JSON.stringify(pinnedPaneIds));
  }, [pinStorageKey, pinnedPaneIds]);

  const activePaneId = useMemo(() => {
    if (activeTab !== 'work') {
      return null;
    }

    if (paneId && panes.some((pane) => pane.id === paneId)) {
      return paneId;
    }

    return panes[0]?.id ?? null;
  }, [activeTab, paneId, panes]);

  const serializedSearch = searchParams.toString();

  useEffect(() => {
    if (activeTab !== 'work' || panes.length === 0 || !projectId) {
      return;
    }

    if (!paneId || !panes.some((pane) => pane.id === paneId)) {
      const nextPath = `/projects/${projectId}/work/${panes[0].id}`;
      navigate(serializedSearch ? `${nextPath}?${serializedSearch}` : nextPath, { replace: true });
    }
  }, [activeTab, navigate, paneId, panes, projectId, serializedSearch]);

  const openedFromPinnedTab = activeTab === 'work' && searchParams.get('pinned') === '1';

  const pinnedPanes = useMemo(
    () => pinnedPaneIds.map((id) => panes.find((pane) => pane.id === id)).filter((pane): pane is WorkPane => Boolean(pane)),
    [panes, pinnedPaneIds],
  );

  const navigateToTab = (tab: TopLevelProjectTab) => {
    if (!projectId) {
      return;
    }

    if (tab === 'overview') {
      navigate(`/projects/${projectId}/overview`);
      return;
    }

    if (tab === 'tools') {
      navigate(`/projects/${projectId}/tools`);
      return;
    }

    const targetPaneId = activePaneId || panes[0]?.id;
    if (!targetPaneId) {
      return;
    }

    navigate(`/projects/${projectId}/work/${targetPaneId}`);
  };

  const openPinnedPane = (targetPaneId: string) => {
    navigate(`/projects/${projectId}/work/${targetPaneId}?pinned=1`);
  };

  const selectPane = (targetPaneId: string) => {
    navigate(`/projects/${projectId}/work/${targetPaneId}`);
  };

  const createPane = () => {
    setPanes((current) => {
      const nextCount = current.length + 1;
      const title = `New Pane ${nextCount}`;
      const nextPaneId = createUniquePaneId(title, new Set(current.map((pane) => pane.id)));
      const nextPane: WorkPane = {
        id: nextPaneId,
        title,
        audienceMode: 'project',
        customMemberIds: [],
        modulesEnabled: true,
        workspaceEnabled: true,
        docBindingMode: 'owned',
        modules: [],
      };

      window.setTimeout(() => {
        navigate(`/projects/${projectId}/work/${nextPane.id}`);
      }, 0);

      return [...current, nextPane];
    });
  };

  const movePane = (targetPaneId: string, direction: 'up' | 'down') => {
    setPanes((current) => {
      const index = current.findIndex((pane) => pane.id === targetPaneId);
      if (index < 0) {
        return current;
      }

      const toIndex = direction === 'up' ? index - 1 : index + 1;
      if (toIndex < 0 || toIndex >= current.length) {
        return current;
      }

      return moveItem(current, index, toIndex);
    });
  };

  const renamePane = (targetPaneId: string, title: string) => {
    const nextTitle = title.trim();
    if (!nextTitle) {
      return;
    }

    setPanes((current) =>
      current.map((pane) =>
        pane.id === targetPaneId
          ? {
              ...pane,
              title: nextTitle,
            }
          : pane,
      ),
    );
  };

  const setAudienceMode = (targetPaneId: string, mode: AudienceMode) => {
    setPanes((current) =>
      current.map((pane) => {
        if (pane.id !== targetPaneId) {
          return pane;
        }

        if (mode === 'project') {
          return {
            ...pane,
            audienceMode: mode,
            customMemberIds: [],
          };
        }

        if (mode === 'personal') {
          return {
            ...pane,
            audienceMode: mode,
            customMemberIds: ['current-user'],
          };
        }

        return {
          ...pane,
          audienceMode: mode,
          customMemberIds: pane.customMemberIds.length > 0 ? pane.customMemberIds : ['current-user'],
        };
      }),
    );
  };

  const toggleCustomMember = (targetPaneId: string, collaboratorId: string) => {
    setPanes((current) =>
      current.map((pane) => {
        if (pane.id !== targetPaneId || pane.audienceMode !== 'custom') {
          return pane;
        }

        const included = pane.customMemberIds.includes(collaboratorId);
        const nextMembers = included
          ? pane.customMemberIds.filter((member) => member !== collaboratorId)
          : [...pane.customMemberIds, collaboratorId];

        return {
          ...pane,
          customMemberIds: nextMembers,
        };
      }),
    );
  };

  const togglePinPane = (targetPaneId: string) => {
    setPinnedPaneIds((current) => {
      const next = current.includes(targetPaneId)
        ? current.filter((paneValue) => paneValue !== targetPaneId)
        : [...current, targetPaneId];

      if (current.includes(targetPaneId) && openedFromPinnedTab && activePaneId === targetPaneId) {
        window.setTimeout(() => {
          navigate(`/projects/${projectId}/work/${targetPaneId}`, { replace: true });
        }, 0);
      }

      return next;
    });
  };

  const addModule = (targetPaneId: string, template: ModuleTemplate) => {
    setPanes((current) =>
      current.map((pane) => {
        if (pane.id !== targetPaneId || pane.modules.length >= MAX_MODULES_PER_PANE) {
          return pane;
        }

        const count = getNextModuleSequence(pane, template.type);
        return {
          ...pane,
          modules: [
            ...pane.modules,
            {
              id: createModuleId(pane.id, template.type, count),
              type: template.type,
              label: template.label,
              size: template.defaultSize,
              lens: template.defaultLens,
            },
          ],
        };
      }),
    );
  };

  const setModuleLens = (targetPaneId: string, moduleId: string, nextLens: ModuleLens) => {
    setPanes((current) =>
      current.map((pane) => {
        if (pane.id !== targetPaneId) {
          return pane;
        }

        return {
          ...pane,
          modules: pane.modules.map((module) =>
            module.id === moduleId
              ? {
                  ...module,
                  lens: nextLens,
                }
              : module,
          ),
        };
      }),
    );
  };

  const setPaneRegions = (
    targetPaneId: string,
    nextRegions: { modulesEnabled: boolean; workspaceEnabled: boolean },
  ) => {
    setPanes((current) =>
      current.map((pane) => {
        if (pane.id !== targetPaneId) {
          return pane;
        }

        // Contract guard: a pane can be modules-only or workspace-only, but not fully empty.
        if (!nextRegions.modulesEnabled && !nextRegions.workspaceEnabled) {
          return {
            ...pane,
            modulesEnabled: true,
            workspaceEnabled: false,
          };
        }

        return {
          ...pane,
          modulesEnabled: nextRegions.modulesEnabled,
          workspaceEnabled: nextRegions.workspaceEnabled,
        };
      }),
    );
  };

  const removeModule = (targetPaneId: string, moduleId: string) => {
    setPanes((current) =>
      current.map((pane) =>
        pane.id === targetPaneId
          ? {
              ...pane,
              modules: pane.modules.filter((module) => module.id !== moduleId),
            }
          : pane,
      ),
    );
  };

  const activeOverviewView = toOverviewViewId(searchParams.get('view'));

  const setOverviewView = (viewId: OverviewViewId) => {
    setSearchParams({ view: viewId }, { replace: true });
  };

  return (
    <div className="space-y-4">
      <TopNavTabs
        activeTab={activeTab}
        onNavigateTab={navigateToTab}
        pinnedPanes={pinnedPanes}
        activePaneId={activePaneId}
        openedFromPinnedTab={openedFromPinnedTab}
        onOpenPinnedPane={openPinnedPane}
        onUnpinPane={togglePinPane}
      />

      {activeTab === 'overview' ? (
        <OverviewView
          projectName={project.name}
          projectSummary={project.summary}
          collaborators={collaborators}
          clients={clients}
          activeView={activeOverviewView}
          onSelectView={setOverviewView}
        />
      ) : null}

      {activeTab === 'work' ? (
        <WorkView
          key={`${activePaneId ?? 'none'}:${openedFromPinnedTab ? 'pinned' : 'default'}`}
          projectId={project.id}
          panes={panes}
          activePaneId={activePaneId}
          collaborators={collaborators}
          openedFromPinnedTab={openedFromPinnedTab}
          isPinned={activePaneId ? pinnedPaneIds.includes(activePaneId) : false}
          onSelectPane={selectPane}
          onCreatePane={createPane}
          onMovePane={movePane}
          onRenamePane={renamePane}
          onSetAudienceMode={setAudienceMode}
          onToggleCustomMember={toggleCustomMember}
          onSetPaneRegions={setPaneRegions}
          onTogglePin={togglePinPane}
          onAddModule={addModule}
          onRemoveModule={removeModule}
          onSetModuleLens={setModuleLens}
        />
      ) : null}

      {activeTab === 'tools' ? <ToolsView /> : null}
    </div>
  );
};

export const ProjectSpacePage = ({ activeTab }: ProjectSpacePageProps) => {
  const { projectId = '', paneId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { projects, loading, error } = useProjects();
  const { sessionSummary } = useAuthz();

  const project = useMemo(() => projects.find((entry) => entry.id === projectId) ?? null, [projects, projectId]);

  const collaborators = useMemo(
    () => (project ? buildCollaborators(project, sessionSummary.name || 'Current User') : []),
    [project, sessionSummary.name],
  );

  const clients = useMemo(() => (project ? buildClientReferences(project) : []), [project]);
  const collaboratorsKey = useMemo(
    () => collaborators.map((member) => member.id).sort().join(','),
    [collaborators],
  );

  if (loading) {
    return (
      <div className="rounded-panel border border-subtle bg-elevated p-4">
        <p className="text-sm text-muted">Loading project space...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-panel border border-danger bg-danger-subtle p-4">
        <p className="text-sm text-danger">{error}</p>
      </div>
    );
  }

  if (!project) {
    return <Navigate to="/projects" replace />;
  }

  return (
    <ProjectSpaceWorkspace
      key={`${project.id}:${sessionSummary.userId}:${collaboratorsKey}`}
      activeTab={activeTab}
      project={project}
      projectId={projectId}
      paneId={paneId}
      collaborators={collaborators}
      clients={clients}
      sessionUserId={sessionSummary.userId}
      searchParams={searchParams}
      setSearchParams={setSearchParams}
      navigate={navigate}
    />
  );
};
