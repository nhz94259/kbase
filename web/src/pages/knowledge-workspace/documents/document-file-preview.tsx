import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import { IDocumentInfo } from '@/interfaces/database/document';
import {
  downloadWorkspaceDocument,
  downloadDocumentRevision,
  documentRequestError,
} from '@/services/knowledge-workspace-document-service';
import { decodeBlobText } from '@/utils/file-util';
import { useQuery } from '@tanstack/react-query';
import { FileText, LoaderCircle } from 'lucide-react';
import Papa from 'papaparse';
import { lazy, Suspense, useEffect, useState } from 'react';
import { EmptyState } from '../shared/components';
import { MarkdownBody } from './markdown-document';
import type { Library } from '../shared/model';

const DocPreviewer = lazy(() =>
  import('@/components/document-preview/doc-preview').then((m) => ({
    default: m.DocPreviewer,
  })),
);
const MaxInlineBytes = 20 * 1024 * 1024;
const RowsPerPage = 100;
const ColumnsPerPage = 40;
const TextPageLength = 80_000;
const TextExtensions = ['txt', 'md', 'markdown', 'json'];
const ImageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];
const TableExtensions = ['csv', 'tsv', 'xlsx'];

export function supportsOriginalPreview(
  document: Pick<IDocumentInfo, 'size' | 'suffix'>,
) {
  return (
    document.size <= MaxInlineBytes &&
    [
      ...TextExtensions,
      ...TableExtensions,
      ...ImageExtensions,
      'pdf',
      'docx',
    ].includes(document.suffix.toLowerCase())
  );
}

type Sheet = { name: string; rows: string[][] };
type PreviewContent =
  | { kind: 'table'; sheets: Sheet[] }
  | { kind: 'text'; text: string; markdown: boolean }
  | { kind: 'file'; blob: Blob; extension: string };

async function readFile(
  blob: Blob,
  extension: string,
): Promise<PreviewContent> {
  if (extension === 'csv' || extension === 'tsv') {
    const text = await decodeBlobText(blob);
    const result = Papa.parse<string[]>(text, {
      delimiter: extension === 'tsv' ? '\t' : '',
      skipEmptyLines: 'greedy',
    });
    if (result.errors.some((error) => error.type === 'Quotes')) {
      throw new Error(w('表格文件格式无法读取'));
    }
    return { kind: 'table', sheets: [{ name: w('表格'), rows: result.data }] };
  }
  if (extension === 'xlsx') {
    const xlsx = await import('xlsx');
    const workbook = xlsx.read(await blob.arrayBuffer(), { type: 'array' });
    const sheets = workbook.SheetNames.map((name) => ({
      name,
      rows: xlsx.utils.sheet_to_json<string[]>(workbook.Sheets[name], {
        header: 1,
        raw: false,
        defval: '',
        blankrows: true,
      }),
    }));
    return { kind: 'table', sheets };
  }
  if (TextExtensions.includes(extension)) {
    const text = await decodeBlobText(blob);
    return {
      kind: 'text',
      text,
      markdown: ['md', 'markdown'].includes(extension),
    };
  }
  return { kind: 'file', blob, extension };
}

function columnName(index: number) {
  let name = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  }
  return name;
}

function TablePreview({ sheets }: { sheets: Sheet[] }) {
  const [sheetIndex, setSheetIndex] = useState(0);
  const [page, setPage] = useState(0);
  const [columnPage, setColumnPage] = useState(0);
  const sheet = sheets[sheetIndex];
  if (!sheet)
    return (
      <EmptyState
        icon={FileText}
        title={w('暂无表格内容')}
        description={w('文件中没有可阅读的工作表。')}
      />
    );
  const columnCount = sheet.rows.reduce(
    (max, row) => Math.max(max, row.length),
    0,
  );
  const rows = sheet.rows.slice(page * RowsPerPage, (page + 1) * RowsPerPage);
  const lastPage = Math.max(0, Math.ceil(sheet.rows.length / RowsPerPage) - 1);
  const lastColumnPage = Math.max(
    0,
    Math.ceil(columnCount / ColumnsPerPage) - 1,
  );
  const columns = Array.from(
    {
      length: Math.max(
        0,
        Math.min(ColumnsPerPage, columnCount - columnPage * ColumnsPerPage),
      ),
    },
    (_, index) => columnPage * ColumnsPerPage + index,
  );

  function changeSheet(event: React.ChangeEvent<HTMLSelectElement>) {
    setSheetIndex(Number(event.target.value));
    setPage(0);
    setColumnPage(0);
  }

  return (
    <section className="overflow-hidden rounded-md border border-border-button">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-button bg-bg-card/40 px-3 py-2 text-xs text-text-secondary">
        {sheets.length > 1 ? (
          <select
            aria-label={w('工作表')}
            className="max-w-48 rounded border border-border-button bg-bg-base px-2 py-1 text-sm text-text-primary"
            value={sheetIndex}
            onChange={changeSheet}
          >
            {sheets.map((item, index) => (
              <option key={item.name} value={index}>
                {item.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="font-medium text-text-primary">{sheet.name}</span>
        )}
        <span>
          {sheet.rows.length}
          {' ' + w('行 ·') + ' '}
          {columnCount}
          {' ' + w('列') + ' '}
        </span>
      </div>
      <div className="max-h-[65vh] overflow-auto">
        <table className="k-sheet-table w-full border-collapse text-sm">
          <thead>
            <tr>
              <th aria-label={w('行号')} className="w-12" />
              {columns.map((index) => (
                <th scope="col" key={index}>
                  {columnName(index)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={page * RowsPerPage + rowIndex}>
                <th scope="row">{page * RowsPerPage + rowIndex + 1}</th>
                {columns.map((column) => (
                  <td key={column}>{row[column] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lastColumnPage > 0 && (
        <div className="flex items-center justify-end gap-2 border-t border-border-button px-3 py-2 text-xs">
          <Button
            size="sm"
            variant="ghost"
            disabled={columnPage === 0}
            onClick={() => setColumnPage(columnPage - 1)}
          >
            {w('上一组列') + ' '}
          </Button>
          <span className="text-text-secondary">
            {columnPage + 1} / {lastColumnPage + 1}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={columnPage === lastColumnPage}
            onClick={() => setColumnPage(columnPage + 1)}
          >
            {w('下一组列') + ' '}
          </Button>
        </div>
      )}
      {lastPage > 0 && (
        <div className="flex items-center justify-end gap-2 border-t border-border-button px-3 py-2 text-xs">
          <Button
            size="sm"
            variant="ghost"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {w('上一页') + ' '}
          </Button>
          <span className="text-text-secondary">
            {page + 1} / {lastPage + 1}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={page === lastPage}
            onClick={() => setPage(page + 1)}
          >
            {w('下一页') + ' '}
          </Button>
        </div>
      )}
    </section>
  );
}

function TextPreview({ text, markdown }: { text: string; markdown: boolean }) {
  const [visibleLength, setVisibleLength] = useState(TextPageLength);
  const visible = text.slice(0, visibleLength);
  return (
    <div className="space-y-5">
      {markdown ? (
        <MarkdownBody content={visible} />
      ) : (
        <div className="whitespace-pre-wrap break-words text-[15px] leading-8">
          {visible}
        </div>
      )}
      {text.length > visibleLength && (
        <Button
          variant="outline"
          onClick={() => setVisibleLength(visibleLength + TextPageLength)}
        >
          {w('继续阅读') + ' '}
        </Button>
      )}
    </div>
  );
}

function BinaryPreview({
  blob,
  extension,
  name,
}: {
  blob: Blob;
  extension: string;
  name: string;
}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    // Object URLs are browser resources and must be created and revoked together.
    // oxlint-disable-next-line react/set-state-in-effect
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [blob]);
  if (!url) return null;
  if (extension === 'pdf')
    return (
      <iframe
        title={name}
        className="h-[72vh] w-full rounded border border-border-button"
        src={url}
      />
    );
  if (extension === 'docx')
    return (
      <Suspense fallback={<LoadingPreview />}>
        <DocPreviewer url={url} className="!border-0" />
      </Suspense>
    );
  return (
    <img
      src={url}
      alt={name}
      className="mx-auto max-h-[75vh] max-w-full object-contain"
    />
  );
}

function LoadingPreview() {
  return (
    <div className="flex items-center gap-2 py-10 text-sm text-text-secondary">
      <LoaderCircle className="size-4 animate-spin" />
      {' ' + w('正在加载原文…') + ' '}
    </div>
  );
}

export function DocumentFilePreview({
  library,
  document,
  userId,
  onIndex,
  revision,
}: {
  library: Library;
  document: Pick<IDocumentInfo, 'id' | 'name' | 'suffix' | 'update_date'>;
  userId: string;
  onIndex?: () => void;
  revision?: number;
}) {
  const content = useQuery({
    queryKey: [
      'workspace-file-preview',
      userId,
      library.teamId,
      library.id,
      document.id,
      revision ?? document.update_date,
      revision !== undefined,
    ],
    queryFn: async () =>
      readFile(
        revision === undefined
          ? await downloadWorkspaceDocument(
              library.teamId,
              library.id,
              document.id,
            )
          : await downloadDocumentRevision(
              library.teamId,
              library.id,
              document.id,
              revision,
            ),
        document.suffix.toLowerCase(),
      ),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (content.isPending) return <LoadingPreview />;
  if (content.isError)
    return (
      <EmptyState
        icon={FileText}
        title={w('无法预览原文')}
        description={documentRequestError(content.error)}
        action={
          onIndex && (
            <Button variant="outline" onClick={onIndex}>
              {w('查看召回片段') + ' '}
            </Button>
          )
        }
      />
    );
  const data = content.data;
  switch (data.kind) {
    case 'table':
      return <TablePreview sheets={data.sheets} />;
    case 'text':
      return <TextPreview text={data.text} markdown={data.markdown} />;
    case 'file':
      return (
        <BinaryPreview
          blob={data.blob}
          extension={data.extension}
          name={document.name}
        />
      );
  }
}
