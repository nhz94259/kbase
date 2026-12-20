import { w, useWorkspaceLanguage } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { workspaceService } from '@/services/knowledge-workspace-service';
import authorizationUtil from '@/utils/authorization-util';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { WorkspaceBrandLogo, WorkspaceBrandName } from '../shared/brand';
import { errorMessage } from '../shared/model';

export default function WorkspaceLogin() {
  const language = useWorkspaceLanguage();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const [params] = useSearchParams();

  function changeAccount(event: ChangeEvent<HTMLInputElement>) {
    setAccount(event.target.value);
  }
  function changePassword(event: ChangeEvent<HTMLInputElement>) {
    setPassword(event.target.value);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { user, authorization } = await workspaceService.login(
        account.trim(),
        password,
      );
      authorizationUtil.saveLoginCredentials({
        authorization,
        token: user.access_token,
        userInfo: JSON.stringify({
          name: user.nickname,
          account: user.account,
        }),
      });
      const target = params.get('returnTo');
      navigate(
        target?.startsWith('/knowledge-workspace?')
          ? target
          : '/knowledge-workspace',
        { replace: true },
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main
      lang={language}
      className="flex h-full min-h-screen items-center justify-center bg-bg-card px-5 text-text-primary"
    >
      <Card className="w-full max-w-md space-y-6 bg-bg-base p-8">
        <div className="flex items-center gap-3">
          <img src={WorkspaceBrandLogo} alt="" className="size-10" />
          <div>
            <h1 className="text-xl font-semibold">{WorkspaceBrandName}</h1>
            <p className="text-sm text-text-secondary">
              {w('知识库与召回评测')}
            </p>
          </div>
        </div>
        <div>
          <h2 className="text-lg font-semibold">{w('登录工作台')}</h2>
          <p className="mt-1 text-sm text-text-secondary">
            {w('管理团队、文档库并进行知识召回评测。') + ' '}
          </p>
        </div>
        <form className="space-y-4" onSubmit={submit}>
          <div className="space-y-2">
            <Label htmlFor="workspace-account">{w('账号')}</Label>
            <Input
              id="workspace-account"
              type="text"
              value={account}
              onChange={changeAccount}
              autoComplete="username"
              placeholder={w('请输入账号')}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="workspace-password">{w('密码')}</Label>
            <Input
              id="workspace-password"
              type="password"
              value={password}
              onChange={changePassword}
              required
              autoComplete="current-password"
            />
          </div>
          {error && (
            <p role="alert" className="break-words text-sm text-state-error">
              {error}
            </p>
          )}
          <Button
            type="submit"
            variant="accent"
            className="w-full dark:text-bg-base"
            disabled={busy}
          >
            {busy ? w('请稍候…') : w('登录')}
          </Button>
        </form>
        <p className="text-center text-sm text-text-secondary">
          {w('如需账号，请联系团队管理员。') + ' '}
        </p>
      </Card>
    </main>
  );
}
