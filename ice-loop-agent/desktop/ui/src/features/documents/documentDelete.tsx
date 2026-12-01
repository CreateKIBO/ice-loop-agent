// v3.14 文章删除：移入回收站（可撤销）与永久删除（回收站内，二次确认，不可恢复）。
// 左栏、文章列表、编辑器共用；单独成模块，避免这些地方静态引用 ArticleHome。
import * as React from "react";

import { Button, Dialog } from "../../components/ui";
import { toast } from "../../components/toast";
import { documentStore } from "../../app/uiState";
import { accountStore, editorStore, flushAllDirty, queryClient, useCurrentAccount } from "../../data/client";
import { docRpc, invalidateDocuments, pendingCache } from "./documentsApi";
import { useAlive } from "./platform/shared";

type DeleteResult = { deleted: string[]; kept: Array<{ document_id: string; title: string; reason: string }> };

function refreshLists(account: string) {
  void invalidateDocuments(account);
  for (const method of ["documents.calendar", "documents.suggestions", "documents.variants"])
    void queryClient.invalidateQueries({ queryKey: ["ice", account, method] });
}

/** 移入回收站。正在编辑的文章先保存、再离开编辑器；提示里可一步撤销（撤销后重新打开原文章）。 */
export async function trashDocument(documentId: string, title: string) {
  const account = accountStore.get();
  const wasOpen = documentStore.get() === documentId;
  if (wasOpen) await flushAllDirty();
  await docRpc("documents.trash", { document_id: documentId, account_id: account });
  if (wasOpen && accountStore.get() === account && documentStore.get() === documentId) documentStore.set(null);
  refreshLists(account);
  toast.success({
    title: "已移入回收站", detail: `「${title || "未命名文章"}」可在文章首页的“回收站”里恢复。`,
    action: { label: "撤销", run: async () => {
      await docRpc("documents.untrash", { document_id: documentId, account_id: account });
      refreshLists(account);
      if (wasOpen && accountStore.get() === account && !documentStore.get()) { editorStore.set(null); documentStore.set(documentId); }
    } },
  });
}

type Target = string[] | "all";
type Review = { plan_id: string; items: Array<{ document_id: string; title: string; reason: string }> };
type DialogProps = { onClose: () => void; onDone?: (result: DeleteResult) => void };

export function DeleteForeverDialog({ target, ...props }: DialogProps & { target: Target | null }) {
  return target === null ? null : <DeletionReview key={JSON.stringify(target)} target={target} {...props} />;
}

function DeletionReview({ target, onClose, onDone }: DialogProps & { target: Target }) {
  const account = useCurrentAccount();
  const [scope] = React.useState(() => ({ account_id: account, ...(target === "all" ? { all_trashed: true } : { document_ids: target }) }));
  const [review, setReview] = React.useState<Review | null>(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [attempt, reload] = React.useReducer(n => n + 1, 0);
  const [visible, setVisible] = React.useState(40);
  const submitting = React.useRef(false);
  const alive = useAlive();
  React.useEffect(() => {
    if (scope.account_id !== account) return;
    let live = true;
    setError(""); setReview(null); setVisible(40);
    docRpc<Review>("documents.delete_preview", scope).then(value => {
      if (live) setReview(value);
    }).catch(problem => { if (live) setError((problem as Error).message); });
    return () => { live = false; };
  }, [scope, account, attempt]);

  const run = async () => {
    if (!review || submitting.current || accountStore.get() !== scope.account_id) return;
    submitting.current = true; setBusy(true);
    try {
      const result = await docRpc<DeleteResult>("documents.delete_reviewed", { ...scope, plan_id: review.plan_id });
      for (const id of result.deleted) {
        pendingCache.clear(scope.account_id, id);
        queryClient.removeQueries({ predicate: query => query.queryKey[1] === scope.account_id
          && (query.queryKey[3] === id || (query.queryKey[3] as { document_id?: string } | undefined)?.document_id === id) });
      }
      refreshLists(scope.account_id);
      if (!alive.current || accountStore.get() !== scope.account_id) return;
      toast.success({ title: `已永久删除 ${result.deleted.length} 篇`, detail: result.kept.length ? `回收站保留 ${result.kept.length} 篇。` : undefined });
      onDone?.(result);
      onClose();
    } catch (problem) {
      if (alive.current) { setReview(null); setError((problem as Error).message); }
    } finally { submitting.current = false; setBusy(false); }
  };
  const removable = review?.items.filter(item => !item.reason).length ?? 0;
  const titleCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of review?.items ?? []) counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
    return counts;
  }, [review]);
  return <Dialog open={scope.account_id === account} onOpenChange={open => { if (!open && !busy) onClose(); }} width={500}
    initialFocus="[data-delete-cancel]" title={target === "all" ? "核对整个回收站" : "核对永久删除清单"}
    description="永久删除会移除文章正文、历史版本和交付记录，图片仍保留在素材库。"
    footer={<>
      <Button data-delete-cancel="" onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="danger" disabled={!removable || busy} loading={busy} onClick={() => void run()}>永久删除 {removable} 篇</Button>
    </>}>
    {error ? <><p role="alert">{error}</p><Button size="sm" onClick={reload}>重新核对</Button></>
      : review ? <>
        <p>共 {review.items.length} 篇，将删除 {removable} 篇，保留 {review.items.length - removable} 篇。</p>
        <ul>{review.items.slice(0, visible).map(item => <li key={item.document_id}>
          {item.title || "未命名文章"}{(titleCounts.get(item.title) ?? 0) > 1 && `（${item.document_id}）`}
          {" · "}{item.reason ? `保留 · ${item.reason}` : "将永久删除"}
        </li>)}</ul>
        {visible < review.items.length && <Button size="sm" variant="ghost" onClick={() => setVisible(n => n + 40)}>查看更多文章</Button>}
      </> : <p role="status">正在核对文章和交付记录…</p>}
  </Dialog>;
}
