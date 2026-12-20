import {
  w,
  WorkspaceLanguages,
  useWorkspaceLanguage,
  setWorkspaceLanguage,
} from '@/locales/workspace-language';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { workspaceService } from '@/services/knowledge-workspace-service';
import authorizationUtil from '@/utils/authorization-util';
import {
  LogOut,
  ChevronRight,
  ChevronDown,
  Check,
  BookOpen,
  FlaskConical,
  Network,
  Layers3,
  ListTodo,
  Languages,
  Search,
  Plus,
  Users,
  Workflow,
  Brain,
  Database,
  Cable,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { WorkspaceBrandLogo, WorkspaceBrandName } from './shared/brand';
import { EntityDialog } from './shared/components';
import { Overview } from './documents/document-list';
import { EvaluationPage } from './evaluation/evaluation';
import { IndexTasksPage } from './ingestion/index-tasks';
import { LibrarySpace } from './libraries/library-space';
import { DocumentHistoryPage } from './documents/document-history';
import { MembersPage } from './teams/members';
import { FeaturePage, type FeatureMode } from './features/features';
import { canEdit, useWorkspace } from './shared/model';

enum View {
  Overview = 'overview',
  Documents = 'documents',
  History = 'history',
  Import = 'import',
  Members = 'members',
  LibraryMembers = 'library-members',
  LibraryManage = 'library-manage',
  Evaluation = 'evaluation',
  IndexTasks = 'index-tasks',
  Agent = 'agent',
  Compilation = 'compilation',
  Memory = 'memory',
  Sources = 'sources',
  MCP = 'mcp',
}

const FeaturePages: {
  view: View;
  mode: FeatureMode;
  label: string;
  icon: LucideIcon;
}[] = [
  { view: View.Agent, mode: 'agent', label: 'Agent', icon: Workflow },
  {
    view: View.Compilation,
    mode: 'compile',
    label: '知识编译',
    icon: Network,
  },
  { view: View.Memory, mode: 'memory', label: 'Memory', icon: Brain },
  { view: View.Sources, mode: 'sources', label: '数据源同步', icon: Database },
  { view: View.MCP, mode: 'mcp', label: 'MCP', icon: Cable },
];
const FeatureNavigation = FeaturePages.filter(
  (item) => item.view === View.Compilation,
);
const Navigation = [
  { view: View.Overview, label: '知识库', icon: BookOpen },
  { view: View.Evaluation, label: '在线评测', icon: FlaskConical },
  { view: View.Members, label: '团队权限', icon: Users },
  { view: View.IndexTasks, label: '索引任务', icon: ListTodo },
  ...FeaturePages,
];
const LibraryViews = [
  View.Documents,
  View.History,
  View.Import,
  View.LibraryMembers,
  View.LibraryManage,
];

function NavigationButton({
  view,
  label,
  icon: Icon,
  active,
  onNavigate,
}: {
  view: View;
  label: string;
  icon: LucideIcon;
  active: boolean;
  onNavigate: (view: View) => void;
}) {
  function handleNavigate() {
    onNavigate(view);
  }
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          onClick={handleNavigate}
          aria-label={w(label)}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'h-10 w-full shrink-0 justify-center gap-3 rounded-lg px-2 font-medium sm:justify-start sm:px-3',
            active &&
              'bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/15 hover:text-accent-primary',
          )}
        >
          <Icon className="size-5 shrink-0" strokeWidth={1.8} />
          <span className="hidden min-w-0 flex-1 truncate text-left sm:block">
            {w(label)}
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={12} className="sm:hidden">
        {w(label)}
      </TooltipContent>
    </Tooltip>
  );
}

export default function KnowledgeWorkspace() {
  const language = useWorkspaceLanguage();
  const [featuresEnabled, setFeaturesEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    fetch('/api/v1/capabilities')
      .then((response) => response.json())
      .then((response) => {
        if (active) setFeaturesEnabled(response?.data?.backend === 'go');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const teams = useWorkspace((state) => state.teams);
  const libraries = useWorkspace((state) => state.libraries);
  const activeTeamId = useWorkspace((state) => state.activeTeamId);
  const selectTeam = useWorkspace((state) => state.selectTeam);
  const createTeam = useWorkspace((state) => state.createTeam);
  const createLibrary = useWorkspace((state) => state.createLibrary);
  const refresh = useWorkspace((state) => state.refresh);
  const loading = useWorkspace((state) => state.loading);
  const error = useWorkspace((state) => state.error);
  const user = useWorkspace((state) => state.user);
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<'team' | 'library'>();
  const [librarySearch, setLibrarySearch] = useState('');
  const [librariesExpanded, setLibrariesExpanded] = useState(true);
  const sidebarSearchRef = useRef<HTMLInputElement>(null);
  const routeLibrary = libraries.find(
    (item) => item.id === params.get('library'),
  );
  const team =
    teams.find((item) => item.id === routeLibrary?.teamId) ||
    teams.find((item) => item.id === activeTeamId) ||
    teams[0];
  const teamLibraries = libraries.filter(
    (library) => library.teamId === team?.id,
  );
  const filteredLibraries = teamLibraries.filter((item) =>
    `${item.name} ${item.description}`
      .toLowerCase()
      .includes(librarySearch.trim().toLowerCase()),
  );
  const library = teamLibraries.find(
    (item) => item.id === params.get('library'),
  );
  const requestedView = params.get('view');
  // Preserve links opened before the advanced pages moved into the main sidebar.
  const selectedFeature = featuresEnabled
    ? FeaturePages.find(
        (item) =>
          item.view ===
          (requestedView === 'features' ? View.Agent : requestedView),
      )
    : undefined;
  const libraryView = library
    ? LibraryViews.find((item) => item === requestedView)
    : undefined;
  const view =
    selectedFeature?.view ||
    libraryView ||
    (requestedView === View.Members ||
    requestedView === View.Evaluation ||
    requestedView === View.IndexTasks
      ? requestedView
      : View.Overview);
  const inLibrary = !!libraryView;
  const activeNav = inLibrary ? View.Overview : view;
  const inaccessibleLibrary =
    !loading && !error && !!params.get('library') && !routeLibrary;

  useEffect(() => {
    if (routeLibrary && routeLibrary.teamId !== activeTeamId) {
      selectTeam(routeLibrary.teamId);
    }
  }, [routeLibrary, activeTeamId, selectTeam]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (inLibrary) return;
    function focusSearch(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'j' &&
        sidebarSearchRef.current?.offsetWidth
      ) {
        event.preventDefault();
        sidebarSearchRef.current?.focus();
      }
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [inLibrary]);

  function handleRefresh() {
    void refresh();
  }
  async function handleLogout() {
    try {
      await workspaceService.logout();
    } finally {
      authorizationUtil.removeAll();
      sessionStorage.removeItem('ragflow-workspace-active-team');
      window.location.assign('/login');
    }
  }

  function navigate(
    view: View,
    libraryId?: string,
    documentId?: string,
    compilationDocumentId?: string,
  ) {
    setParams(
      libraryId
        ? {
            view,
            library: libraryId,
            ...(documentId && { document: documentId }),
            ...(compilationDocumentId && {
              'compilation-document': compilationDocumentId,
            }),
          }
        : view === View.Overview
          ? {}
          : { view },
    );
  }
  function handleTeam(id: string) {
    if (id === team?.id) return;
    setLibrarySearch('');
    setLibrariesExpanded(true);
    selectTeam(id);
    navigate(View.Overview);
  }
  function handleOpenLibrary(id: string) {
    navigate(View.Documents, id);
  }
  function handleOpenTaskDocument(libraryId: string, documentId: string) {
    navigate(View.Documents, libraryId, documentId);
  }
  function handleOpenDocument(documentId: string) {
    if (library) navigate(View.Documents, library.id, documentId);
  }
  function handleHistory(documentId: string) {
    if (library) navigate(View.History, library.id, documentId);
  }
  function closeHistory() {
    if (library)
      navigate(View.Documents, library.id, params.get('document') || undefined);
  }
  function handleImport() {
    if (library) navigate(View.Import, library.id);
  }
  function handleDocuments() {
    if (library) navigate(View.Documents, library.id);
  }
  function handleLibraryCompilation(documentId: string) {
    if (library) navigate(View.Compilation, library.id, undefined, documentId);
  }
  function handleLibraryMembers() {
    if (library) navigate(View.LibraryMembers, library.id);
  }
  function handleLibraryManage() {
    if (library) navigate(View.LibraryManage, library.id);
  }
  function handleOverview() {
    navigate(View.Overview);
  }
  function handleLibrarySearch(value: string) {
    setLibrarySearch(value);
    setLibrariesExpanded(true);
    if (view !== View.Overview) handleOverview();
  }
  function showTeamDialog() {
    setDialog('team');
  }
  function showLibraryDialog() {
    setDialog('library');
  }
  function closeDialog() {
    setDialog(undefined);
  }
  async function handleCreateTeam(name: string, description: string) {
    await createTeam(name, description);
    closeDialog();
    navigate(View.Overview);
  }
  async function handleCreateLibrary(name: string, description: string) {
    if (!team || !canEdit(team)) return;
    const id = await createLibrary(team.id, name, description);
    closeDialog();
    handleOpenLibrary(id);
  }
  return (
    <div
      lang={language}
      className="flex h-full min-w-0 bg-bg-base text-text-primary"
    >
      {(!inLibrary || loading || error) && (
        <aside
          className="flex w-16 shrink-0 flex-col border-r border-border-button bg-bg-card/60 sm:w-[252px]"
          aria-label={w('平台侧栏')}
        >
          <div className="flex w-full shrink-0 flex-col items-center gap-1.5 px-2 py-2 sm:h-16 sm:flex-row sm:px-3 sm:py-0">
            <DropdownMenu>
              <Tooltip delayDuration={150}>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-11 w-full min-w-0 justify-center gap-2 px-1 sm:w-auto sm:flex-1 sm:justify-start sm:px-1.5"
                      aria-label={
                        team
                          ? w('团队切换与设置，当前团队 {{v0}}', {
                              v0: team.name,
                            })
                          : w('团队切换与设置')
                      }
                    >
                      <img
                        src={WorkspaceBrandLogo}
                        alt=""
                        className="size-8 shrink-0"
                      />
                      <span className="hidden min-w-0 truncate text-base font-semibold text-text-primary sm:block">
                        {WorkspaceBrandName}
                      </span>
                      <ChevronDown className="hidden size-4 shrink-0 text-text-secondary sm:block" />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {team
                    ? w('{{v0}} · 团队切换与设置', { v0: team.name })
                    : w('团队切换与设置')}
                </TooltipContent>
              </Tooltip>
              <DropdownMenuContent
                align="start"
                side="bottom"
                sideOffset={6}
                className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-60 overflow-y-auto border-border-button p-1.5"
              >
                <DropdownMenuLabel className="text-xs font-medium text-text-secondary">
                  {w('切换团队') + ' '}
                </DropdownMenuLabel>
                {teams.map((item) => (
                  <DropdownMenuItem
                    key={item.id}
                    justifyBetween={false}
                    aria-current={team?.id === item.id ? 'true' : undefined}
                    onSelect={() => handleTeam(item.id)}
                    className={cn(
                      'min-w-0 gap-2',
                      team?.id === item.id && 'bg-bg-card text-text-primary',
                    )}
                  >
                    <Check
                      aria-hidden
                      className={cn(
                        'size-4 shrink-0 text-accent-primary',
                        team?.id !== item.id && 'opacity-0',
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate" title={item.name}>
                      {item.name}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-text-secondary">
                      {
                        libraries.filter(
                          (library) => library.teamId === item.id,
                        ).length
                      }
                    </span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem
                  justifyBetween={false}
                  disabled={loading || !!error}
                  onSelect={showTeamDialog}
                >
                  <Plus />
                  {' ' + w('新建团队') + ' '}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <Tooltip delayDuration={150}>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-lg"
                      className="size-9 shrink-0 rounded-full p-0"
                      aria-label={w('个人账号')}
                    >
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-primary/15 text-sm font-semibold text-accent-primary">
                        {(user?.nickname || user?.account || w('用')).slice(
                          0,
                          1,
                        )}
                      </span>
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {user?.nickname || user?.account || w('当前用户')}
                </TooltipContent>
              </Tooltip>
              <DropdownMenuContent
                align="end"
                side="bottom"
                sideOffset={6}
                className="w-48 border-border-button p-1.5"
              >
                <DropdownMenuLabel className="min-w-0">
                  <div
                    className="truncate text-sm font-medium"
                    title={user?.nickname || user?.account}
                  >
                    {user?.nickname || user?.account || w('当前用户')}
                  </div>
                  {user?.account && (
                    <div
                      className="truncate text-xs font-normal text-text-secondary"
                      title={user.account}
                    >
                      {user.account}
                    </div>
                  )}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger aria-label={w('语言切换')}>
                    <Languages className="size-4" />
                    <span className="min-w-0 flex-1">{w('语言')}</span>
                    <span className="text-xs text-text-secondary">
                      {
                        WorkspaceLanguages.find(
                          (item) => item.code === language,
                        )?.short
                      }
                    </span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="min-w-36">
                    {WorkspaceLanguages.map((item) => (
                      <DropdownMenuItem
                        key={item.code}
                        justifyBetween={false}
                        aria-current={
                          item.code === language ? 'true' : undefined
                        }
                        onSelect={() => void setWorkspaceLanguage(item.code)}
                      >
                        <Check
                          className={cn(
                            'size-4 shrink-0 text-accent-primary',
                            item.code !== language && 'opacity-0',
                          )}
                        />
                        {item.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem
                  justifyBetween={false}
                  onSelect={handleLogout}
                >
                  <LogOut />
                  {' ' + w('退出登录') + ' '}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="hidden min-w-0 shrink-0 items-center gap-2 px-3 pb-3 pt-1 sm:flex">
            <Input
              ref={sidebarSearchRef}
              aria-label={w('侧栏搜索知识库')}
              value={librarySearch}
              onChange={(event) => handleLibrarySearch(event.target.value)}
              placeholder={w('搜索')}
              prefix={<Search className="size-4 text-text-secondary" />}
              suffix={
                <kbd className="mr-1 text-[10px] text-text-disabled">⌘ J</kbd>
              }
              rootClassName="min-w-0 flex-1"
              className="h-9 rounded-lg bg-bg-card"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && filteredLibraries.length === 1)
                  handleOpenLibrary(filteredLibraries[0].id);
              }}
            />
            {team && canEdit(team) && (
              <Button
                variant="outline"
                size="icon"
                className="size-9 shrink-0 bg-bg-base"
                title={w('新建知识库')}
                aria-label={w('快捷新建知识库')}
                onClick={showLibraryDialog}
              >
                <Plus className="size-4" />
              </Button>
            )}
          </div>
          <nav
            className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 py-2 sm:px-3"
            aria-label={w('工作台导航')}
          >
            <div
              className="flex shrink-0 items-center rounded-lg"
              aria-label={w('知识库菜单')}
            >
              <div className="min-w-0 flex-1">
                <NavigationButton
                  {...Navigation[0]}
                  active={activeNav === View.Overview}
                  onNavigate={navigate}
                />
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-1 hidden shrink-0 sm:flex"
                aria-label={
                  librariesExpanded
                    ? w('收起知识库快捷目录')
                    : w('展开知识库快捷目录')
                }
                aria-expanded={librariesExpanded}
                onClick={() => setLibrariesExpanded((value) => !value)}
              >
                <ChevronRight
                  className={cn(
                    'size-4 transition-transform',
                    librariesExpanded && 'rotate-90',
                  )}
                />
              </Button>
            </div>
            {librariesExpanded && (
              <div
                className="hidden min-w-0 space-y-0.5 pb-2 pl-3 sm:block"
                aria-label={w('当前团队知识库')}
              >
                {filteredLibraries.map((item) => (
                  <Button
                    key={item.id}
                    variant="ghost"
                    size="sm"
                    className="h-9 w-full min-w-0 justify-start gap-2.5 px-3 text-text-secondary"
                    aria-label={w('进入知识库 {{v0}}', { v0: item.name })}
                    onClick={() => handleOpenLibrary(item.id)}
                  >
                    <BookOpen
                      className="size-4 shrink-0 text-accent-primary"
                      strokeWidth={1.7}
                    />
                    <span
                      className="min-w-0 flex-1 truncate text-left"
                      title={item.name}
                    >
                      {item.name}
                    </span>
                  </Button>
                ))}
                {librarySearch.trim() && !filteredLibraries.length && (
                  <p className="px-3 py-2 text-xs text-text-secondary">
                    {w('未找到知识库') + ' '}
                  </p>
                )}
              </div>
            )}
            <NavigationButton
              {...Navigation[3]}
              active={activeNav === View.IndexTasks}
              onNavigate={navigate}
            />
            <NavigationButton
              {...Navigation[1]}
              active={activeNav === View.Evaluation}
              onNavigate={navigate}
            />
            {featuresEnabled &&
              FeatureNavigation.map((item) => (
                <NavigationButton
                  key={item.view}
                  {...item}
                  active={activeNav === item.view}
                  onNavigate={navigate}
                />
              ))}
            {team?.isMember && (
              <NavigationButton
                {...Navigation[2]}
                active={activeNav === View.Members}
                onNavigate={navigate}
              />
            )}
          </nav>
        </aside>
      )}
      <main className="flex min-w-0 flex-1 flex-col bg-bg-base">
        {(!inLibrary || loading || error) && (
          <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border-button px-5 lg:px-8">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <Layers3 className="size-4 shrink-0 text-text-secondary" />
              <TruncatedText
                className="min-w-0 truncate text-text-secondary"
                tooltip={team?.name}
              >
                {team?.name || WorkspaceBrandName}
              </TruncatedText>
              <ChevronRight className="size-3.5 shrink-0 text-text-disabled" />
              {inLibrary ? (
                <>
                  <Button variant="ghost" size="sm" onClick={handleOverview}>
                    {w('知识库') + ' '}
                  </Button>
                  <ChevronRight className="size-3.5 shrink-0 text-text-disabled" />
                  <TruncatedText
                    className="min-w-0 truncate"
                    tooltip={library?.name}
                  >
                    {library?.name}
                  </TruncatedText>
                  {(view === View.Import || view === View.LibraryMembers) && (
                    <>
                      <ChevronRight className="size-3.5 shrink-0 text-text-disabled" />
                      <span className="shrink-0">
                        {view === View.Import ? w('批量导入') : w('成员与权限')}
                      </span>
                    </>
                  )}
                </>
              ) : (
                <span className="shrink-0 font-medium">
                  {w(
                    Navigation.find((item) => item.view === activeNav)?.label ||
                      '',
                  )}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {(error || loading) && (
                <Badge
                  variant="outline"
                  className="gap-1.5 border-border-button text-xs text-text-secondary"
                >
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      error ? 'bg-state-error' : 'bg-text-disabled',
                    )}
                  />
                  {error ? w('服务不可用') : w('加载中')}
                </Badge>
              )}
            </div>
          </header>
        )}
        <div
          className={cn(
            'min-h-0 flex-1 bg-bg-base',
            inLibrary ? 'overflow-hidden' : 'overflow-y-auto',
          )}
        >
          {!loading && !error && team && library && inLibrary ? (
            view === View.History ? (
              <DocumentHistoryPage
                key={params.get('document')}
                library={library}
                documentId={params.get('document') || ''}
                onBack={closeHistory}
              />
            ) : (
              <LibrarySpace
                key={library.id}
                library={library}
                team={team}
                mode={
                  view === View.Import
                    ? 'import'
                    : view === View.LibraryMembers
                      ? 'members'
                      : view === View.LibraryManage
                        ? 'manage'
                        : 'documents'
                }
                selectedDocumentId={params.get('document') || ''}
                onOverview={handleDocuments}
                onCompilation={handleLibraryCompilation}
                onHistory={handleHistory}
                onLibraries={handleOverview}
                onManage={handleLibraryManage}
                onMembers={handleLibraryMembers}
                onImport={handleImport}
                onOpenDocument={handleOpenDocument}
              />
            )
          ) : (
            <div className="mx-auto flex max-w-[1600px] min-w-0 flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8">
              {loading && (
                <div className="mt-8 text-center text-sm text-text-secondary">
                  {w('正在加载团队和文档库…') + ' '}
                </div>
              )}
              {!loading && error && (
                <div className="rounded-3xl border border-border-button bg-bg-base p-6 space-y-4">
                  <h1 className="text-lg font-semibold">
                    {w('无法加载知识工作台')}
                  </h1>
                  <p
                    role="alert"
                    className="break-words text-sm text-state-error"
                  >
                    {error}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={handleRefresh}>{w('重新连接')}</Button>
                    <Button variant="outline" asLink to="/login">
                      {w('登录工作台') + ' '}
                    </Button>
                  </div>
                </div>
              )}
              {inaccessibleLibrary && (
                <div className="rounded-3xl border border-border-button bg-bg-base p-6 space-y-4">
                  <h1 className="text-lg font-semibold">
                    {w('无法访问此知识库')}
                  </h1>
                  <p className="text-sm text-text-secondary">
                    {w('请联系知识库管理员确认访问权限。') + ' '}
                  </p>
                  <Button variant="outline" onClick={handleOverview}>
                    {w('返回知识库') + ' '}
                  </Button>
                </div>
              )}
              {!loading && !error && !inaccessibleLibrary && !team && (
                <div className="rounded-3xl border border-border-button bg-bg-base p-6 space-y-4">
                  <h1 className="text-lg font-semibold">
                    {w('创建第一个团队')}
                  </h1>
                  <p className="text-sm text-text-secondary">
                    {w('创建团队后，即可新建文档库、添加成员和进行在线评测。') +
                      ' '}
                  </p>
                  <Button
                    variant="accent"
                    className="dark:text-bg-base"
                    onClick={showTeamDialog}
                  >
                    <Plus />
                    {w('新建团队') + ' '}
                  </Button>
                </div>
              )}
              {!loading &&
                !error &&
                !inaccessibleLibrary &&
                team &&
                view === View.Overview && (
                  <Overview
                    key={team.id}
                    team={team}
                    libraries={teamLibraries}
                    search={librarySearch}
                    onSearch={handleLibrarySearch}
                    onCreate={showLibraryDialog}
                    onOpen={handleOpenLibrary}
                  />
                )}
              {!loading && !error && team && view === View.Members && (
                <MembersPage
                  key={team.id}
                  team={team}
                  libraries={teamLibraries}
                />
              )}
              {!loading && !error && team && view === View.IndexTasks && (
                <IndexTasksPage
                  key={team.id}
                  team={team}
                  libraries={teamLibraries}
                  onOpenDocument={handleOpenTaskDocument}
                />
              )}
              {!loading &&
                !error &&
                !inaccessibleLibrary &&
                team &&
                selectedFeature && (
                  <FeaturePage
                    key={`${team.id}:${selectedFeature.mode}`}
                    mode={selectedFeature.mode}
                    team={team}
                    libraries={teamLibraries}
                    libraryId={params.get('library') || ''}
                    compilationDocumentId={
                      params.get('compilation-document') || ''
                    }
                    onLibraryChange={(id) => navigate(selectedFeature.view, id)}
                  />
                )}
              {!loading &&
                !error &&
                !inaccessibleLibrary &&
                team &&
                view === View.Evaluation && (
                  <EvaluationPage
                    key={`${team.id}:${library?.id || ''}`}
                    teamId={team.id}
                    libraries={teamLibraries}
                    initialLibraryId={library?.id}
                  />
                )}
            </div>
          )}
        </div>
      </main>
      {dialog === 'team' && (
        <EntityDialog
          title={w('新建团队')}
          description={w('创建一个独立团队来组织文档库与成员。')}
          nameLabel={w('团队名称')}
          onCreate={handleCreateTeam}
          onClose={closeDialog}
        />
      )}
      {dialog === 'library' && team && canEdit(team) && (
        <EntityDialog
          title={w('新建知识库')}
          description={w('将在 {{v0}} 下创建知识库。', { v0: team.name })}
          nameLabel={w('知识库名称')}
          onCreate={handleCreateLibrary}
          onClose={closeDialog}
        />
      )}
    </div>
  );
}
