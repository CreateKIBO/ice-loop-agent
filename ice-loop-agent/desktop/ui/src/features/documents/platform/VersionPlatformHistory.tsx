// 母稿版本下的逐次渠道交付；所有账号名称取自交付时的快照。
import * as React from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useCurrentAccount } from "../../../data/client";
import { ErrorNote } from "../../../components/ErrorNote";
import { docRpc, formatTime, type VersionSummary } from "../documentsApi";
import { PackageVerification } from "./PackageVerification";
import { PublicationForm } from "./PublicationForm";
import { HANDOFF_LABELS, PLATFORM_INFO, type Platform } from "./api";

type Item = {
  delivery_id: string; draft_id: string; draft_revision: number; channel_id: string; channel_name: string;
  platform: Platform; kind: "copy_text" | "export"; created_at: string; destination: string;
  title: string; fingerprint: string; registered: number; withdrawn: number;
  handoff_status: keyof typeof HANDOFF_LABELS | null; work_id: string | null;
};
type Page = { items: Item[]; next_cursor: string | null };

export function VersionPlatformHistory({ documentId, version }: { documentId: string; version: VersionSummary }) {
  const [open, setOpen] = React.useState(false);
  const account = useCurrentAccount();
  const uses = version.platform_uses ?? [];
  return <div>
    <div className="ice-doc-row ice-version-usage">
      {uses.map(use => {
        const ambiguous = uses.some(other => other.platform === use.platform && other.channel_id !== use.channel_id
          && other.channel_name === use.channel_name);
        return <span key={use.channel_id} className="ice-doc-chip is-platform" title={use.channel_id}>
          {PLATFORM_INFO[use.platform as Platform]?.label ?? use.platform} · {use.channel_name || "别名未记录"}
          {ambiguous && `（${use.channel_id}）`}{use.published && " · 作者已登记"}{use.platform_confirmed && " · 平台已确认发布"}
        </span>;
      })}
      <button type="button" className="ice-link-btn" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        {open ? "收起平台交付" : `查看平台交付（${uses.reduce((sum, u) => sum + u.deliveries, 0)}）`}</button>
    </div>
    {open && <DeliveryList key={JSON.stringify([account, documentId, version.version_id])} account={account} documentId={documentId} versionId={version.version_id} />}
  </div>;
}

function DeliveryList({ account, documentId, versionId }: { account: string; documentId: string; versionId: string }) {
  const [target, setTarget] = React.useState<Item | null>(null);
  const result = useInfiniteQuery({
    queryKey: ["ice", account, "documents.version_deliveries", documentId, versionId],
    enabled: Boolean(account),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => docRpc<Page>("documents.version_deliveries", {
      account_id: account, document_id: documentId, version_id: versionId, before: pageParam,
    }),
    getNextPageParam: page => page.next_cursor,
    staleTime: 0,
  });
  return <section aria-label="本版本的平台交付">
    {result.isPending && <p role="status">正在读取交付记录…</p>}
    <ol>{result.data?.pages.flatMap(page => page.items).map(row => <li key={row.delivery_id} style={{ overflowWrap: "anywhere" }}>
      <div><strong>{row.title || "无标题"}</strong> · {row.kind === "export" ? "导出图文包" : "复制正文"} · 第 {row.draft_revision} 版平台稿</div>
      <div>{PLATFORM_INFO[row.platform].label} · {row.channel_name || "别名未记录"}（{row.channel_id}） · {formatTime(row.created_at)}</div>
      {row.destination && <div>导出目录 {row.destination}</div>}
      <div className="ice-doc-muted">平台稿 {row.draft_id} · 交付 {row.delivery_id} · 指纹 {row.fingerprint}</div>
      {row.registered > 0 && <div>作者已登记 {row.registered} 条</div>}
      {row.withdrawn > 0 && <div>已撤销登记 {row.withdrawn} 条</div>}
      {row.handoff_status && <div>{HANDOFF_LABELS[row.handoff_status]}{row.work_id && ` · 作品 ${row.work_id}`}</div>}
      {row.kind === "export" && <PackageVerification accountId={account} draftId={row.draft_id} deliveryId={row.delivery_id} />}
      <button type="button" className="ice-link-btn" disabled={Boolean(target)} onClick={() => setTarget(row)}>按这次交付登记</button>
    </li>)}</ol>
    {target && <PublicationForm target={target} documentId={documentId} draftId={target.draft_id}
      platform={target.platform} close={() => setTarget(null)} />}
    {result.error && <ErrorNote error={result.error} onRetry={() => void (result.isFetchNextPageError
      ? result.fetchNextPage() : result.refetch())} retryLabel="重试读取交付记录" />}
    {result.hasNextPage && !result.isFetchNextPageError && <button type="button" className="ice-link-btn" disabled={result.isFetching}
      onClick={() => void result.fetchNextPage()}>查看更早交付</button>}
  </section>;
}
