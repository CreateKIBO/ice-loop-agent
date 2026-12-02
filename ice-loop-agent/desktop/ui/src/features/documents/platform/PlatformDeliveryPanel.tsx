// v3.29/v3.30 平台稿（小红书图文笔记、抖音图集）：从母稿冻结版本派生，独立改标题/正文或作品描述/话题、
// 封面、图片顺序、裁切与逐图说明；预览后复制文案、导出编号图片包、打开该账号自己的创作者会话人工发表，再登记作品链接。
// 账号目前只是本地别名：界面始终提示作者在后台手动核对登录的账号。
import * as React from "react";

import { Button, Input, Spinner } from "../../../components/ui";
import { ErrorNote } from "../../../components/ErrorNote";
import { toast } from "../../../components/toast";
import { accountStore } from "../../../data/client";
import { docRpc, formatTime } from "../documentsApi";
import { PLATFORM_INFO, type Platform, type ChannelAccount, type DraftSummary, type PlatformDraft } from "./api";
import { shortId, useAlive } from "./shared";
import { ChannelAccountManager } from "./ChannelAccountManager";
import { usePlatformNavigation } from "./usePlatformNavigation";
import { DraftEditor } from "./DraftEditor";
import "../../../styles/platform.css";

type Props = { platform: Platform; documentId: string; revision: () => number; flush: () => Promise<void> };
export function PlatformDeliveryPanel({ platform, documentId, revision, flush }: Props) {
  const info = PLATFORM_INFO[platform];
  const { switching, switchAfterSaving } = usePlatformNavigation();
  const alive = useAlive();
  const owner = React.useRef(accountStore.get());
  const here = React.useCallback(() => alive.current && accountStore.get() === owner.current, [alive]);
  const [allAccounts, setAccounts] = React.useState<ChannelAccount[] | null>(null);
  const accounts = allAccounts?.filter(row => row.state !== "archived");
  const [channelId, setChannelId] = React.useState<string>("");
  const [allDrafts, setAllDrafts] = React.useState<DraftSummary[]>([]);
  const drafts = React.useMemo(() => allDrafts.filter(d => d.platform === platform), [allDrafts, platform]);
  const [origin, setOrigin] = React.useState("");
  const originDraft = allDrafts.find(row => row.draft_id === origin);
  const settleRef = React.useRef<(() => Promise<PlatformDraft>) | null>(null);
  const createLock = React.useRef(false);
  const [pendingCreate, setPendingCreate] = React.useState<Record<string, unknown> | null>(null);
  const [draftId, setDraftId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [listRefreshError, setListRefreshError] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [archived, setArchived] = React.useState<DraftSummary[] | null>(null);
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [archiveError, setArchiveError] = React.useState("");
  const [restoring, setRestoring] = React.useState<string | null>(null);
  const restoreLock = React.useRef(false);
  const archiveRead = React.useRef(0);
  const activeRead = React.useRef(0);
  const [alias, setAlias] = React.useState<string | null>(null);

  const load = React.useCallback(async ({ keepEditor = false } = {}) => {
    if (!here()) return;
    const read = ++activeRead.current;
    setError(null);
    try {
      const [list, rows] = await Promise.all([
        docRpc<ChannelAccount[]>("channels.accounts_list", { account_id: owner.current, platform, include_archived: true }),
        docRpc<DraftSummary[]>("channels.drafts_list", { account_id: owner.current, document_id: documentId })]);
      if (!here() || read !== activeRead.current) return;
      const mine = rows.filter(r => r.platform === platform);
      setAccounts(list); setAllDrafts(rows); setListRefreshError("");
      setOrigin(current => rows.some(row => row.draft_id === current) ? current : "");
      const enabled = list.filter(a => a.state !== "archived");
      setChannelId(current => enabled.some(a => a.channel_id === current) ? current : enabled[0]?.channel_id ?? "");
      setDraftId(current => mine.some(r => r.draft_id === current) ? current : mine[0]?.draft_id ?? null);
      return mine;
    } catch (problem) {
      if (!here() || read !== activeRead.current) return;
      if (keepEditor) setListRefreshError((problem as Error).message || "暂时无法读取稿件列表");
      else setError(problem);
    }
  }, [documentId, here, platform]);
  React.useEffect(() => { void load(); }, [load]);

  const refreshAndOpen = async (resultId?: string) => {
    const rows = await load({ keepEditor: true });
    if (here() && resultId && resultId !== draftId && rows?.some(row => row.draft_id === resultId))
      await switchAfterSaving(() => setDraftId(resultId));
  };

  const loadArchived = React.useCallback(async () => {
    const read = ++archiveRead.current;
    setArchiveError("");
    try {
      const rows = await docRpc<DraftSummary[]>("channels.drafts_list", {
        account_id: owner.current, document_id: documentId, state: "archived",
      });
      if (here() && read === archiveRead.current) setArchived(rows.filter(row => row.platform === platform));
    } catch (problem) { if (here() && read === archiveRead.current) setArchiveError((problem as Error).message); }
  }, [documentId, here, platform]);

  React.useEffect(() => { if (archiveOpen) void loadArchived(); }, [archiveOpen, loadArchived]);
  const restore = async (row: DraftSummary) => {
    if (!here() || restoreLock.current) return;
    restoreLock.current = true; setRestoring(row.draft_id); setArchiveError("");
    try {
      await docRpc("channels.draft_archive", {
        account_id: owner.current, draft_id: row.draft_id, revision: row.revision, restore: true,
      });
      if (!here()) return;
      archiveRead.current++;
      setArchived(rows => rows?.filter(item => item.draft_id !== row.draft_id) ?? null);
      toast.success({ title: "平台稿已恢复" });
      await refreshAndOpen(row.draft_id);
    } catch (problem) {
      await loadArchived();
      if (here()) setArchiveError((problem as Error).message);
    } finally {
      restoreLock.current = false;
      if (here()) setRestoring(null);
    }
  };

  const addAlias = async () => {
    const name = (alias ?? "").trim();
    if (!name) return;
    setBusy("alias");
    try {
      const created = await docRpc<ChannelAccount>("channels.account_save", { platform, display_name: name });
      if (!here()) return;
      setAlias(null); setChannelId(created.channel_id); await load();
      toast.success({ title: `已添加账号别名「${created.display_name}」`, detail: "别名只在本机区分账号；发表前请在创作者后台核对实际登录的账号。" });
    } catch (problem) { toast.error({ title: "没有添加账号", detail: (problem as Error).message }); }
    finally { if (alive.current) setBusy(null); }
  };
  const create = async () => {
    if (!here() || createLock.current || (!pendingCreate && (!channelId || (origin && !originDraft)))) return;
    createLock.current = true;
    setBusy("create");
    let request = pendingCreate;
    try {
      if (!request) {
        let sourceRevision = originDraft?.revision;
        if (originDraft?.draft_id === draftId && settleRef.current) sourceRevision = (await settleRef.current()).revision;
        else if (!originDraft) await flush();
        if (!here()) return;
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        request = { account_id: owner.current, document_id: documentId, channel_id: channelId, platform, base_revision: revision(),
          request_id: Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(""),
          ...(originDraft ? { from_draft_id: originDraft.draft_id, from_draft_revision: sourceRevision } : {}) };
        setPendingCreate(request);
      }
      const draft = await docRpc<PlatformDraft & { replayed?: boolean }>("channels.draft_create", request);
      if (!here()) return;
      setPendingCreate(null);
      setOrigin("");
      if (draft.state === "archived") toast.info({ title: "找到原稿，当前已归档", detail: "可在已归档平台稿中查看或恢复。" });
      else toast.success({ title: draft.replayed ? "已找回这次创建的稿件" : `已生成${info.label}稿`,
        detail: `来源：文章版本 ${formatTime(draft.source.created_at)}。` });
      await refreshAndOpen(draft.state === "archived" ? undefined : draft.draft_id);
    } catch (problem) {
      if (here()) toast.error({ title: request ? "创建结果未确认" : `没有生成${info.label}稿`, detail: (problem as Error).message });
    } finally {
      createLock.current = false;
      if (alive.current) setBusy(null);
    }
  };

  if (error != null) return <ErrorNote error={error} onRetry={() => void load()} retryLabel="重新载入" />;
  if (!accounts || !allAccounts) return <div className="ice-doc-center"><Spinner /></div>;
  const channel = accounts.find(a => a.channel_id === channelId);
  const sameName = (a: ChannelAccount) => accounts.filter(b => b.display_name === a.display_name).length > 1;
  return (
    <div className="ice-doc-form ice-platform">
      <section className="ice-platform-accounts" aria-label={`${info.label}账号`}>
        <div className="ice-doc-row">
          <label className="ice-platform-grow">投稿账号
            <select value={channelId} onChange={event => setChannelId(event.target.value)} aria-label={`${info.label}账号`} disabled={!accounts.length || Boolean(pendingCreate) || busy === "create"}>
              {!accounts.length && <option value="">还没有账号别名</option>}
              {accounts.map(a => <option key={a.channel_id} value={a.channel_id}>{a.display_name}{sameName(a) ? ` · ${shortId(a.channel_id)}` : ""}</option>)}
            </select></label>
          {alias === null && <Button size="sm" variant="ghost" onClick={() => setAlias("")}>添加别名</Button>}
        </div>
        {alias !== null && <form className="ice-doc-row" onSubmit={event => { event.preventDefault(); void addAlias(); }}>
          <Input autoFocus value={alias} maxLength={30} placeholder={info.aliasPlaceholder} aria-label="账号别名" onChange={event => setAlias(event.target.value)} />
          <Button size="sm" variant="primary" type="submit" loading={busy === "alias"} disabled={!alias.trim()}>添加</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setAlias(null)}>取消</Button>
        </form>}
        <ChannelAccountManager accounts={allAccounts} accountId={owner.current} here={here}
          onChanged={async () => { await load(); if (archiveOpen && here()) await loadArchived(); }} />
        <p className="ice-doc-muted">账号别名只保存在当前公众号工作区，用来区分你的多个{info.label}号，每个别名在内嵌网页里各自登录；应用不核验平台账号。</p>
      </section>
      <div className="ice-doc-row">
        <Button size="sm" variant={drafts.length ? "secondary" : "primary"} loading={busy === "create"} disabled={(!channel && !pendingCreate) || busy === "create"}
                title={channel || pendingCreate ? "" : "请先添加一个账号别名"} onClick={() => void create()}>{pendingCreate ? "重试这次创建" : originDraft?.platform === platform ? `复制所选${info.label}稿` : originDraft ? `以所选稿为起点生成${info.label}稿` : `从当前文章生成${info.label}稿`}</Button>
        {allDrafts.length > 0 && <select disabled={busy === "create" || Boolean(pendingCreate)} value={origin} onChange={event => setOrigin(event.target.value)} aria-label="生成起点">
          <option value="">起点：当前文章</option>
          {allDrafts.map(d => <option key={d.draft_id} value={d.draft_id}>
            {d.platform === platform ? "完整复制" : "跨平台改编"} · {PLATFORM_INFO[d.platform].label}稿「{d.title || "无标题"}」 · {d.channel_name}（{shortId(d.channel_id)}）
          </option>)}
        </select>}
        {drafts.length > 1 && <select value={draftId ?? ""} disabled={switching || Boolean(restoring) || busy === "create"}
          onChange={event => {
            const next = event.target.value;
            void switchAfterSaving(() => setDraftId(next));
          }} aria-label="选择平台稿">
          {drafts.map(d => <option key={d.draft_id} value={d.draft_id}>{(d.title || "无标题")} · {d.channel_name} · {formatTime(d.updated_at)}
            {d.publications ? " · 作者已登记" : d.deliveries ? " · 已交付" : ""}</option>)}
        </select>}
      </div>
      {pendingCreate && busy !== "create" && <div className="ice-doc-row">
        <span role="status">可用原设置重试。若要另建，请先核对稿件列表。</span>
        <Button size="sm" variant="ghost" onClick={() => { setPendingCreate(null); void load(); }}>结束这次重试并刷新</Button>
      </div>}
      {listRefreshError && <div role="alert" className="ice-doc-row">
        <span>稿件列表没有刷新。{listRefreshError}</span>
        <Button size="sm" onClick={() => void load({ keepEditor: true })}>重试读取稿件列表</Button>
      </div>}
      {!drafts.length && <p className="ice-doc-muted">{info.intro}</p>}
      {originDraft?.platform === platform && <p className="ice-doc-muted">复制所选稿的文案和图片设置到目标账号。新稿可以独立编辑。</p>}
      {originDraft && originDraft.platform !== platform && <p className="ice-doc-muted">以另一平台稿为起点：沿用它的来源版本，复制标题、话题、图片顺序与说明，{info.bodyLabel}按{info.label}重新生成。</p>}
      <details className="ice-platform-section" onToggle={event => setArchiveOpen(event.currentTarget.open)}>
        <summary>已归档平台稿</summary>
        {archiveOpen && <>
          {archiveError && <div role="alert"><span>{archiveError}</span> <Button size="sm" onClick={() => void loadArchived()}>刷新归档清单</Button></div>}
          {!archived && !archiveError && <p role="status">正在读取归档…</p>}
          {archived?.length === 0 && <p className="ice-doc-muted">没有已归档的{info.label}稿。</p>}
          {Boolean(archived?.length) && <ol>{archived?.map(row => <li key={row.draft_id}>
            <div className="ice-doc-row">
              <span>{row.title || "无标题"} · {row.channel_name}（{shortId(row.channel_id)}） · 第 {row.revision} 版 · {formatTime(row.updated_at)}</span>
              <Button size="sm" loading={restoring === row.draft_id} disabled={restoring !== null} onClick={() => void restore(row)}>恢复这份稿</Button>
            </div>
            <p className="ice-doc-muted">交付 {row.deliveries} 次 · 作者登记 {row.publications} 条{row.channel_state === "archived" && " · 账号已停用"}</p>
          </li>)}</ol>}
        </>}
      </details>
      {draftId && <DraftEditor key={draftId} draftId={draftId} settleRef={settleRef} revision={revision} flush={flush}
                               channel={allAccounts.find(a => a.channel_id === drafts.find(d => d.draft_id === draftId)?.channel_id)}
                               here={here} onChanged={() => { void load(); if (archiveOpen) void loadArchived(); }} />}
    </div>
  );
}
