import { LanguageAbbreviation } from '@/constants/common';
import i18n, {
  changeLanguageAsync,
  loadLanguageAsync,
  WorkspaceLanguageStorageKey,
} from '@/locales/config';
import { useTranslation } from 'react-i18next';
import { WorkspaceMessages } from './workspace-messages';

export const WorkspaceLanguages = [
  { code: LanguageAbbreviation.Zh, label: '简体中文', short: '中' },
  { code: LanguageAbbreviation.En, label: 'English', short: 'EN' },
  { code: LanguageAbbreviation.Ko, label: '한국어', short: '한' },
] as const;
export type WorkspaceLanguage = (typeof WorkspaceLanguages)[number]['code'];

const messages = Object.entries(WorkspaceMessages);
i18n.addResourceBundle(
  LanguageAbbreviation.Zh,
  'workspace',
  Object.fromEntries(
    messages.map(([key, [, , chinese]]) => [
      key,
      (chinese ?? key).replace(/知识库/g, '知识文库'),
    ]),
  ),
  true,
  true,
);
i18n.addResourceBundle(
  LanguageAbbreviation.En,
  'workspace',
  Object.fromEntries(messages.map(([key, [english]]) => [key, english])),
  true,
  true,
);
i18n.addResourceBundle(
  LanguageAbbreviation.Ko,
  'workspace',
  Object.fromEntries(messages.map(([key, [, korean]]) => [key, korean])),
  true,
  true,
);

export function w(key: string, values?: Record<string, unknown>): string {
  return i18n.t(key, {
    ns: 'workspace',
    keySeparator: false,
    nsSeparator: false,
    defaultValue: key,
    ...values,
  });
}

export function useWorkspaceLanguage(): WorkspaceLanguage {
  const { i18n: instance } = useTranslation('workspace', {
    useSuspense: false,
  });
  return (
    WorkspaceLanguages.find((language) => language.code === instance.language)
      ?.code ?? LanguageAbbreviation.Zh
  );
}

let languageRequest = 0;
export async function setWorkspaceLanguage(language: WorkspaceLanguage) {
  const request = ++languageRequest;
  await loadLanguageAsync(language);
  if (request !== languageRequest) return;
  await changeLanguageAsync(language, { persist: false });
  if (request === languageRequest)
    localStorage.setItem(WorkspaceLanguageStorageKey, language);
}
