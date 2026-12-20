import { w } from '@/locales/workspace-language';
import { SelectWithSearch } from '@/components/originui/select-with-search';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  BookOpen,
  Eye,
  Pencil,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { FormEvent, useState } from 'react';
import { PageHeading } from '../shared/components';
import {
  canAdmin,
  errorMessage,
  Library,
  Member,
  Role,
  RoleLabels,
  Team,
  useWorkspace,
} from '../shared/model';
import message from '@/components/ui/message';
import type { WorkspaceMemberInput } from '@/interfaces/request/knowledge-workspace';

const getRoleOptions = () =>
  [Role.Admin, Role.Editor, Role.Reader].map((role) => ({
    label: w(RoleLabels[role]),
    value: role,
  }));
const RoleDefinitions = [
  {
    role: Role.Admin,
    icon: ShieldCheck,
    description: '管理团队成员、角色及所有文档库',
  },
  {
    role: Role.Editor,
    icon: Pencil,
    description: '创建与管理文档库、导入和查看文档',
  },
  {
    role: Role.Reader,
    icon: Eye,
    description: '查看文档库与文档、进行在线评测',
  },
];

function MemberRow({ member, team }: { member: Member; team: Team }) {
  const changeRole = useWorkspace((state) => state.changeRole);
  const [pending, setPending] = useState(false);
  async function handleRole(value: string) {
    setPending(true);
    try {
      await changeRole(team.id, member.id, value as Role);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <TableRow>
      <TableCell className="py-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-primary/10 text-sm font-medium text-accent-primary">
            {member.name.slice(0, 1)}
          </span>
          <TruncatedText
            className="min-w-0 truncate font-medium"
            tooltip={member.name}
          >
            {member.name}
          </TruncatedText>
        </div>
      </TableCell>
      <TableCell>
        <TruncatedText
          className="truncate text-text-secondary"
          tooltip={member.account}
        >
          {member.account}
        </TruncatedText>
      </TableCell>
      <TableCell>
        <SelectWithSearch
          value={member.role === Role.Owner ? Role.Admin : member.role}
          options={getRoleOptions()}
          onChange={handleRole}
          triggerClassName="w-full max-w-[144px]"
          disabled={pending || !canAdmin(team) || member.role === Role.Owner}
        />
      </TableCell>
      <TableCell>
        <Badge variant="success">{w('已加入')}</Badge>
      </TableCell>
    </TableRow>
  );
}

export function AddMemberDialog({
  scope,
  existingMembers,
  onAdd,
  onClose,
}: {
  scope: '团队' | '知识库';
  existingMembers: Member[];
  onAdd: (member: WorkspaceMemberInput) => Promise<void>;
  onClose: () => void;
}) {
  const [role, setRole] = useState(Role.Editor);
  const [accountMode, setAccountMode] = useState('new');
  const [account, setAccount] = useState('');
  const [nickname, setNickname] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  function handleRole(value: string) {
    setRole(value as Role);
  }
  function handleAccountMode(value: string) {
    setAccountMode(value);
    setPassword('');
    setNickname('');
    setError('');
  }
  function handleNicknameChange(event: React.ChangeEvent<HTMLInputElement>) {
    setNickname(event.target.value);
    setError('');
  }
  function handlePasswordChange(event: React.ChangeEvent<HTMLInputElement>) {
    setPassword(event.target.value);
    setError('');
  }
  function handleAccountChange(event: React.ChangeEvent<HTMLInputElement>) {
    setAccount(event.target.value);
    setError('');
  }
  function handleOpenChange(open: boolean) {
    if (!open && !pending) onClose();
  }
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedAccount = account.trim().toLowerCase();
    if (!normalizedAccount || pending) return;
    if (
      existingMembers.some(
        (member) => member.account.toLowerCase() === normalizedAccount,
      )
    ) {
      setError(
        w(scope === '团队' ? '此账号已有团队角色' : '此账号已有知识库角色'),
      );
      return;
    }
    setPending(true);
    setError('');
    try {
      await onAdd({
        account: normalizedAccount,
        role,
        ...(accountMode === 'new' && { nickname: nickname.trim(), password }),
      });
      onClose();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {w(scope === '团队' ? '添加团队成员' : '添加知识库成员')}
          </DialogTitle>
          <DialogDescription>
            {w(
              scope === '团队'
                ? '创建成员的登录账号，或将已有账号加入当前团队。'
                : '创建成员的登录账号，或将已有账号加入当前知识库。',
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <RadioGroup
            value={accountMode}
            onValueChange={handleAccountMode}
            disabled={pending}
            className="flex flex-wrap gap-5"
            aria-label={w('添加成员方式')}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem id="member-account-new" value="new" />
              <Label htmlFor="member-account-new">{w('新建成员账号')}</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="member-account-existing" value="existing" />
              <Label htmlFor="member-account-existing">
                {w('添加已有账号')}
              </Label>
            </div>
          </RadioGroup>
          {accountMode === 'new' && (
            <label className="block space-y-2 text-sm">
              <span>{w('姓名')}</span>
              <Input
                name="nickname"
                value={nickname}
                onChange={handleNicknameChange}
                required
                maxLength={100}
                disabled={pending}
                placeholder={w('请输入成员姓名')}
              />
            </label>
          )}
          <label className="block space-y-2 text-sm">
            <span>{w('账号')}</span>
            <Input
              name="account"
              value={account}
              onChange={handleAccountChange}
              type="text"
              required
              maxLength={254}
              disabled={pending}
              placeholder={w('请输入成员登录账号')}
            />
          </label>
          {accountMode === 'new' && (
            <label className="block space-y-2 text-sm">
              <span>{w('初始密码')}</span>
              <Input
                name="password"
                type="password"
                value={password}
                onChange={handlePasswordChange}
                autoComplete="new-password"
                required
                minLength={8}
                maxLength={256}
                disabled={pending}
                placeholder={w('至少 8 个字符')}
              />
            </label>
          )}
          <div className="space-y-2 text-sm">
            <label htmlFor="member-role">
              {w(scope === '团队' ? '团队角色' : '知识库角色')}
            </label>
            <SelectWithSearch
              triggerId="member-role"
              value={role}
              options={getRoleOptions()}
              onChange={handleRole}
              triggerClassName="w-full"
              disabled={pending}
            />
          </div>
          {error && (
            <p role="alert" className="break-words text-sm text-state-error">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              {w('取消') + ' '}
            </Button>
            <Button
              type="submit"
              variant="accent"
              className="dark:text-bg-base"
              disabled={
                pending ||
                !account.trim() ||
                (accountMode === 'new' &&
                  (!nickname.trim() || password.length < 8))
              }
              loading={pending}
            >
              {w('添加成员') + ' '}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MembersPage({
  team,
  libraries,
}: {
  team: Team;
  libraries: Library[];
}) {
  const [adding, setAdding] = useState(false);
  const addMember = useWorkspace((state) => state.addMember);
  async function addTeamMember(member: WorkspaceMemberInput) {
    await addMember(team.id, member);
  }
  function openAdd() {
    setAdding(true);
  }
  function closeAdd() {
    setAdding(false);
  }
  return (
    <>
      <PageHeading
        title={w('团队成员与权限')}
        description={w('为当前团队分配成员角色与文档库访问权限。')}
        action={
          canAdmin(team) && (
            <Button
              size="lg"
              variant="accent"
              className="dark:text-bg-base"
              onClick={openAdd}
            >
              <UserPlus />
              {' ' + w('添加成员') + ' '}
            </Button>
          )
        }
      />
      <Card className="grid grid-cols-1 divide-y divide-border-button bg-bg-base shadow-none lg:grid-cols-3 lg:divide-x lg:divide-y-0">
        {RoleDefinitions.map(({ role, icon: Icon, description }) => (
          <div key={role} className="min-w-0 px-5 py-4">
            <div className="flex items-center gap-3">
              <span className="rounded-xl bg-accent-primary/10 p-2 text-accent-primary">
                <Icon className="size-5" />
              </span>
              <h2 className="font-semibold">{w(RoleLabels[role])}</h2>
              <Badge variant="secondary" className="ml-auto">
                {
                  team.members.filter(
                    (member) =>
                      (member.role === Role.Owner
                        ? Role.Admin
                        : member.role) === role,
                  ).length
                }{' '}
                {w('人') + ' '}
              </Badge>
            </div>
            <p className="mt-3 text-xs text-text-secondary leading-5">
              {w(description)}
            </p>
          </div>
        ))}
      </Card>
      <Card className="overflow-hidden bg-bg-base shadow-none">
        <div className="flex items-center gap-2 px-5 py-4">
          <Users className="size-4 text-text-secondary" />
          <h2 className="font-semibold">{w('团队成员')}</h2>
          <Badge variant="secondary">{team.members.length}</Badge>
        </div>
        <Table
          className="min-w-[580px] table-fixed"
          rootClassName="rounded-none"
        >
          <TableHeader>
            <TableRow className="bg-bg-card">
              <TableHead className="h-10 w-[30%]">{w('成员')}</TableHead>
              <TableHead className="h-10 w-[37%]">{w('账号')}</TableHead>
              <TableHead className="h-10 w-[22%]">{w('团队角色')}</TableHead>
              <TableHead className="h-10">{w('状态')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {team.members.map((member) => (
              <MemberRow key={member.id} member={member} team={team} />
            ))}
          </TableBody>
        </Table>
        <p className="border-t border-border-button px-5 py-3 text-xs text-text-secondary">
          {w('管理员可调整成员角色，团队拥有者的管理员角色固定。') + ' '}
        </p>
      </Card>
      <Card className="bg-bg-base p-5 shadow-none">
        <div className="flex items-center gap-2">
          <BookOpen className="size-4 text-text-secondary" />
          <h2 className="font-semibold">{w('文档库归属')}</h2>
          <Badge variant="secondary">{libraries.length}</Badge>
        </div>
        <div className="mt-3 divide-y divide-border-button">
          {libraries.map((library) => (
            <div
              key={library.id}
              className="flex min-w-0 items-center gap-4 py-3 text-sm"
            >
              <BookOpen className="size-4 shrink-0 text-accent-primary" />
              <TruncatedText
                className="min-w-0 flex-1 truncate font-medium"
                tooltip={library.name}
              >
                {library.name}
              </TruncatedText>
              <TruncatedText
                className="max-w-[40%] truncate text-text-secondary"
                tooltip={team.name}
              >
                {team.name}
              </TruncatedText>
            </div>
          ))}
          {!libraries.length && (
            <p className="py-3 text-sm text-text-secondary">
              {w('当前团队没有文档库。') + ' '}
            </p>
          )}
        </div>
      </Card>
      {adding && (
        <AddMemberDialog
          scope="团队"
          existingMembers={team.members}
          onAdd={addTeamMember}
          onClose={closeAdd}
        />
      )}
    </>
  );
}
