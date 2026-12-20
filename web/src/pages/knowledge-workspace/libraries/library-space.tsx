import { w } from '@/locales/workspace-language';
import { TruncatedText } from '@/components/truncated-text';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import message from '@/components/ui/message';
import type { IDocumentInfo } from '@/interfaces/database/document';
import { cn } from '@/lib/utils';
import {
  createWorkspaceGroup,
  createWorkspaceMarkdown,
  documentRequestError,
  downloadWorkspaceDocument,
  listWorkspaceDocuments,
  readWorkspaceMarkdown,
  updateWorkspaceGroup,
  moveWorkspaceDocument,
  moveWorkspaceDirectoryNode,
} from '@/services/knowledge-workspace-document-service';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useLocalStorageState, useSize } from 'ahooks';
import { downloadFileFromBlob } from '@/utils/file-util';
import {
  BookOpen,
  ChevronLeft,
  CircleX,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  FileText,
  MoreHorizontal,
  Network,
  FolderInput,
  Download,
  Pencil,
  FolderPlus,
  Home,
  History,
  ListTree,
  LockKeyhole,
  KeyRound,
  Plus,
  LoaderCircle,
  RefreshCw,
  Search,
  Upload,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { useBlocker } from 'react-router';
import type { TreeApi } from 'react-arborist';
import { EmptyState, EntityDialog } from '../shared/components';
import { MarkdownDocumentEditor } from '../documents/markdown-document';
import { DocumentReader } from '../documents/document-reader';
import { LibraryMembersPage } from './library-members';
import { LibraryTokensDialog } from './library-tokens';
import { DirectoryDialog, type DirectoryAction } from './directory-dialog';
import {
  buildDirectory,
  DirectoryTree,
  isMenuKey,
  type DirectoryMenuEvent,
  type DirectoryMenuTarget,
  type DirectoryNodeMove,
  type DirectoryNode,
} from './directory-tree';
import { DocumentList } from '../documents/document-list';
import {
  belongsToScope,
  ImportStatus,
  useImportQueue,
} from '../ingestion/import-state';
import { ImportPage } from '../ingestion/import-page';
import { LibraryHome } from './library-home';
import { WorkspaceBrandLogo } from '../shared/brand';
import {
  canAdmin,
  canEdit,
  type Library,
  type Team,
  useWorkspace,
} from '../shared/model';

const DirectoryPageSize = 200;
const DirectoryMinimumWidth = 220;
const DirectoryMaximumWidth = 600;
const ReadingMinimumWidth = 360;
const DirectoryWidthStorageKey = 'kbase-library-directory-width';

const LibrarySpaceKeys = {
  directory: (userId: string, library: Library, search: string) =>
    [
      'workspace-directory',
      userId,
      library.teamId,
      library.id,
      search,
    ] as const,
  document: (userId: string, library: Library, documentId: string) =>
    [
      'workspace-document',
      userId,
      library.teamId,
      library.id,
      documentId,
    ] as const,
  markdown: (
    userId: string,
    library: Library,
    document: IDocumentInfo | null | undefined,
  ) =>
    [
      'workspace-markdown',
      userId,
      library.teamId,
      library.id,
      document?.id,
      document?.revision,
    ] as const,
};

type Creation = { kind: 'group' | 'document'; parentPath: string };

type DirectoryMenuState = {
  target: DirectoryMenuTarget;
  x: number;
  y: number;
  opener: HTMLElement;
};

const RootMenuTarget: DirectoryMenuTarget = { parentPath: '' };

function DirectoryContextMenu({
  menu,
  onClose,
  onCreate,
  onAction,
  onImport,
  onCompilation,
  onHistory,
  editable,
  downloading,
  onDownload,
}: {
  menu?: DirectoryMenuState;
  onClose: () => void;
  onCreate: (creation: Creation) => void;
  onAction: (action: DirectoryAction) => void;
  onImport: () => void;
  onCompilation: (id: string) => void;
  onHistory: (id: string) => void;
  editable: boolean;
  downloading: boolean;
  onDownload: (file: { id: string; name: string }) => void;
}) {
  const restoreFocus = useRef(true);
  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (menu) {
      openerRef.current = menu.opener;
      restoreFocus.current = true;
    }
  }, [menu]);
  function create(kind: Creation['kind']) {
    if (!menu) return;
    restoreFocus.current = false;
    menu.target.expand?.();
    onCreate({ kind, parentPath: menu.target.parentPath });
  }
  function editLocation() {
    if (!menu?.target.action) return;
    restoreFocus.current = false;
    onAction(menu.target.action);
  }
  function importDocuments() {
    restoreFocus.current = false;
    onImport();
  }
  function downloadOriginal() {
    if (menu?.target.file) onDownload(menu.target.file);
  }
  function openCompilation() {
    if (menu?.target.file) {
      restoreFocus.current = false;
      onCompilation(menu.target.file.id);
    }
  }
  function openHistory() {
    if (menu?.target.file) {
      restoreFocus.current = false;
      onHistory(menu.target.file.id);
    }
  }
  function handleOpenChange(open: boolean) {
    if (!open) onClose();
  }
  function handleCloseAutoFocus(event: Event) {
    event.preventDefault();
    if (restoreFocus.current) openerRef.current?.focus({ preventScroll: true });
    restoreFocus.current = true;
  }
  function handleInteractOutside() {
    restoreFocus.current = false;
  }
  return (
    <DropdownMenu open={!!menu} onOpenChange={handleOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden
          tabIndex={-1}
          type="button"
          className="pointer-events-none fixed size-px opacity-0"
          style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={2}
        collisionPadding={8}
        className="min-w-44 !animate-none"
        onInteractOutside={handleInteractOutside}
        onCloseAutoFocus={handleCloseAutoFocus}
      >
        {editable && (
          <>
            <DropdownMenuItem
              justifyBetween={false}
              onSelect={() => create('document')}
            >
              <FileText />
              {' ' + w('新建文档') + ' '}
            </DropdownMenuItem>
            <DropdownMenuItem
              justifyBetween={false}
              onSelect={() => create('group')}
            >
              <FolderPlus />
              {' ' + w('新建分组') + ' '}
            </DropdownMenuItem>
          </>
        )}
        {editable && menu?.target.action && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem justifyBetween={false} onSelect={editLocation}>
              {menu.target.action.kind === 'group' ? (
                <>
                  <Pencil />
                  {' ' + w('重命名或移动分组') + ' '}
                </>
              ) : (
                <>
                  <FolderInput />
                  {' ' + w('移动文档') + ' '}
                </>
              )}
            </DropdownMenuItem>
          </>
        )}
        {menu?.target.file && (
          <>
            <DropdownMenuItem justifyBetween={false} onSelect={openHistory}>
              <History />
              {w('查看历史版本')}
            </DropdownMenuItem>
            <DropdownMenuItem justifyBetween={false} onSelect={openCompilation}>
              <Network />
              {w('查看编译结果')}
            </DropdownMenuItem>
            <DropdownMenuItem
              justifyBetween={false}
              disabled={downloading}
              onSelect={downloadOriginal}
            >
              <Download />
              {' ' + w('下载原文件') + ' '}
            </DropdownMenuItem>
          </>
        )}
        {editable && menu && !menu.target.action && (
          <DropdownMenuItem justifyBetween={false} onSelect={importDocuments}>
            <Upload />
            {' ' + w('导入文档') + ' '}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function LibrarySpace({
  library,
  team,
  mode,
  selectedDocumentId,
  onOverview,
  onCompilation,
  onHistory,
  onLibraries,
  onManage,
  onMembers,
  onImport,
  onOpenDocument,
}: {
  library: Library;
  team: Team;
  mode: 'documents' | 'import' | 'members' | 'manage';
  selectedDocumentId: string;
  onOverview: () => void;
  onHistory: (id: string) => void;
  onCompilation: (id: string) => void;
  onLibraries: () => void;
  onManage: () => void;
  onMembers: () => void;
  onImport: () => void;
  onOpenDocument: (id: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [showTokens, setShowTokens] = useState(false);
  const [creation, setCreation] = useState<Creation>();
  const [directoryMenu, setDirectoryMenu] = useState<DirectoryMenuState>();
  const [directoryAction, setDirectoryAction] = useState<DirectoryAction>();
  const [editingId, setEditingId] = useState('');
  const [moving, setMoving] = useState(false);
  const layoutRef = useRef<HTMLDivElement>(null);
  const layoutSize = useSize(layoutRef);
  const [preferredDirectoryWidth, setPreferredDirectoryWidth] =
    useLocalStorageState<number | undefined>(DirectoryWidthStorageKey);
  const [resizingWidth, setResizingWidth] = useState<number>();
  const directoryDrag = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    width: number;
  }>();
  const layoutWidth = layoutSize?.width || window.innerWidth;
  const maximumDirectoryWidth = Math.max(
    DirectoryMinimumWidth,
    Math.min(DirectoryMaximumWidth, layoutWidth - ReadingMinimumWidth - 1),
  );
  const defaultDirectoryWidth = layoutWidth >= 1280 ? 300 : 268;
  function clampDirectoryWidth(width: number) {
    return Math.round(
      Math.min(maximumDirectoryWidth, Math.max(DirectoryMinimumWidth, width)),
    );
  }
  const directoryWidth = clampDirectoryWidth(
    resizingWidth ??
      (Number.isFinite(preferredDirectoryWidth)
        ? preferredDirectoryWidth!
        : defaultDirectoryWidth),
  );
  function startDirectoryResize(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || directoryDrag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    directoryDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: directoryWidth,
      width: directoryWidth,
    };
    setResizingWidth(directoryWidth);
  }
  function resizeDirectory(event: PointerEvent<HTMLDivElement>) {
    const drag = directoryDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.width = clampDirectoryWidth(
      drag.startWidth + event.clientX - drag.startX,
    );
    setResizingWidth(drag.width);
  }
  function finishDirectoryResize(event: PointerEvent<HTMLDivElement>) {
    const drag = directoryDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    directoryDrag.current = undefined;
    setPreferredDirectoryWidth(drag.width);
    setResizingWidth(undefined);
  }
  function resetDirectoryWidth() {
    setPreferredDirectoryWidth(undefined);
  }
  function resizeDirectoryWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const widths: Record<string, number> = {
      ArrowLeft: directoryWidth - 20,
      ArrowRight: directoryWidth + 20,
      Home: DirectoryMinimumWidth,
      End: maximumDirectoryWidth,
    };
    const next = widths[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setPreferredDirectoryWidth(clampDirectoryWidth(next));
  }
  const treeRef = useRef<TreeApi<DirectoryNode> | undefined | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const locateRef = useRef('');
  const dirtyRef = useRef(false);
  const changeDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
  }, []);
  const refreshWorkspace = useWorkspace((state) => state.refresh);
  const userId = useWorkspace((state) => state.user?.id) ?? '';
  const entries = useImportQueue((state) => state.entries);
  const importing = entries.some(
    (entry) =>
      belongsToScope(entry, {
        userId,
        teamId: team.id,
        libraryId: library.id,
      }) && entry.status === ImportStatus.Running,
  );
  const editable = canEdit(library);
  const download = useMutation({
    mutationFn: async (file: { id: string; name: string }) => {
      const blob = await downloadWorkspaceDocument(
        team.id,
        library.id,
        file.id,
      );
      downloadFileFromBlob(blob, file.name);
    },
    onError: (error) => message.error(documentRequestError(error)),
  });
  const directory = useInfiniteQuery({
    queryKey: LibrarySpaceKeys.directory(userId, library, search.trim()),
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      listWorkspaceDocuments(team.id, library.id, {
        page: pageParam,
        page_size: DirectoryPageSize,
        keywords: search.trim() || undefined,
      }),
    getNextPageParam: (lastPage, pages) =>
      lastPage.docs.length &&
      pages.reduce((n, page) => n + page.docs.length, 0) < lastPage.total
        ? pages.length + 1
        : undefined,
    enabled: !!userId,
    refetchInterval: (query) =>
      importing || query.state.data?.pages.some((page) => page.has_active_tasks)
        ? 2500
        : false,
    gcTime: 0,
  });
  const selected = useQuery({
    queryKey: LibrarySpaceKeys.document(userId, library, selectedDocumentId),
    queryFn: async () =>
      (
        await listWorkspaceDocuments(team.id, library.id, {
          id: selectedDocumentId,
          page_size: 1,
        })
      ).docs[0] ?? null,
    enabled: !!userId && !!selectedDocumentId && mode === 'documents',
    refetchOnWindowFocus: editingId !== selectedDocumentId,
    refetchInterval: (query) =>
      editingId !== selectedDocumentId &&
      (importing ||
        ['CREATED', 'SCHEDULED', 'RUNNING', 'STOPPING'].includes(
          query.state.data?.ingestion_status ?? '',
        ))
        ? 2500
        : false,
    gcTime: 0,
  });
  const documents = useMemo(
    () => [
      ...new Map(
        directory.data?.pages
          .flatMap((page) => page.docs)
          .map((document) => [document.id, document]),
      ).values(),
    ],
    [directory.data],
  );
  const groups =
    directory.data?.pages[0]?.directory_paths ??
    directory.data?.pages[0]?.groups;
  const order = directory.data?.pages[0]?.directory_order;
  const tree = useMemo(
    () =>
      buildDirectory(
        documents,
        (groups ?? []).filter(
          (path) =>
            !search.trim() ||
            path.toLowerCase().includes(search.trim().toLowerCase()),
        ),
        order ?? {},
      ),
    [documents, groups, search, order],
  );
  const authored = useQuery({
    queryKey: LibrarySpaceKeys.markdown(userId, library, selected.data),
    queryFn: () =>
      readWorkspaceMarkdown(team.id, library.id, selectedDocumentId),
    enabled:
      mode === 'documents' &&
      (!!selected.data?.authored ||
        (!!selected.data?.text_editable && editingId === selectedDocumentId)),
    refetchOnWindowFocus: false,
    gcTime: 0,
  });

  const blocker = useBlocker(() => dirtyRef.current);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(w('有未保存的修改，确定离开吗？'))) {
      changeDirty(false);
      blocker.proceed();
    } else {
      blocker.reset();
    }
  }, [blocker, changeDirty]);

  function leaveEditor() {
    if (dirtyRef.current && !window.confirm(w('有未保存的修改，确定离开吗？')))
      return false;
    setEditingId('');
    changeDirty(false);
    return true;
  }

  function navigateDocument(id: string) {
    if (leaveEditor()) onOpenDocument(id);
  }

  function navigateOverview() {
    if (leaveEditor()) onOverview();
  }
  function navigateCompilation(id: string) {
    if (leaveEditor()) onCompilation(id);
  }
  function navigateHistory(id: string) {
    if (leaveEditor()) onHistory(id);
  }
  function openTokens() {
    setShowTokens(true);
  }
  function closeTokens() {
    setShowTokens(false);
  }
  function navigateMembers() {
    if (leaveEditor()) onMembers();
  }
  function navigateManage() {
    if (leaveEditor()) onManage();
  }
  function navigateLibraries() {
    if (leaveEditor()) onLibraries();
  }

  function navigateImport() {
    if (leaveEditor()) onImport();
  }

  function openDirectoryMenu(
    event: DirectoryMenuEvent,
    target: DirectoryMenuTarget,
  ) {
    if (!editable && !target.file) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    const opener =
      event.target instanceof Element
        ? (event.target.closest('button') ?? event.currentTarget)
        : event.currentTarget;
    const atPointer =
      event.type === 'contextmenu' &&
      'clientX' in event &&
      (event.clientX !== 0 || event.clientY !== 0);
    setDirectoryMenu({
      target,
      opener,
      x: atPointer ? event.clientX : bounds.left,
      y: atPointer ? event.clientY : bounds.bottom,
    });
  }
  function openRootMenu(event: DirectoryMenuEvent) {
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('input, textarea, [contenteditable]')
    )
      return;
    openDirectoryMenu(event, RootMenuTarget);
  }
  function handleRootMenuKey(event: KeyboardEvent<HTMLElement>) {
    if (isMenuKey(event)) openRootMenu(event);
  }
  function closeDirectoryMenu() {
    setDirectoryMenu(undefined);
  }
  function openCreation(next: Creation) {
    if (leaveEditor()) setCreation(next);
  }

  function openDirectoryAction(action: DirectoryAction) {
    if (leaveEditor()) setDirectoryAction(action);
  }

  async function handleTreeMove(move: DirectoryNodeMove) {
    if (moving || !leaveEditor()) return;
    setMoving(true);
    try {
      await moveWorkspaceDirectoryNode(team.id, library.id, move);
      await directory.refetch();
      if (selectedDocumentId) await selected.refetch();
      await refreshWorkspace();
    } catch (error) {
      message.error(documentRequestError(error));
      await directory.refetch();
    } finally {
      setMoving(false);
    }
  }

  async function handleDirectoryAction(name: string, path: string) {
    if (!directoryAction) return;
    try {
      if (directoryAction.kind === 'group') {
        await updateWorkspaceGroup(
          team.id,
          library.id,
          directoryAction.path,
          name,
          path,
        );
      } else {
        await moveWorkspaceDocument(
          team.id,
          library.id,
          directoryAction.id,
          path,
        );
      }
      setDirectoryAction(undefined);
      setSearch('');
      await directory.refetch();
      if (selectedDocumentId) await selected.refetch();
      await refreshWorkspace();
    } catch (error) {
      throw new Error(documentRequestError(error));
    }
  }

  async function handleCreate(name: string) {
    if (!creation) return;
    try {
      if (creation.kind === 'group') {
        await createWorkspaceGroup(
          team.id,
          library.id,
          name,
          creation.parentPath,
        );
      } else {
        const document = await createWorkspaceMarkdown(
          team.id,
          library.id,
          name,
          creation.parentPath,
        );
        setEditingId(document.id);
        onOpenDocument(document.id);
      }
      setCreation(undefined);
      setSearch('');
      await directory.refetch();
      await refreshWorkspace();
    } catch (error) {
      throw new Error(documentRequestError(error));
    }
  }

  async function handleSaved() {
    setEditingId('');
    changeDirty(false);
    await selected.refetch();
    await directory.refetch();
    await refreshWorkspace();
  }
  const refreshDirectory = directory.refetch;
  useEffect(() => {
    void refreshDirectory();
  }, [mode, refreshDirectory]);

  function handleSearch(event: React.ChangeEvent<HTMLInputElement>) {
    setSearch(event.target.value);
  }
  function loadMore() {
    void directory.fetchNextPage();
  }
  function refresh() {
    void directory.refetch();
  }
  function locateCurrentDocument() {
    if (!selectedDocumentId) return;
    if (
      !search &&
      documents.some((document) => document.id === selectedDocumentId)
    ) {
      void treeRef.current?.scrollTo('d:' + selectedDocumentId);
      return;
    }
    locateRef.current = selectedDocumentId;
    if (search) setSearch('');
    else if (directory.hasNextPage) void directory.fetchNextPage();
  }
  useEffect(() => {
    const id = locateRef.current;
    if (!id || search || directory.isFetching) return;
    if (documents.some((document) => document.id === id)) {
      locateRef.current = '';
      void treeRef.current?.scrollTo('d:' + id);
    } else if (directory.hasNextPage && !directory.isError) {
      void directory.fetchNextPage();
    } else {
      locateRef.current = '';
    }
  }, [documents, directory, search]);
  useEffect(() => {
    function focusSearch(event: globalThis.KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  return (
    <div
      ref={layoutRef}
      className="flex h-full min-h-0 min-w-0 flex-col bg-bg-base md:flex-row"
    >
      <aside
        className="flex max-h-72 min-h-0 w-full shrink-0 flex-col border-b border-border-button bg-bg-base md:h-full md:max-h-none md:w-[var(--k-directory-width)] md:border-b-0"
        style={
          { '--k-directory-width': `${directoryWidth}px` } as CSSProperties
        }
        aria-label={w('知识库目录')}
        onContextMenu={editable ? openRootMenu : undefined}
      >
        <div className="shrink-0 border-b border-border-button px-3 pb-3 pt-2.5">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 max-w-full justify-start gap-1 px-1 text-text-secondary"
            onClick={navigateLibraries}
          >
            <img
              src={WorkspaceBrandLogo}
              alt="K"
              className="size-[21px] shrink-0"
            />
            <ChevronLeft className="size-3.5 shrink-0" />
            <span
              className="min-w-0 truncate"
              title={w('返回 {{v0}} 知识库', { v0: team.name })}
            >
              {w('知识库 ·') + ' '}
              {team.name}
            </span>
          </Button>
          <div className="my-2 flex min-w-0 items-center gap-2 px-1">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-primary/10 text-accent-primary">
              <BookOpen className="size-5" strokeWidth={1.7} />
            </span>
            <TruncatedText
              className="min-w-0 flex-1 truncate text-base font-semibold"
              tooltip={library.name}
            >
              {library.name}
            </TruncatedText>
            <LockKeyhole
              className="size-3.5 shrink-0 text-text-secondary"
              aria-label={w('仅授权成员可访问')}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={w('知识库操作')}
                  title={w('知识库操作')}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-40">
                <DropdownMenuItem
                  onSelect={navigateManage}
                  justifyBetween={false}
                >
                  <ListTree />
                  {' ' + w('文档管理') + ' '}
                </DropdownMenuItem>
                {canAdmin(library) && (
                  <DropdownMenuItem
                    onSelect={navigateMembers}
                    justifyBetween={false}
                  >
                    <Users />
                    {' ' + w('成员与权限') + ' '}
                  </DropdownMenuItem>
                )}
                {canAdmin(library) && (
                  <DropdownMenuItem
                    onSelect={openTokens}
                    justifyBetween={false}
                  >
                    <KeyRound />
                    {w('API Token 管理')}
                  </DropdownMenuItem>
                )}
                {editable && (
                  <DropdownMenuItem
                    onSelect={navigateImport}
                    justifyBetween={false}
                  >
                    <Upload />
                    {' ' + w('导入文档') + ' '}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-3">
          <Input
            ref={searchRef}
            aria-label={w('搜索文档目录')}
            placeholder={w('搜索文档')}
            prefix={
              <span className="flex items-center pl-2">
                <Search className="size-4 text-text-secondary" />
              </span>
            }
            suffix={
              <kbd className="mr-1.5 hidden text-[10px] text-text-disabled xl:inline">
                ⌘ J
              </kbd>
            }
            rootClassName="min-w-0 flex-1"
            className="h-9 rounded-lg bg-bg-card text-sm"
            value={search}
            onChange={handleSearch}
          />
          {editable && (
            <Button
              variant="outline"
              size="icon"
              className="size-9 shrink-0"
              aria-label={w('目录操作')}
              aria-haspopup="menu"
              title={w('新建或导入')}
              onClick={openRootMenu}
            >
              <Plus className="size-4" />
            </Button>
          )}
        </div>
        <div className="shrink-0 px-3">
          <Button
            variant="ghost"
            className={cn(
              'h-9 w-full justify-start gap-2.5',
              mode === 'documents' &&
                !selectedDocumentId &&
                'bg-bg-card font-medium text-text-primary',
            )}
            onClick={navigateOverview}
            aria-current={
              mode === 'documents' && !selectedDocumentId ? 'page' : undefined
            }
          >
            <Home className="size-4" />
            {' ' + w('首页') + ' '}
          </Button>
        </div>
        <div className="flex shrink-0 items-center justify-between px-4 pb-1 pt-4 text-sm font-medium text-text-secondary">
          <span className="flex items-center gap-2">
            <ListTree className="size-4" />
            {' ' + w('目录') + ' '}
          </span>
          <div className="flex items-center gap-0.5">
            {selectedDocumentId && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={w('定位当前文档')}
                title={w('定位当前文档')}
                onClick={locateCurrentDocument}
              >
                <Crosshair className="size-4" />
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={w('目录展开与刷新')}
                  title={w('目录操作')}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  justifyBetween={false}
                  onSelect={() => treeRef.current?.openAll()}
                >
                  <ChevronsUpDown />
                  {' ' + w('展开全部') + ' '}
                </DropdownMenuItem>
                <DropdownMenuItem
                  justifyBetween={false}
                  onSelect={() => treeRef.current?.closeAll()}
                >
                  <ChevronsDownUp />
                  {' ' + w('折叠全部') + ' '}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem justifyBetween={false} onSelect={refresh}>
                  <RefreshCw />
                  {' ' + w('刷新目录') + ' '}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <nav
          className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pb-4"
          aria-label={w('文档目录')}
          onKeyDown={editable ? handleRootMenuKey : undefined}
          tabIndex={editable ? 0 : undefined}
        >
          {directory.isPending ? (
            <p className="px-3 py-3 text-xs text-text-secondary">
              {w('正在加载目录…') + ' '}
            </p>
          ) : directory.isError ? (
            <p className="break-words px-3 py-3 text-xs text-state-error">
              {documentRequestError(directory.error)}
            </p>
          ) : tree.length ? (
            <DirectoryTree
              treeRef={treeRef}
              nodes={tree}
              selectedId={selectedDocumentId}
              editable={editable}
              canDrag={
                editable && !moving && !search.trim() && !directory.hasNextPage
              }
              search={search.trim()}
              onOpenDocument={navigateDocument}
              onMenu={openDirectoryMenu}
              onMove={handleTreeMove}
            />
          ) : (
            <p className="px-3 py-5 text-center text-sm text-text-secondary">
              {search
                ? w('未找到文档')
                : editable
                  ? w('右键新建文档或分组')
                  : w('暂无文档')}
            </p>
          )}
          {directory.hasNextPage && (
            <Button
              variant="ghost"
              className="mt-2 w-full text-xs"
              onClick={loadMore}
              loading={directory.isFetchingNextPage}
            >
              {w('加载更多（')}
              {documents.length} / {directory.data?.pages[0]?.total}）
            </Button>
          )}
        </nav>
      </aside>
      <div
        role="separator"
        aria-label={w('调整目录宽度')}
        aria-orientation="vertical"
        aria-valuemin={DirectoryMinimumWidth}
        aria-valuemax={maximumDirectoryWidth}
        aria-valuenow={directoryWidth}
        tabIndex={0}
        title={w('拖拽调整目录宽度，双击恢复默认')}
        className="relative z-20 hidden w-px shrink-0 cursor-ew-resize touch-none select-none bg-border-button outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-3 after:-translate-x-1/2 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-border-button md:block"
        onPointerDown={startDirectoryResize}
        onPointerMove={resizeDirectory}
        onPointerUp={finishDirectoryResize}
        onPointerCancel={finishDirectoryResize}
        onLostPointerCapture={finishDirectoryResize}
        onDoubleClick={resetDirectoryWidth}
        onKeyDown={resizeDirectoryWithKeyboard}
      />
      <section className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-bg-base">
        {mode === 'members' ? (
          <LibraryMembersPage key={library.id} library={library} />
        ) : mode === 'import' ? (
          <div className="mx-auto flex max-w-[1200px] min-w-0 flex-col gap-5 px-5 py-7 lg:px-8">
            <ImportPage
              library={library}
              team={team}
              onDocuments={onOverview}
            />
          </div>
        ) : selectedDocumentId ? (
          selected.isPending ? (
            <div className="flex items-center justify-center gap-2 p-12 text-sm text-text-secondary">
              <LoaderCircle className="size-4 animate-spin" />
              {' ' + w('正在读取文档…') + ' '}
            </div>
          ) : selected.isError || !selected.data ? (
            <EmptyState
              icon={CircleX}
              title={w('无法打开文档')}
              description={
                selected.isError
                  ? documentRequestError(selected.error)
                  : w('该文档不存在或已不可访问。')
              }
              action={
                <Button variant="outline" onClick={navigateOverview}>
                  {w('返回首页') + ' '}
                </Button>
              }
            />
          ) : (selected.data.authored || editingId === selected.data.id) &&
            (authored.isPending || authored.isError) ? (
            <EmptyState
              icon={authored.isError ? CircleX : FileText}
              title={authored.isError ? w('无法读取正文') : w('正在读取正文…')}
              description={
                authored.isError ? documentRequestError(authored.error) : ''
              }
              action={
                authored.isError &&
                editingId && (
                  <Button variant="outline" onClick={leaveEditor}>
                    {w('返回阅读') + ' '}
                  </Button>
                )
              }
            />
          ) : editingId === selected.data.id && authored.data && editable ? (
            <MarkdownDocumentEditor
              key={`${selected.data.id}-${authored.data.revision}`}
              library={library}
              documentId={selected.data.id}
              initial={authored.data}
              plainText={
                !selected.data.authored &&
                !['md', 'markdown'].includes(selected.data.suffix.toLowerCase())
              }
              fixedTitle={!selected.data.authored}
              onDirtyChange={changeDirty}
              onSaved={handleSaved}
              onCancel={leaveEditor}
            />
          ) : (
            <DocumentReader
              key={selected.data.id}
              library={library}
              document={selected.data}
              userId={userId}
              authoredMarkdown={
                selected.data.authored ? authored.data : undefined
              }
              onEdit={
                editable &&
                (selected.data.authored || selected.data.text_editable)
                  ? () => setEditingId(selected.data!.id)
                  : undefined
              }
            />
          )
        ) : mode === 'manage' ? (
          <div className="mx-auto flex max-w-[1320px] min-w-0 flex-col gap-6 px-5 py-7 lg:px-8">
            <DocumentList
              library={library}
              team={team}
              onImport={navigateImport}
              onOpenDocument={navigateDocument}
            />
          </div>
        ) : (
          <LibraryHome
            library={library}
            tree={tree}
            summary={directory.data?.pages[0]?.summary}
            loading={directory.isPending}
            error={
              directory.isError
                ? documentRequestError(directory.error)
                : undefined
            }
            hasMore={!!directory.hasNextPage}
            loadingMore={directory.isFetchingNextPage}
            onMore={loadMore}
            onRefresh={refresh}
            onOpenDocument={navigateDocument}
            onManage={navigateManage}
          />
        )}
      </section>
      <DirectoryContextMenu
        menu={directoryMenu}
        onClose={closeDirectoryMenu}
        onCreate={openCreation}
        onAction={openDirectoryAction}
        onImport={navigateImport}
        onCompilation={navigateCompilation}
        onHistory={navigateHistory}
        editable={editable}
        downloading={download.isPending}
        onDownload={download.mutate}
      />
      {showTokens && canAdmin(library) && (
        <LibraryTokensDialog
          key={library.id}
          library={library}
          onClose={closeTokens}
        />
      )}
      {directoryAction && (
        <DirectoryDialog
          action={directoryAction}
          paths={groups ?? []}
          onSave={handleDirectoryAction}
          onClose={() => setDirectoryAction(undefined)}
        />
      )}
      {creation && (
        <EntityDialog
          title={creation.kind === 'group' ? w('新建分组') : w('新建文档')}
          description={
            creation.parentPath
              ? w('创建在 {{v0}} 下', { v0: creation.parentPath })
              : w('创建在知识库根目录下')
          }
          nameLabel={creation.kind === 'group' ? w('分组名称') : w('文档标题')}
          showDescription={false}
          onCreate={handleCreate}
          onClose={() => setCreation(undefined)}
        />
      )}
    </div>
  );
}
