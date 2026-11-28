// v3.29/v3.30 平台稿（小红书图文笔记、抖音图集）：从母稿冻结版本派生，独立改标题/正文或作品描述/话题、
// 封面、图片顺序、裁切与逐图说明；预览后复制文案、导出编号图片包、打开该账号自己的创作者会话人工发表，再登记作品链接。
// 账号目前只是本地别名：界面始终提示作者在后台手动核对登录的账号。
import * as React from "react";

import { Button, Input, Spinner } from "../../components/ui";
import { ErrorNote } from "../../components/ErrorNote";
import { toast } from "../../components/toast";
import { accountStore } from "../../data/client";
import { copyPlainText } from "../../data/clipboard";
import { openWebsite } from "../../data/websites";
import { docRpc, formatTime } from "./documentsApi";
import {
  ASPECTS, PLATFORM_INFO, type Aspect, type Platform, type ChannelAccount, type DraftImage, type DraftSummary, type ImagePreview, type LibraryImage,
  type AdaptField, type AdaptProposal, type FieldResult, type FieldTest, type PlatformDraft, type SaveResult, type SourceCompare,
} from "./platformApi";
import "../../styles/platform.css";

type Fields = { title: string; body: string; topics: string[]; images: DraftImage[] };
type Props = { platform: Platform; documentId: string; revision: () => number; flush: () => Promise<void> };

const fieldsOf = (draft: PlatformDraft): Fields => ({ title: draft.title, body: draft.body, topics: draft.topics, images: draft.images });
const sameFields = (a: Fields, b: Fields) => JSON.stringify(a) === JSON.stringify(b);
const shortId = (id: string) => id.slice(-4);

function useAlive() {
  const alive = React.useRef(true);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return alive;
}

export function PlatformDeliveryPanel({ platform, documentId, revision, flush }: Props) {
  const info = PLATFORM_INFO[platform];
  const alive = useAlive();
  const owner = React.useRef(accountStore.get());
  const here = React.useCallback(() => alive.current && accountStore.get() === owner.current, [alive]);
  const [accounts, setAccounts] = React.useState<ChannelAccount[] | null>(null);
  const [channelId, setChannelId] = React.useState<string>("");
  const [allDrafts, setAllDrafts] = React.useState<DraftSummary[]>([]);
  const drafts = React.useMemo(() => allDrafts.filter(d => d.platform === platform), [allDrafts, platform]);
  const others = React.useMemo(() => allDrafts.filter(d => d.platform !== platform), [allDrafts, platform]);
  const [origin, setOrigin] = React.useState("");
  const [draftId, setDraftId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [alias, setAlias] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const [list, rows] = await Promise.all([
        docRpc<ChannelAccount[]>("channels.accounts_list", { platform }),
        docRpc<DraftSummary[]>("channels.drafts_list", { document_id: documentId })]);
      if (!here()) return;
      const mine = rows.filter(r => r.platform === platform);
      setAccounts(list); setAllDrafts(rows);
      setChannelId(current => list.some(a => a.channel_id === current) ? current : list[0]?.channel_id ?? "");
      setDraftId(current => current && mine.some(r => r.draft_id === current) ? current : mine[0]?.draft_id ?? null);
    } catch (problem) { if (here()) setError(problem); }
  }, [documentId, here, platform]);
  React.useEffect(() => { void load(); }, [load]);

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
    if (!channelId) return;
    setBusy("create");
    try {
      await flush();
      const draft = await docRpc<PlatformDraft>("channels.draft_create", { document_id: documentId, channel_id: channelId,
        platform, base_revision: revision(), ...(origin ? { from_draft_id: origin } : {}) });
      if (!here()) return;
      await load(); setDraftId(draft.draft_id);
      setOrigin("");
      toast.success({ title: `已生成${info.label}稿`, detail: `来源：文章版本 ${formatTime(draft.source.created_at)}。可以独立改标题、换封面、调图片顺序。` });
    } catch (problem) { if (here()) toast.error({ title: `没有生成${info.label}稿`, detail: (problem as Error).message }); }
    finally { if (alive.current) setBusy(null); }
  };

  if (error != null) return <ErrorNote error={error} onRetry={() => void load()} retryLabel="重新载入" />;
  if (!accounts) return <div className="ice-doc-center"><Spinner /></div>;
  const channel = accounts.find(a => a.channel_id === channelId);
  const sameName = (a: ChannelAccount) => accounts.filter(b => b.display_name === a.display_name).length > 1;
  return (
    <div className="ice-doc-form ice-xhs">
      <section className="ice-xhs-accounts" aria-label={`${info.label}账号`}>
        <div className="ice-doc-row">
          <label className="ice-xhs-grow">投稿账号
            <select value={channelId} onChange={event => setChannelId(event.target.value)} aria-label={`${info.label}账号`} disabled={!accounts.length}>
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
        <p className="ice-doc-muted">账号别名只保存在当前公众号工作区，用来区分你的多个{info.label}号，每个别名在内嵌网页里各自登录；应用不核验平台账号。</p>
      </section>
      <div className="ice-doc-row">
        <Button size="sm" variant={drafts.length ? "secondary" : "primary"} loading={busy === "create"} disabled={!channel}
                title={channel ? "" : "请先添加一个账号别名"} onClick={() => void create()}>{origin ? `以所选稿为起点生成${info.label}稿` : `从当前文章生成${info.label}稿`}</Button>
        {others.length > 0 && <select value={origin} onChange={event => setOrigin(event.target.value)} aria-label="生成起点">
          <option value="">起点：当前文章</option>
          {others.map(d => <option key={d.draft_id} value={d.draft_id}>起点：{PLATFORM_INFO[d.platform]?.label ?? d.platform}稿「{d.title || "无标题"}」</option>)}
        </select>}
        {drafts.length > 1 && <select value={draftId ?? ""} onChange={event => setDraftId(event.target.value)} aria-label="选择平台稿">
          {drafts.map(d => <option key={d.draft_id} value={d.draft_id}>{(d.title || "无标题")} · {d.channel_name} · {formatTime(d.updated_at)}</option>)}
        </select>}
      </div>
      {!drafts.length && <p className="ice-doc-muted">{info.intro}</p>}
      {origin && <p className="ice-doc-muted">以另一平台稿为起点：沿用它的来源版本，复制标题、话题、图片顺序与说明，{info.bodyLabel}按{info.label}重新生成。</p>}
      {draftId && <DraftEditor key={draftId} draftId={draftId} revision={revision} flush={flush}
                               here={here} onChanged={() => void load()} />}
    </div>
  );
}

function DraftEditor({ draftId, revision, flush, here, onChanged }: {
  draftId: string; revision: () => number; flush: () => Promise<void>; here: () => boolean; onChanged: () => void;
}) {
  const [draft, setDraft] = React.useState<PlatformDraft | null>(null);
  const [local, setLocal] = React.useState<Fields | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [saving, setSaving] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [previews, setPreviews] = React.useState<Record<string, ImagePreview>>({});
  const [picker, setPicker] = React.useState(false);
  const [compare, setCompare] = React.useState<SourceCompare | null>(null);
  const draftRef = React.useRef<PlatformDraft | null>(null);
  const localRef = React.useRef<Fields | null>(null);
  const timer = React.useRef<number | null>(null);
  const inflight = React.useRef<Promise<void> | null>(null);
  draftRef.current = draft; localRef.current = local;

  // 引用立即更新：紧接着的下一轮保存不能等重新渲染，否则会带着旧修订号误报冲突。
  const accept = React.useCallback((value: PlatformDraft, keepLocal = false) => {
    draftRef.current = value; setDraft(value);
    if (!keepLocal) { localRef.current = fieldsOf(value); setLocal(fieldsOf(value)); }
  }, []);
  const reload = React.useCallback(async () => {
    setError(null);
    try { const value = await docRpc<PlatformDraft>("channels.draft_get", { draft_id: draftId }); if (here()) accept(value); }
    catch (problem) { if (here()) setError(problem); }
  }, [accept, draftId, here]);
  React.useEffect(() => { void reload(); }, [reload]);
  React.useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  // 自动保存：发送当时的全部字段；保存期间继续输入的内容在下一轮保存。
  const save = React.useCallback(async (): Promise<void> => {
    if (inflight.current) { await inflight.current; }
    const base = draftRef.current, fields = localRef.current;
    if (!base || !fields || sameFields(fields, fieldsOf(base))) return;
    const run = (async () => {
      setSaving(true);
      try {
        const result = await docRpc<SaveResult>("channels.draft_save", { draft_id: base.draft_id, revision: base.revision, fields });
        if (!here()) return;
        if ("conflict" in result) {
          accept(result.server);
          toast.warning({ title: "平台稿已在别处更新", detail: "已载入最新内容；刚才这次修改没有保存，请核对后重新修改。" });
          return;
        }
        accept(result, !sameFields(localRef.current ?? fields, fields));
      } catch (problem) { if (here()) toast.error({ title: "平台稿没有保存", detail: (problem as Error).message }); throw problem; }
      finally { if (here()) setSaving(false); }
    })();
    inflight.current = run.finally(() => { inflight.current = null; });
    await inflight.current;
    if (localRef.current && draftRef.current && !sameFields(localRef.current, fieldsOf(draftRef.current))) await save();
  }, [accept, here]);
  const edit = (patch: Partial<Fields>) => {
    if (localRef.current) localRef.current = { ...localRef.current, ...patch };
    setLocal(current => current ? { ...current, ...patch } : current);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { timer.current = null; void save().catch(() => undefined); }, 700);
  };
  /** 交付前：先落盘待保存的修改，再以服务端修订号与指纹交付（导出 = 所见）。 */
  const settled = async (): Promise<PlatformDraft> => {
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null; }
    await save();
    const current = draftRef.current;
    if (!current) throw new Error("平台稿还没有载入");
    return current;
  };

  // 图片缩略图：按资源缓存，一次最多 60 张。
  const ensurePreviews = React.useCallback(async (ids: string[]) => {
    const missing = [...new Set(ids)].filter(id => !previews[id]).slice(0, 60);
    if (!missing.length) return;
    try {
      const rows = await docRpc<ImagePreview[]>("channels.images", { resource_ids: missing });
      if (here()) setPreviews(current => ({ ...current, ...Object.fromEntries(rows.map(r => [r.resource_id, r])) }));
    } catch { /* 缩略图失败不影响编辑，图片仍按名称显示 */ }
  }, [here, previews]);
  React.useEffect(() => { if (local) void ensurePreviews(local.images.map(i => i.resource_id)); }, [local, ensurePreviews]);

  if (error != null) return <ErrorNote error={error} onRetry={() => void reload()} retryLabel="重新载入平台稿" />;
  if (!draft || !local) return <div className="ice-doc-center"><Spinner /></div>;
  const dirty = !sameFields(local, fieldsOf(draft));
  const rules = draft.rules;
  const spec = draft.spec;
  const aspects = ASPECTS.filter(a => spec.aspects.includes(a.value));
  const setCaption = (index: number, caption: string) => edit({ images: local.images.map((image, i) => i === index ? { ...image, caption } : image) });

  const moveImage = (index: number, delta: number) => {
    const images = [...local.images]; const target = index + delta;
    if (target < 0 || target >= images.length) return;
    [images[index], images[target]] = [images[target], images[index]];
    edit({ images });
  };
  /** 设为封面：把这张移到第一位，其余图片保持原来的先后顺序。 */
  const makeCover = (index: number) => edit({ images: [local.images[index], ...local.images.filter((_, i) => i !== index)] });
  const setAspect = (index: number, aspect: Aspect) => edit({ images: local.images.map((image, i) => i === index ? { ...image, aspect } : image) });
  const removeImage = (index: number) => edit({ images: local.images.filter((_, i) => i !== index) });
  const addImage = (resource_id: string, caption: string) => edit({ images: [...local.images, { resource_id, caption, aspect: "original" }] });

  const copy = async (what: "title" | "text") => {
    setBusy("copy-" + what);
    try {
      const current = await settled();
      if (what === "title") { await copyPlainText(current.title); toast.success({ title: "已复制标题" }); return; }
      await copyPlainText(current.text);
      await docRpc("channels.delivery_record", { draft_id: current.draft_id, revision: current.revision, fingerprint: current.fingerprint, kind: "copy_text" });
      if (here()) { toast.success({ title: `已复制${current.spec.body_label}与话题`, detail: `粘贴到创作者后台的${current.spec.body_label}框；复制不等于已发表。` }); void reload(); onChanged(); }
    } catch (problem) { if (here()) toast.error({ title: "复制失败", detail: (problem as Error).message }); }
    finally { if (here()) setBusy(null); }
  };
  const exportPackage = async () => {
    const bridge = window.ice;
    if (!bridge?.chooseExportDir) { toast.warning({ title: "此运行环境不支持选择导出目录" }); return; }
    setBusy("export");
    let destination: string | null = null, done = false;
    try {
      const current = await settled();
      if (!current.complete) { toast.warning({ title: "还不能导出", detail: current.issues.filter(i => i.severity === "error").map(i => i.message).join("；") }); return; }
      destination = await bridge.chooseExportDir();
      if (!destination || !here()) return;
      const result = await docRpc<{ destination: string; images: number; derived_images: number; can_open?: boolean }>("channels.export_package",
        { draft_id: current.draft_id, revision: current.revision, fingerprint: current.fingerprint, destination });
      done = true;
      if (!here()) { toast.info({ title: `${draft?.platform_label ?? ""}图文包已导出`, detail: `导出在离开前已开始，文件在 ${result.destination}；属于原公众号。` }); return; }
      toast.success({ title: `${current.platform_label}图文包已导出`, detail: `${result.images} 张图按顺序编号（第 1 张为封面${result.derived_images ? `，${result.derived_images} 张为裁切副本` : ""}）；导出不等于已发表。`,
        ...(result.can_open && bridge.openExportFolder ? { action: { label: "打开文件夹", run: () => bridge.openExportFolder?.(result.destination) } } : {}) });
      void reload(); onChanged();
    } catch (problem) { if (here()) toast.error({ title: "导出失败", detail: (problem as Error).message }); }
    finally {
      if (destination && !done) try { await bridge.cancelExportDir?.(destination); } catch { /* 已失效的批准无需处理 */ }
      if (here()) setBusy(null);
    }
  };
  const openCreator = () => {
    openWebsite(draft.platform, draft.creator_url, { id: draft.channel.channel_id, label: draft.channel.display_name });
    toast.info({ title: `请核对后台登录的是「${draft.channel.display_name}」`, detail: "应用不知道你在创作者后台登录了哪个号；上传前请先确认账号。" });
  };
  const startCompare = async () => {
    setBusy("compare");
    try {
      await settled(); await flush();
      const value = await docRpc<SourceCompare>("channels.source_compare", { draft_id: draftId, base_revision: revision() });
      if (here()) setCompare(value);
    } catch (problem) { if (here()) toast.error({ title: "没有取到母稿更新", detail: (problem as Error).message }); }
    finally { if (here()) setBusy(null); }
  };
  const ignoreUpdate = async () => {
    if (!draft.source.latest_version_id) return;
    try {
      const current = await settled();
      accept(await docRpc<PlatformDraft>("channels.source_ignore", { draft_id: draftId, revision: current.revision, version_id: draft.source.latest_version_id }));
    } catch (problem) { toast.error({ title: "操作失败", detail: (problem as Error).message }); }
  };
  const archive = async () => {
    try {
      const current = await settled();
      await docRpc("channels.draft_archive", { draft_id: draftId, revision: current.revision });
      toast.success({ title: "已归档这份平台稿", detail: "交付与作品登记记录保留。" }); onChanged();
    } catch (problem) { toast.error({ title: "没有归档", detail: (problem as Error).message }); }
  };

  return (
    <div className="ice-doc-form">
      <div className="ice-doc-row ice-xhs-status">
        <span className="ice-doc-chip">{draft.channel.display_name}</span>
        <span className="ice-doc-muted">来源版本 {formatTime(draft.source.created_at)}</span>
        <span style={{ flex: 1 }} />
        <span className="ice-doc-muted" role="status">{saving ? "保存中…" : dirty ? "待保存" : "已保存"}</span>
      </div>
      {draft.source.outdated && !compare && <div className="ice-doc-readiness is-bad ice-xhs-banner">
        母稿有新版本（{formatTime(draft.source.latest_created_at ?? "")}）。这份稿不会自动改变。
        <div className="ice-doc-row"><Button size="sm" loading={busy === "compare"} onClick={() => void startCompare()}>对照并选择采纳</Button>
          <Button size="sm" variant="ghost" onClick={() => void ignoreUpdate()}>继续用旧版本</Button></div>
      </div>}
      {!draft.source.outdated && draft.source.unversioned_changes && <p className="ice-doc-muted">母稿还有未保存为版本的修改。
        <button type="button" className="ice-link-btn" onClick={() => void startCompare()}>对照当前编辑</button></p>}
      {compare && <CompareView compare={compare} previews={previews} onCancel={() => setCompare(null)} onAdopt={async fields => {
        try {
          const current = await settled();
          accept(await docRpc<PlatformDraft>("channels.source_adopt", { draft_id: draftId, revision: current.revision, version_id: compare.version_id, fields }));
          setCompare(null); toast.success({ title: "已采纳母稿更新", detail: "未选的部分保持平台稿原样。" }); onChanged();
        } catch (problem) { toast.error({ title: "没有采纳", detail: (problem as Error).message }); }
      }} />}

      <label>标题 <Counter value={draft.counts.title} limit={rules.title_max.value} local={local.title.length} />
        <Input value={local.title} maxLength={100} onChange={event => edit({ title: event.target.value })} aria-label="平台稿标题" /></label>
      <label>{spec.body_label} <Counter value={draft.counts.body} limit={rules.body_max.value} local={local.body.length} />
        <textarea className="ice-xhs-body" value={local.body} rows={draft.platform === "douyin" ? 5 : 10} maxLength={20000} aria-label={spec.body_label}
                  onChange={event => edit({ body: event.target.value })} /></label>
      <TopicsEditor topics={local.topics} onChange={topics => edit({ topics })} />

      <section aria-label="图片顺序">
        <div className="ice-doc-row"><strong>图片（{local.images.length}）</strong><span className="ice-doc-muted">第 1 张为封面 · 建议不超过 {rules.images_max.value} 张</span>
          <span style={{ flex: 1 }} /><Button size="sm" variant="ghost" onClick={() => setPicker(value => !value)}>{picker ? "收起选图" : "添加图片"}</Button></div>
        <ol className="ice-xhs-images">
          {local.images.map((image, index) => {
            const status = draft.image_status[index];
            const broken = status && !status.ok && draft.images[index]?.resource_id === image.resource_id;
            return <li key={index + image.resource_id} className={broken ? "is-broken" : ""}>
              <Thumb preview={previews[image.resource_id]} aspect={image.aspect} />
              <div className="ice-xhs-image-meta">
                <span>{index === 0 ? <span className="ice-doc-chip is-ok">封面</span> : `第 ${index + 1} 张`} {draft.platform === "douyin" ? "" : image.caption}</span>
                {draft.platform === "douyin" && <Input value={image.caption} maxLength={100} placeholder="逐图说明（一句话）" aria-label={`第 ${index + 1} 张说明`}
                  onChange={event => setCaption(index, event.target.value)} />}
                {broken && <span className="ice-xhs-error">文件缺失或已改变</span>}
                <div className="ice-doc-row">
                  <select value={image.aspect} aria-label={`第 ${index + 1} 张裁切比例`} onChange={event => setAspect(index, event.target.value as Aspect)}>
                    {aspects.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
                  <button type="button" className="ice-link-btn" disabled={index === 0} onClick={() => moveImage(index, -1)} aria-label={`第 ${index + 1} 张上移`}>上移</button>
                  <button type="button" className="ice-link-btn" disabled={index === local.images.length - 1} onClick={() => moveImage(index, 1)} aria-label={`第 ${index + 1} 张下移`}>下移</button>
                  {index > 0 && <button type="button" className="ice-link-btn" onClick={() => makeCover(index)}>设为封面</button>}
                  <button type="button" className="ice-link-btn" onClick={() => removeImage(index)} aria-label={`移除第 ${index + 1} 张`}>移除</button>
                </div>
              </div>
            </li>;
          })}
        </ol>
        {picker && <ImagePicker draftId={draftId} previews={previews} ensure={ensurePreviews} onPick={addImage} />}
        <p className="ice-doc-muted">裁切按居中输出副本，原图不变；导出时未裁切的图片保持原图字节。{spec.caption_hint ? spec.caption_hint + "。" : ""}</p>
      </section>

      {draft.notices.length > 0 && <details className="ice-doc-images" open={draft.notices.some(n => ["image_slot", "run_output", "copied", "summary"].includes(n.kind))}>
        <summary>来源转换说明（{draft.notices.length}）</summary>
        <ul className="ice-doc-issues">{draft.notices.map((notice, index) => <li key={index} data-severity="warning">{notice.message}</li>)}</ul>
      </details>}
      {dirty ? <p className="ice-doc-muted">正在保存修改，检查结果稍后更新。</p> : <>
        <div className={"ice-doc-readiness" + (draft.complete ? " is-ok" : " is-bad")}>
          {draft.complete ? "可以导出：没有阻断问题" : `有 ${draft.issues.filter(i => i.severity === "error").length} 个问题需要处理后才能导出图片包`}</div>
        {draft.issues.length > 0 && <ul className="ice-doc-issues">{draft.issues.map((issue, index) =>
          <li key={index} data-severity={issue.severity}>{issue.message}</li>)}</ul>}
      </>}

      <AdaptPanel draft={draft} dirty={dirty} settled={settled} here={here}
                  onApplied={value => { accept(value); onChanged(); }} />

      <NotePreview fields={local} previews={previews} channel={draft.channel.display_name} label={draft.platform_label}
                   defaultRatio={spec.preview_ratio} showCaptions={draft.platform === "douyin"} />

      <div className="ice-doc-row ice-doc-actions">
        <Button size="sm" loading={busy === "copy-title"} onClick={() => void copy("title")}>复制标题</Button>
        <Button size="sm" variant="primary" loading={busy === "copy-text"} onClick={() => void copy("text")}>复制{spec.body_label}与话题</Button>
        <Button size="sm" loading={busy === "export"} disabled={!dirty && !draft.complete} onClick={() => void exportPackage()}>导出图文包</Button>
        <Button size="sm" onClick={openCreator}>打开创作者后台</Button>
      </div>
      <p className="ice-doc-muted">导出包含 标题.txt、{draft.platform === "douyin" ? "作品描述.txt、图片说明.txt" : "正文.txt"}、话题.txt、发布文案.txt 与按顺序编号的图片（01-封面…）。在后台上传、预览并由你决定发表。</p>

      <Publications draft={draft} onChanged={() => { void reload(); onChanged(); }} />
      <FieldTestPanel draft={draft} here={here} />
      <div className="ice-doc-row"><span style={{ flex: 1 }} />
        <button type="button" className="ice-link-btn" onClick={() => void archive()}>归档这份平台稿</button></div>
    </div>
  );
}

function Counter({ value, limit, local }: { value: number; limit: number; local: number }) {
  const shown = Math.max(value, local);
  return <span className={"ice-doc-muted ice-xhs-counter" + (shown > limit ? " is-over" : "")}>{shown}/{limit}</span>;
}

function TopicsEditor({ topics, onChange }: { topics: string[]; onChange: (topics: string[]) => void }) {
  const [text, setText] = React.useState("");
  const add = () => {
    const parts = text.split(/[\s,，#＃]+/).map(t => t.trim()).filter(Boolean);
    if (parts.length) onChange([...topics, ...parts.filter(p => !topics.includes(p))].slice(0, 30));
    setText("");
  };
  return <div className="ice-xhs-topics">
    <span>话题</span>
    {topics.map(topic => <span key={topic} className="ice-doc-chip ice-xhs-topic">#{topic}
      <button type="button" className="ice-link-btn" aria-label={`删除话题 ${topic}`} onClick={() => onChange(topics.filter(t => t !== topic))}>×</button></span>)}
    <Input value={text} placeholder="输入话题后回车" aria-label="添加话题" onChange={event => setText(event.target.value)}
           onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} onBlur={add} />
  </div>;
}

function Thumb({ preview, aspect }: { preview?: ImagePreview; aspect: Aspect }) {
  const ratio = ASPECTS.find(a => a.value === aspect)?.ratio;
  return <span className="ice-xhs-thumb" style={ratio ? { aspectRatio: ratio } : undefined}>
    {preview?.preview ? <img src={preview.preview} alt="" style={{ objectFit: ratio ? "cover" : "contain" }} /> : <span className="ice-doc-muted">…</span>}
  </span>;
}

function ImagePicker({ draftId, previews, ensure, onPick }: {
  draftId: string; previews: Record<string, ImagePreview>; ensure: (ids: string[]) => Promise<void>; onPick: (id: string, caption: string) => void;
}) {
  const [source, setSource] = React.useState<DraftImage[] | null>(null);
  const [library, setLibrary] = React.useState<LibraryImage[] | null>(null);
  React.useEffect(() => {
    let live = true;
    void Promise.all([docRpc<DraftImage[]>("channels.source_images", { draft_id: draftId }),
                      docRpc<LibraryImage[]>("documents.images_library", {})]).then(([a, b]) => {
      if (!live) return;
      setSource(a); setLibrary(b.slice(0, 40));
      void ensure([...a.map(i => i.resource_id), ...b.slice(0, 40).map(i => i.resource_id)]);
    }).catch(() => { if (live) { setSource([]); setLibrary([]); } });
    return () => { live = false; };
  }, [draftId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!source || !library) return <div className="ice-doc-center"><Spinner /></div>;
  const others = library.filter(item => !source.some(s => s.resource_id === item.resource_id));
  const grid = (items: Array<{ resource_id: string; caption: string }>) => <div className="ice-xhs-picker">
    {items.map(item => <button key={item.resource_id} type="button" title={item.caption || "添加这张图"} onClick={() => onPick(item.resource_id, item.caption)}>
      <Thumb preview={previews[item.resource_id]} aspect="1:1" /><span>{item.caption || "图片"}</span></button>)}
  </div>;
  return <div className="ice-xhs-picker-wrap">
    <div className="ice-doc-muted">本文图片（同一张可重复使用）</div>
    {source.length ? grid(source) : <p className="ice-doc-muted">来源版本里没有图片。</p>}
    <div className="ice-doc-muted">素材库</div>
    {others.length ? grid(others.map(i => ({ resource_id: i.resource_id, caption: i.title }))) : <p className="ice-doc-muted">素材库里没有其他图片。</p>}
  </div>;
}

function NotePreview({ fields, previews, channel, label, defaultRatio, showCaptions }: {
  fields: Fields; previews: Record<string, ImagePreview>; channel: string; label: string; defaultRatio: string; showCaptions: boolean;
}) {
  const [index, setIndex] = React.useState(0);
  const count = fields.images.length;
  const current = Math.min(index, Math.max(0, count - 1));
  const image = fields.images[current];
  const ratio = image ? ASPECTS.find(a => a.value === image.aspect)?.ratio : undefined;
  return <div className="ice-xhs-phone" aria-label={`${label}预览`}>
    <div className="ice-xhs-phone__head">{channel}</div>
    <div className="ice-xhs-phone__media" style={{ aspectRatio: ratio ?? defaultRatio }}>
      {image && previews[image.resource_id]?.preview
        ? <img src={previews[image.resource_id].preview} alt={image.caption || `第 ${current + 1} 张`} style={{ objectFit: ratio ? "cover" : "contain" }} />
        : <span className="ice-doc-muted">{count ? "图片载入中…" : "还没有图片"}</span>}
      {count > 1 && <>
        <button type="button" className="ice-xhs-nav is-prev" aria-label="上一张" disabled={current === 0} onClick={() => setIndex(current - 1)}>‹</button>
        <button type="button" className="ice-xhs-nav is-next" aria-label="下一张" disabled={current === count - 1} onClick={() => setIndex(current + 1)}>›</button>
        <span className="ice-xhs-phone__count">{current + 1}/{count}</span></>}
      {showCaptions && image?.caption && <span className="ice-xhs-phone__caption">{image.caption}</span>}
    </div>
    <div className="ice-xhs-phone__title">{fields.title || "（无标题）"}</div>
    <div className="ice-xhs-phone__body">{fields.body}</div>
    {fields.topics.length > 0 && <div className="ice-xhs-phone__topics">{fields.topics.map(t => "#" + t).join(" ")}</div>}
    <p className="ice-doc-muted">预览只模拟顺序、居中裁切和文案；平台上传后可能重新压缩或裁切，请以后台预览为准。</p>
  </div>;
}

function CompareView({ compare, previews, onAdopt, onCancel }: {
  compare: SourceCompare; previews: Record<string, ImagePreview>; onAdopt: (fields: Array<"title" | "body" | "images">) => Promise<void>; onCancel: () => void;
}) {
  const [pick, setPick] = React.useState<Record<"title" | "body" | "images", boolean>>(
    { title: compare.changed.title && !compare.edited.title, body: compare.changed.body && !compare.edited.body, images: compare.changed.images && !compare.edited.images });
  const [busy, setBusy] = React.useState(false);
  const fields = (["title", "body", "images"] as const).filter(k => pick[k]);
  const label = { title: "标题", body: "正文", images: "图片顺序" } as const;
  return <section className="ice-xhs-compare" aria-label="对照母稿更新">
    <strong>对照母稿版本 {formatTime(compare.version_created_at)}</strong>
    {compare.same_source && <p className="ice-doc-muted">母稿内容与这份稿的来源相同，没有需要采纳的更新。</p>}
    {(["title", "body", "images"] as const).map(key => <label key={key} className="ice-xhs-compare__row">
      <input type="checkbox" checked={pick[key]} disabled={!compare.changed[key]} onChange={event => setPick(p => ({ ...p, [key]: event.target.checked }))} />
      <span><strong>{label[key]}</strong> {compare.changed[key] ? "母稿有变化" : "无变化"}
        {compare.edited[key] && compare.changed[key] && <span className="ice-xhs-error"> · 你改过这一项，采纳会覆盖你的平台专用修改</span>}
        {compare.changed[key] && key === "title" && <span className="ice-doc-muted"><br />新：{compare.candidate.title}</span>}
        {compare.changed[key] && key === "body" && <span className="ice-doc-muted ice-xhs-excerpt"><br />新：{compare.candidate.body.slice(0, 240)}{compare.candidate.body.length > 240 ? "…" : ""}</span>}
        {compare.changed[key] && key === "images" && <span className="ice-xhs-mini">{compare.candidate.images.map((i, n) =>
          <Thumb key={n} preview={previews[i.resource_id]} aspect="1:1" />)}</span>}
      </span></label>)}
    <div className="ice-doc-row">
      <Button size="sm" variant="primary" loading={busy} disabled={!fields.length} onClick={async () => { setBusy(true); try { await onAdopt(fields); } finally { setBusy(false); } }}>采纳所选</Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>暂不处理</Button></div>
    <p className="ice-doc-muted">图片按母稿新顺序更新时，会保留你为同一张原图设定的裁切比例。已导出或已登记的记录继续指向原快照。</p>
  </section>;
}

function Publications({ draft, onChanged }: { draft: PlatformDraft; onChanged: () => void }) {
  const [open, setOpen] = React.useState(false);
  const [url, setUrl] = React.useState("");
  const [when, setWhen] = React.useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const deliveries = draft.deliveries ?? [], records = draft.publications ?? [];
  const submit = async () => {
    setBusy(true);
    try {
      await docRpc("channels.publication_register", { draft_id: draft.draft_id, url: url.trim(), published_at: new Date(when).toISOString(), note: note.trim() });
      toast.success({ title: `已登记${draft.platform_label}作品`, detail: "登记绑定最近一次交付的快照；之后修改平台稿不会改写这条记录。" });
      setOpen(false); setUrl(""); setNote(""); onChanged();
    } catch (error) { toast.error({ title: "登记失败", detail: (error as Error).message }); }
    finally { setBusy(false); }
  };
  const withdraw = async (recordId: string) => {
    try { await docRpc("channels.publication_withdraw", { record_id: recordId }); onChanged(); }
    catch (error) { toast.error({ title: "撤销登记失败", detail: (error as Error).message }); }
  };
  return <section className="ice-doc-publish">
    <h3>作品登记</h3>
    <p className="ice-doc-muted">在创作者后台发表后，回到这里登记作品链接和时间（作者声明，应用不自动核验）。</p>
    {records.map(record => <div key={record.record_id} className={"ice-doc-record" + (record.state === "withdrawn" ? " is-withdrawn" : "")}>
      <div className="ice-doc-row"><strong>{formatTime(record.published_at)}</strong><span className="ice-doc-chip">作者已登记</span>
        {record.state === "withdrawn" && <span className="ice-doc-chip">已撤销</span>}<span style={{ flex: 1 }} />
        {record.state === "active" && <button type="button" className="ice-link-btn" onClick={() => void withdraw(record.record_id)}>撤销登记</button>}</div>
      {record.url && <div className="ice-doc-muted" title={record.url}>{record.url}</div>}
      {record.note && <div className="ice-doc-muted">{record.note}</div>}
    </div>)}
    {!open ? <Button size="sm" disabled={!deliveries.length} title={deliveries.length ? "" : "请先复制正文或导出图文包"} onClick={() => setOpen(true)}>登记作品链接</Button>
      : <div className="ice-doc-form">
        <label>作品链接（可留空）<Input value={url} placeholder={PLATFORM_INFO[draft.platform]?.linkPlaceholder} onChange={event => setUrl(event.target.value)} /></label>
        <label>发表时间<input type="datetime-local" value={when} onChange={event => setWhen(event.target.value)} /></label>
        <label>备注<Input value={note} maxLength={500} onChange={event => setNote(event.target.value)} /></label>
        <div className="ice-doc-row"><Button size="sm" variant="primary" loading={busy} onClick={() => void submit()}>确认登记</Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>取消</Button></div>
      </div>}
    {deliveries.length > 0 && <details className="ice-doc-images"><summary>交付记录（{deliveries.length}）</summary>
      <ol>{deliveries.map(item => <li key={item.delivery_id}>{formatTime(item.created_at)} · {item.kind === "export" ? "导出图文包" : "复制正文"}
        · {item.channel_name} · {item.images} 张图 · 第 {item.draft_revision} 版稿
        <span className="ice-doc-muted" title={item.fingerprint}> · 指纹 {item.fingerprint.slice(0, 8)}</span></li>)}</ol>
    </details>}
  </section>;
}

const ADAPT_LABEL: Record<AdaptField, string> = { title: "标题", body: "正文", topics: "话题", captions: "逐图说明" };

/** v3.31 可选 AI 改编：只产出建议，作者逐项对照采纳；未配置模型时如实显示失败原因，手动流程不受影响。 */
function AdaptPanel({ draft, dirty, settled, here, onApplied }: {
  draft: PlatformDraft; dirty: boolean; settled: () => Promise<PlatformDraft>; here: () => boolean; onApplied: (draft: PlatformDraft) => void;
}) {
  const available: AdaptField[] = draft.platform === "douyin" ? ["title", "body", "topics", "captions"] : ["title", "body", "topics"];
  const label = (field: AdaptField) => field === "body" ? draft.spec.body_label : ADAPT_LABEL[field];
  const [open, setOpen] = React.useState(false);
  const [want, setWant] = React.useState<Record<AdaptField, boolean>>({ title: true, body: true, topics: true, captions: false });
  const [instruction, setInstruction] = React.useState("");
  const [proposal, setProposal] = React.useState<AdaptProposal | null>(null);
  const [pick, setPick] = React.useState<Partial<Record<AdaptField, boolean>>>({});
  const [busy, setBusy] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const rows = await docRpc<AdaptProposal[]>("channels.adapt_list", { draft_id: draft.draft_id });
      if (here()) setProposal(rows.find(r => r.status === "generating" || r.status === "ready") ?? rows[0] ?? null);
    } catch { /* 读取失败不影响编辑 */ }
  }, [draft.draft_id, here]);
  React.useEffect(() => { if (open) void load(); }, [open, load]);
  // 生成中轮询（2 秒）；离开或完成即停止。
  React.useEffect(() => {
    if (proposal?.status !== "generating") return;
    const timer = window.setInterval(() => {
      void docRpc<AdaptProposal>("channels.adapt_get", { proposal_id: proposal.proposal_id })
        .then(value => { if (here()) setProposal(value); }).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [proposal?.status, proposal?.proposal_id, here]);
  React.useEffect(() => {
    if (proposal?.status === "ready") setPick(Object.fromEntries(Object.keys(proposal.result).map(f =>
      [f, !proposal.stale?.[f as AdaptField] && !proposal.checks[f as AdaptField]])));
  }, [proposal?.proposal_id, proposal?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    const fields = available.filter(f => want[f]);
    if (!fields.length) return;
    setBusy("start");
    try {
      const current = await settled();
      const value = await docRpc<AdaptProposal>("channels.adapt_start", { draft_id: current.draft_id, revision: current.revision,
        fields, instruction: instruction.trim() });
      if (here()) setProposal(value);
    } catch (problem) { if (here()) toast.error({ title: "没有发起改编", detail: (problem as Error).message }); }
    finally { if (here()) setBusy(null); }
  };
  const decide = async (action: "apply" | "dismiss" | "cancel") => {
    if (!proposal) return;
    setBusy(action);
    try {
      if (action === "apply") {
        const current = await settled();
        const fields = (Object.keys(pick) as AdaptField[]).filter(f => pick[f]);
        const value = await docRpc<{ proposal: AdaptProposal; draft: PlatformDraft }>("channels.adapt_apply",
          { proposal_id: proposal.proposal_id, revision: current.revision, fields });
        if (!here()) return;
        setProposal(value.proposal); onApplied(value.draft);
        toast.success({ title: `已采纳 ${fields.length} 项改编建议`, detail: "其余内容保持原样；采纳后的内容可以继续手动修改。" });
      } else {
        const value = await docRpc<AdaptProposal>(action === "dismiss" ? "channels.adapt_dismiss" : "channels.adapt_cancel",
          { proposal_id: proposal.proposal_id });
        if (here()) setProposal(value);
      }
    } catch (problem) {
      if (here()) { toast.error({ title: "操作没有完成", detail: (problem as Error).message }); void load(); }
    } finally { if (here()) setBusy(null); }
  };

  const show = (field: AdaptField, value: unknown) => {
    if (field === "topics") return (value as string[]).map(t => "#" + t).join(" ") || "（无话题）";
    if (field === "captions") return (value as string[]).map((c, n) => `${n + 1}. ${c || "（空）"}`).join("\n");
    return String(value || "（空）");
  };
  const current = (field: AdaptField) => field === "captions" ? draft.images.map(i => i.caption) : draft[field];
  const chosen = (Object.keys(pick) as AdaptField[]).filter(f => pick[f]);
  return <details className="ice-xhs-adapt" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>AI 改编建议（可选）</summary>
    <p className="ice-doc-muted">按{draft.platform_label}的风格给出修改建议，事实只取自母稿。建议不会直接改稿，你逐项对照后再采纳；没有配置模型时，上面的手动流程照常可用。</p>
    {(!proposal || !["generating", "ready"].includes(proposal.status)) && <div className="ice-doc-form">
      <div className="ice-doc-row ice-xhs-adapt__fields" role="group" aria-label="改编内容">
        {available.map(field => <label key={field} className="ice-xhs-check">
          <input type="checkbox" aria-label={"改编" + label(field)} checked={want[field]} onChange={event => setWant(w => ({ ...w, [field]: event.target.checked }))} />{label(field)}</label>)}
      </div>
      <Input value={instruction} maxLength={300} placeholder="补充要求（可选）：例如更口语、突出新手注意事项" aria-label="改编要求"
             onChange={event => setInstruction(event.target.value)} />
      <div className="ice-doc-row"><Button size="sm" loading={busy === "start"} disabled={dirty || !available.some(f => want[f])}
        title={dirty ? "请等待保存完成" : ""} onClick={() => void start()}>生成改编建议</Button></div>
      {proposal?.status === "failed" && <p className="ice-xhs-error" role="status">上次没有生成：{proposal.error}</p>}
      {proposal?.status === "cancelled" && <p className="ice-doc-muted">上次已取消。</p>}
      {proposal?.status === "applied" && <p className="ice-doc-muted">上一条建议已采纳 {(proposal.decision.applied ?? []).length} 项。</p>}
    </div>}
    {proposal?.status === "generating" && <div className="ice-doc-row" role="status"><Spinner /> <span>正在生成改编建议…</span>
      <Button size="sm" variant="ghost" loading={busy === "cancel"} onClick={() => void decide("cancel")}>取消</Button></div>}
    {proposal?.status === "ready" && <section className="ice-xhs-compare" aria-label="改编建议对照">
      {proposal.notes && <p className="ice-doc-muted">{proposal.notes}</p>}
      {(Object.keys(proposal.result) as AdaptField[]).map(field => {
        const stale = proposal.stale?.[field];
        return <label key={field} className="ice-xhs-compare__row">
          <input type="checkbox" aria-label={"采纳建议的" + label(field)} checked={Boolean(pick[field])} disabled={stale} onChange={event => setPick(p => ({ ...p, [field]: event.target.checked }))} />
          <span><strong>{label(field)}</strong>
            {stale && <span className="ice-xhs-error"> · 建议生成后你改过这一项，不能直接套用</span>}
            {(proposal.checks[field] ?? []).map((check, n) => <span key={n} className="ice-xhs-error"><br />⚠ {check}</span>)}
            <span className="ice-doc-muted ice-xhs-excerpt"><br />现在：{show(field, current(field)).slice(0, 300)}</span>
            <span className="ice-xhs-excerpt"><br />建议：{show(field, proposal.result[field]).slice(0, 600)}</span>
          </span></label>;
      })}
      <div className="ice-doc-row">
        <Button size="sm" variant="primary" loading={busy === "apply"} disabled={!chosen.length || dirty} onClick={() => void decide("apply")}>采纳所选（{chosen.length}）</Button>
        <Button size="sm" variant="ghost" loading={busy === "dismiss"} onClick={() => void decide("dismiss")}>放弃这条建议</Button></div>
      <p className="ice-doc-muted">带 ⚠ 的项默认不勾选：请核对后再决定。模型：{proposal.model_id || "未知"}。</p>
    </section>}
  </details>;
}

const FIELD_ENV: Array<{ key: string; label: string; placeholder: string }> = [
  { key: "os", label: "系统", placeholder: "Windows 11" }, { key: "browser", label: "后台浏览器", placeholder: "应用内嵌 / Chrome 版本" },
  { key: "phone", label: "手机", placeholder: "机型" }, { key: "app", label: "App 版本", placeholder: "小红书/抖音版本" },
];

/** v3.32 后台实测记录（报告阶段 A）：交付后到创作者后台上传、预览，再逐项记下这一份包的表现与返工。 */
function FieldTestPanel({ draft, here }: { draft: PlatformDraft; here: () => boolean }) {
  const [open, setOpen] = React.useState(false);
  const [records, setRecords] = React.useState<FieldTest[] | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const delivered = (draft.deliveries ?? []).length > 0;
  const load = React.useCallback(async () => {
    try { const rows = await docRpc<FieldTest[]>("channels.field_tests", { draft_id: draft.draft_id }); if (here()) setRecords(rows); }
    catch { if (here()) setRecords([]); }
  }, [draft.draft_id, here]);
  React.useEffect(() => { if (open) void load(); }, [open, load]);
  const create = async () => {
    setBusy("create");
    try {
      const record = await docRpc<FieldTest>("channels.field_test_create", { draft_id: draft.draft_id });
      if (here()) setRecords(rows => [record, ...(rows ?? [])]);
    } catch (problem) { toast.error({ title: "没有开始记录", detail: (problem as Error).message }); }
    finally { if (here()) setBusy(null); }
  };
  const save = async (record: FieldTest, patch: Record<string, unknown>) => {
    try {
      const next = await docRpc<FieldTest>("channels.field_test_save", { record_id: record.record_id, ...patch });
      if (here()) setRecords(rows => (rows ?? []).map(r => r.record_id === next.record_id ? next : r));
    } catch (problem) { toast.error({ title: "记录没有保存", detail: (problem as Error).message }); }
  };
  const copyReport = async (params: Record<string, unknown>, title: string) => {
    try {
      const report = await docRpc<{ markdown: string }>("channels.field_report", params);
      await copyPlainText(report.markdown);
      toast.success({ title, detail: "Markdown 格式，可以直接粘进验收记录；“未验”不计为可直接用。" });
    } catch (problem) { toast.error({ title: "没有复制", detail: (problem as Error).message }); }
  };
  const latest = records?.[0];
  return <details className="ice-xhs-adapt ice-xhs-field" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>后台实测记录{latest ? `（已记 ${latest.progress.done}/${latest.progress.total}）` : ""}</summary>
    <p className="ice-doc-muted">复制或导出后，到{draft.platform_label}创作者后台上传、预览，再在这里逐项记下这一份包的表现。每条记录绑定当时的交付快照，之后改稿不影响记录。没做的项保持“未验”。</p>
    <div className="ice-doc-row">
      <Button size="sm" loading={busy === "create"} disabled={!delivered} title={delivered ? "" : "请先复制文案或导出图文包"}
              onClick={() => void create()}>记录最近一次交付</Button>
      <span style={{ flex: 1 }} />
      <Button size="sm" variant="ghost" onClick={() => void copyReport({ document_id: draft.document_id }, "已复制两平台对照报告")}>复制本文各平台对照</Button>
    </div>
    {records === null && open && <div className="ice-doc-center"><Spinner /></div>}
    {latest && <FieldTestRecord key={latest.record_id} record={latest} save={patch => save(latest, patch)}
                                copy={() => void copyReport({ record_id: latest.record_id }, "已复制本次实测记录")} />}
    {records && records.length > 1 && <p className="ice-doc-muted">这份稿还有 {records.length - 1} 条更早的记录（保留在本机）。这里显示最近一条；对照报告也取每份平台稿最近的一条。</p>}
  </details>;
}

function FieldTestRecord({ record, save, copy }: { record: FieldTest; save: (patch: Record<string, unknown>) => Promise<void>; copy: () => void }) {
  const snap = record.snapshot;
  return <div className="ice-doc-form">
    <p className="ice-doc-muted">快照：{snap.delivery_kind === "export" ? "导出图文包" : "复制文案"} {formatTime(snap.delivered_at)} · 第 {snap.draft_revision} 版稿 ·
      {snap.images} 张图（裁切 {snap.cropped}）· {snap.channel_name}</p>
    <div className="ice-xhs-field__grid">
      {FIELD_ENV.map(field => <label key={field.key}>{field.label}
        <Input defaultValue={record.environment[field.key] ?? ""} placeholder={field.placeholder} maxLength={120} aria-label={`实测环境：${field.label}`}
               onBlur={event => { if (event.target.value !== (record.environment[field.key] ?? "")) void save({ environment: { [field.key]: event.target.value } }); }} /></label>)}
      {record.number_fields.map(field => <label key={field.key}>{field.label}
        <Input type="number" min={0} max={field.max} defaultValue={record.numbers[field.key] ?? ""} aria-label={field.label}
               onBlur={event => {
                 const raw = event.target.value.trim(), value = raw === "" ? null : Number(raw);
                 if (value !== (record.numbers[field.key] ?? null) && (value === null || Number.isInteger(value))) void save({ numbers: { [field.key]: value } });
               }} /></label>)}
    </div>
    <table className="ice-compat__table ice-xhs-field__table">
      <thead><tr><th>实测项</th>{record.stages.map(stage => <th key={stage.key}>{stage.label}</th>)}</tr></thead>
      <tbody>{record.items.map(item => <React.Fragment key={item.code}>
        <tr><th scope="row" title={item.label}>{item.code}<span>{item.label}</span></th>
          {record.stages.map(stage => <td key={stage.key}>
            <select value={item[stage.key]} className={"is-" + item[stage.key]} aria-label={`${item.code} ${item.label} ${stage.label}`}
                    onChange={event => void save({ items: { [item.code]: { [stage.key]: event.target.value as FieldResult } } })}>
              {(Object.keys(record.results) as FieldResult[]).map(key => <option key={key} value={key}>{record.results[key]}</option>)}
            </select></td>)}</tr>
        {(item.note || ["partial", "fail"].includes(item.backend) || ["partial", "fail"].includes(item.phone)) && <tr className="ice-compat__note">
          <td colSpan={3}><Input defaultValue={item.note} maxLength={300} placeholder="哪里不对、后台改了什么" aria-label={`${item.code} 说明`}
            onBlur={event => { if (event.target.value !== item.note) void save({ items: { [item.code]: { note: event.target.value } } }); }} /></td></tr>}
      </React.Fragment>)}</tbody>
    </table>
    <label>总体说明<textarea className="ice-xhs-body" rows={3} maxLength={1000} defaultValue={record.notes} aria-label="实测总体说明"
      onBlur={event => { if (event.target.value !== record.notes) void save({ notes: event.target.value }); }} /></label>
    <div className="ice-doc-row"><span className="ice-doc-muted">已记录 {record.progress.done}/{record.progress.total} 格</span><span style={{ flex: 1 }} />
      <Button size="sm" onClick={copy}>复制本次记录</Button></div>
  </div>;
}
