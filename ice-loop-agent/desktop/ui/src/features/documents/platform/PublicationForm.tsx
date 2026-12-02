import * as React from "react";
import { Button, Input } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { accountStore, queryClient } from "../../../data/client";
import { docRpc, formatTime } from "../documentsApi";
import { PLATFORM_INFO, type Platform, type PlatformDelivery, type PlatformPublication } from "./api";
import { useAlive } from "./shared";

export type RegistrationTarget = Pick<PlatformDelivery, "delivery_id" | "channel_name" | "channel_id" | "fingerprint"> &
  Partial<Pick<PlatformDelivery, "title" | "kind" | "draft_revision" | "created_at" | "destination">>;

export function refreshPublicationHistory(account: string, documentId: string) {
  void queryClient.invalidateQueries({ queryKey: ["ice", account, "documents.versions", {document_id: documentId}] });
  void queryClient.invalidateQueries({ queryKey: ["ice", account, "documents.version_deliveries", documentId] });
}

export function PublicationForm({ target, draftId, documentId, platform, close, onChanged }: {
  target: RegistrationTarget; draftId: string; documentId: string; platform: Platform;
  close: () => void; onChanged?: () => void;
}) {
  const heading = React.useRef<HTMLElement>(null);
  React.useEffect(() => { heading.current?.focus(); }, []);
  const [owner] = React.useState(accountStore.get);
  const alive = useAlive();
  const [url, setUrl] = React.useState("");
  const [when, setWhen] = React.useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const lock = React.useRef(false);
  const attempt = React.useRef<{request_id: string; url: string; note: string; published_at: string} | null>(null);
  const here = () => alive.current && owner === accountStore.get();
  const submit = async () => {
    if (lock.current || !here()) return;
    if (!attempt.current) {
      if (url.trim() && !/^https?:\/\//.test(url.trim())) { setError("作品链接需为 http(s) 地址，可留空"); return; }
      const time = new Date(when);
      if (!Number.isFinite(time.getTime())) { setError("请填写有效的发表时间"); return; }
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      attempt.current = {request_id: Array.from(bytes, b => b.toString(16).padStart(2, "0")).join(""),
        published_at: time.toISOString(), url: url.trim(), note: note.trim()};
    }
    lock.current = true; setBusy(true); setError("");
    try {
      const record = await docRpc<PlatformPublication>("channels.publication_register", {
        account_id: owner, draft_id: draftId, delivery_id: target.delivery_id, ...attempt.current,
      });
      refreshPublicationHistory(owner, documentId);
      if (!here()) return;
      if (record.state === "withdrawn") toast.info({ title: "这次登记已撤销" });
      else toast.success({ title: `已登记${PLATFORM_INFO[platform].label}作品` });
      onChanged?.(); close();
    } catch (problem) {
      if (here()) setError((problem as Error).message || "未能确认登记结果");
    } finally { lock.current = false; if (here()) setBusy(false); }
  };
  const fixed = Boolean(attempt.current);
  return <section className="ice-doc-form" aria-label="登记这次交付的作品" style={{ overflowWrap: "anywhere" }}>
    <strong tabIndex={-1} ref={heading}>{PLATFORM_INFO[platform].label} · {target.channel_name || "别名未记录"}（{target.channel_id}）</strong>
    {target.kind && <span>{target.title || "无标题"} · 第 {target.draft_revision} 版 · {target.kind === "export" ? "导出图文包" : "复制正文"} · {formatTime(target.created_at)}</span>}
    {target.destination && <span>导出目录 {target.destination}</span>}
    <span className="ice-doc-muted">绑定交付 {target.delivery_id}</span>
    <span className="ice-doc-muted">指纹 {target.fingerprint}</span>
    <label>作品链接（可留空）<Input value={url} maxLength={2000} disabled={fixed} placeholder={PLATFORM_INFO[platform].linkPlaceholder} onChange={e => setUrl(e.target.value)} /></label>
    <label>发表时间<input type="datetime-local" value={when} disabled={fixed} onChange={e => setWhen(e.target.value)} /></label>
    <label>备注<Input value={note} maxLength={500} disabled={fixed} onChange={e => setNote(e.target.value)} /></label>
    {error && <p role="alert">{error}{fixed && "。可按原内容重试，或关闭表单核对已有登记。"}</p>}
    <div className="ice-doc-row">
      <Button size="sm" variant="primary" loading={busy} onClick={() => void submit()}>{fixed && error ? "重试这次登记" : "确认登记"}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { if (fixed) { refreshPublicationHistory(owner, documentId); onChanged?.(); } close(); }}>{fixed ? "关闭" : "取消"}</Button>
    </div>
  </section>;
}
