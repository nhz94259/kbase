import { w } from '@/locales/workspace-language';
import { SelectWithSearch } from '@/components/originui/select-with-search';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import message from '@/components/ui/message';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { WorkspaceLibraryMember } from '@/interfaces/database/knowledge-workspace';
import type { WorkspaceMemberInput } from '@/interfaces/request/knowledge-workspace';
import { workspaceService } from '@/services/knowledge-workspace-service';
import { useQuery } from '@tanstack/react-query';
import { CircleX, LoaderCircle, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { EmptyState, PageHeading } from '../shared/components';
import { AddMemberDialog } from '../teams/members';
import {
  canAdmin,
  errorMessage,
  type Library,
  Role,
  RoleLabels,
  useWorkspace,
} from '../shared/model';

const getRoleOptions = () =>
  [Role.Admin, Role.Editor, Role.Reader].map((role) => ({
    label: w(RoleLabels[role]),
    value: role,
  }));

function LibraryMemberRow({
  member,
  onRole,
}: {
  member: WorkspaceLibraryMember;
  onRole: (member: WorkspaceLibraryMember, role: Role | null) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const fixed =
    member.team_role === Role.Owner || member.team_role === Role.Admin;
  const value = member.role === Role.Owner ? Role.Admin : member.role;

  async function updateRole(role: Role | null) {
    setPending(true);
    try {
      await onRole(member, role);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  function change(value: string) {
    void updateRole(value as Role);
  }
  function removeMember() {
    if (window.confirm(w('确定移除此成员的知识库访问权限吗？'))) {
      void updateRole(null);
    }
  }

  return (
    <TableRow>
      <TableCell>
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-primary/10 text-xs font-medium text-accent-primary">
            {member.name.slice(0, 1)}
          </span>
          <div className="min-w-0">
            <TruncatedText
              className="truncate font-medium"
              tooltip={member.name}
            >
              {member.name}
            </TruncatedText>
            <TruncatedText
              className="truncate text-xs text-text-secondary"
              tooltip={member.account}
            >
              {member.account}
            </TruncatedText>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <span className="text-sm text-text-secondary">
          {member.team_role ? w(RoleLabels[member.team_role]) : w('知识库成员')}
        </span>
      </TableCell>
      <TableCell>
        <SelectWithSearch
          value={value}
          options={getRoleOptions()}
          onChange={change}
          disabled={fixed || pending}
          triggerClassName="w-full max-w-[170px]"
        />
      </TableCell>
      <TableCell>
        {!member.team_role && (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={removeMember}
          >
            {w('移出知识库') + ' '}
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

export function LibraryMembersPage({ library }: { library: Library }) {
  const userId = useWorkspace((state) => state.user?.id);
  const refreshWorkspace = useWorkspace((state) => state.refresh);
  const [adding, setAdding] = useState(false);
  const members = useQuery({
    queryKey: ['workspace-library-members', userId, library.teamId, library.id],
    queryFn: () =>
      workspaceService.listLibraryMembers(library.teamId, library.id),
    enabled: canAdmin(library),
    gcTime: 0,
  });

  async function refresh() {
    await refreshWorkspace();
    await members.refetch();
  }
  async function addMember(member: WorkspaceMemberInput) {
    await workspaceService.addLibraryMember(library.teamId, library.id, member);
    await refresh();
  }
  async function changeRole(member: WorkspaceLibraryMember, role: Role | null) {
    await workspaceService.changeLibraryRole(
      library.teamId,
      library.id,
      member.id,
      role,
    );
    await refresh();
  }

  if (!canAdmin(library))
    return (
      <EmptyState
        icon={CircleX}
        title={w('暂无管理知识库成员权限')}
        description={w('请联系知识库或团队管理员。')}
      />
    );
  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-5 px-5 py-7 lg:px-8">
      <PageHeading
        title={w('知识库成员与权限')}
        description={w('管理此知识库成员的管理员、编辑和只读权限。')}
        action={
          <Button
            variant="accent"
            className="dark:text-bg-base"
            onClick={() => setAdding(true)}
          >
            <UserPlus />
            {' ' + w('添加成员') + ' '}
          </Button>
        }
      />
      <div className="rounded-md border border-border-button">
        <div className="flex items-center gap-2 border-b border-border-button px-4 py-3">
          <Users className="size-4 text-text-secondary" />
          <span className="font-medium">{w('成员列表')}</span>
          {members.data && (
            <Badge variant="secondary">{members.data.length}</Badge>
          )}
        </div>
        {members.isPending ? (
          <div className="flex items-center gap-2 px-4 py-10 text-sm text-text-secondary">
            <LoaderCircle className="size-4 animate-spin" />
            {' ' + w('正在加载成员…') + ' '}
          </div>
        ) : members.isError ? (
          <EmptyState
            icon={CircleX}
            title={w('无法加载知识库成员')}
            description={errorMessage(members.error)}
            action={
              <Button variant="outline" onClick={() => void members.refetch()}>
                {w('重试') + ' '}
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[35%]">{w('成员')}</TableHead>
                <TableHead>{w('团队角色')}</TableHead>
                <TableHead>{w('知识库角色')}</TableHead>
                <TableHead>{w('操作')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.data.map((member) => (
                <LibraryMemberRow
                  key={member.id}
                  member={member}
                  onRole={changeRole}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      {adding && (
        <AddMemberDialog
          scope="知识库"
          existingMembers={(members.data ?? []).filter(
            (member) =>
              member.library_role ||
              member.team_role === Role.Admin ||
              member.team_role === Role.Owner,
          )}
          onAdd={addMember}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}
