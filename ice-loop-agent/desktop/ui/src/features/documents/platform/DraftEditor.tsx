// 单份平台稿的编辑器：自动保存、母稿更新、内容、图片、检查、改编、预览、交付与记录。
import * as React from "react";
import { motion } from "motion/react";

import { Button, Input, Spinner } from "../../../components/ui";
import { ErrorNote } from "../../../components/ErrorNote";
import { toast } from "../../../components/toast";
import { accountStore } from "../../../data/client";
import { copyPlainText } from "../../../data/clipboard";
import { openWebsite } from "../../../data/websites";
import { docRpc, formatTime } from "../documentsApi";
import { ASPECTS, type Aspect, type ChannelAccount, type ImagePreview, type PlatformDraft, type SourceCompare } from "./api";
import { fieldsOf, sameFields, useAlive } from "./shared";
import { ConflictReview } from "./ConflictReview";
import { usePlatformDraft } from "./usePlatformDraft";
import { Thumb, ImagePicker } from "./images";
import { NotePreview } from "./NotePreview";
import { CompareView } from "./CompareView";
import { AdaptPanel } from "./AdaptPanel";
import { Publications, FieldTestPanel } from "./Records";
import { CardMaker, type CardTemplate } from "./CardMaker";
import { RulesPanel } from "./RulesPanel";
import { SplitPanel } from "./SplitPanel";

/** 图片换位：220ms、统一缓动；系统开启“减弱动效”时由 MotionConfig 直接到位。 */
const LAYOUT = { duration: 0.22, ease: [0.2, 0, 0, 1] as const };

/** 保存状态：圆点 + 文字，读屏播报；只变颜色，不做位移。 */
function SaveState({ state }: { state: "saving" | "dirty" | "saved" }) {
  const label = { saving: "保存中…", dirty: "待保存", saved: "已保存" }[state];
  return <span className={"ice-platform-save is-" + state} role="status" aria-live="polite"><span aria-hidden="true" />{label}</span>;
}

export function DraftEditor({ draftId, revision, flush, here, onChanged, channel, settleRef }: {
  settleRef?: React.Ref<() => Promise<PlatformDraft>>; channel?: ChannelAccount; draftId: string; revision: () => number; flush: () => Promise<void>; here: () => boolean; onChanged: () => void;
}) {
  const {draft, local, review, resolve, saving, error, edit, settled, reload, accept} = usePlatformDraft(draftId, here);
  React.useImperativeHandle(settleRef, () => settled);
  const editorAlive = useAlive();
  const copyLock = React.useRef(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [previews, setPreviews] = React.useState<Record<string, ImagePreview>>({});
  const [picker, setPicker] = React.useState(false);
  const [compare, setCompare] = React.useState<SourceCompare | null>(null);
  const [card, setCard] = React.useState<{ template: CardTemplate; text: string; title?: string } | null | "open">(null);
  type Paragraph = { block_id: string; kind: string; text: string; truncated: boolean };
  const [sourceRows, setSourceRows] = React.useState<{ version: string; rows: Paragraph[] } | null>(null);
  const sourceVersion = draft?.source_version_id;
  const paragraphs = sourceRows && sourceVersion === sourceRows.version ? sourceRows.rows : null;
  const [showParagraphs, setShowParagraphs] = React.useState(false);
  const bodyRef = React.useRef<HTMLTextAreaElement>(null);
  const composingBody = React.useRef(false);
  const [composition, setComposition] = React.useState<string | null>(null);
  const [bodyLimitError, setBodyLimitError] = React.useState("");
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

  React.useEffect(() => {
    if (!showParagraphs || !sourceVersion) return;
    let active = true;
    docRpc<Paragraph[]>("channels.source_paragraphs", { draft_id: draftId, source_version_id: sourceVersion })
      .then(rows => { if (active && here()) setSourceRows({ version: sourceVersion, rows }); })
      .catch(problem => { if (active && here()) toast.error({ title: "没有读取原文", detail: problem.message }); });
    return () => { active = false; };
  }, [showParagraphs, sourceVersion, draftId, here]);

  const channelName = channel?.display_name;
  const channelState = channel?.state;
  const channelStamp = JSON.stringify([channelName, channelState]);
  const lastChannelStamp = React.useRef(channelStamp);
  React.useEffect(() => {
    if (channelStamp === lastChannelStamp.current) return;
    lastChannelStamp.current = channelStamp;
    void reload();
  }, [channelStamp, reload]);

  if (error != null) return <ErrorNote error={error} onRetry={() => void reload()} retryLabel="重新载入平台稿" />;
  if (!draft || !local) return <div className="ice-doc-center"><Spinner /></div>;
  if (review) return <ConflictReview key={draft.revision} draft={draft} copy={review} onConfirm={resolve} busy={saving} />;
  const accountStopped = (channelState ?? draft.channel.state) === "archived";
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
  const editBody = (body: string) => {
    const count = Array.from(body).length;
    if (count > spec.stored_body_max) {
      setBodyLimitError(`这次修改会使正文达到 ${count} 字，超过本地上限 ${spec.stored_body_max} 字。请缩短后再试。`);
      return;
    }
    setBodyLimitError("");
    if (body !== local.body) edit({body});
  };
  /** 在正文光标处插入原文段落（前后补空行）。 */
  const insertParagraph = (text: string) => {
    const area = bodyRef.current, body = local.body;
    const at = area && document.activeElement === area ? area.selectionStart : body.length;
    const before = body.slice(0, at).replace(/\s*$/, ""), after = body.slice(at).replace(/^\s*/, "");
    editBody([before, text, after].filter(Boolean).join("\n\n"));
  };
  /** 略去：从正文里删掉某段转换来的原文（找不到就提示，不猜测）。 */
  const omitExcerpt = (excerpt: string) => {
    if (!local.body.includes(excerpt)) { toast.info({ title: "正文里已经没有这段原文" }); return; }
    editBody(local.body.replace(excerpt, "").replace(/\n{3,}/g, "\n\n").trim());
  };
  const locate = (position: number) => {
    const row = document.querySelector(`.ice-platform-images li[data-position="${position}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    row?.classList.add("ice-doc-flash"); window.setTimeout(() => row?.classList.remove("ice-doc-flash"), 1200);
  };
  const addImage = (resource_id: string, caption: string) => edit({ images: [...local.images, { resource_id, caption, aspect: "original" }] });

  const copy = async (what: "title" | "text") => {
    if (copyLock.current || !here()) return;
    copyLock.current = true;
    const owner = accountStore.get();
    const active = () => editorAlive.current && here() && accountStore.get() === owner;
    let copied = false;
    setBusy("copy-" + what);
    try {
      const current = await settled();
      if (!active()) return;
      const scope = { account_id: owner, draft_id: current.draft_id, revision: current.revision, fingerprint: current.fingerprint };
      const payload = await docRpc<{ text: string; fingerprint: string }>("channels.copy_payload", { ...scope, mode: what });
      if (!active()) return;
      if (payload.fingerprint !== scope.fingerprint) throw new Error("交付预览已变化，请刷新后再复制");
      await copyPlainText(payload.text);
      copied = true;
      if (what === "title") {
        if (active()) toast.success({ title: "已复制标题" });
        return;
      }
      await docRpc("channels.delivery_record", { ...scope, kind: "copy_text" });
      if (active()) {
        toast.success({ title: `已复制${current.spec.body_label}与话题` });
        void reload(); onChanged();
      }
    } catch (problem) {
      if (active()) {
        toast.error({ title: copied ? "已复制，交付记录未确认" : "复制未完成", detail: (problem as Error).message });
        void reload();
      }
    } finally {
      copyLock.current = false;
      if (active()) setBusy(null);
    }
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
    setBusy("compare"); setCompare(null);
    try {
      const current = await settled(); await flush();
      const value = await docRpc<SourceCompare>("channels.source_compare", { draft_id: draftId, base_revision: revision() });
      if (here() && current.revision !== value.revision) await reload();
      if (here()) {
        setCompare(value);
        void ensurePreviews(value.candidate.images.map(image => image.resource_id));
      }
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

  // 稳定的列表键：同一原图第 n 次出现记作 “资源#n”，调整顺序时每张图保持身份，便于位移动画。
  const imageKeys = (() => {
    const seen: Record<string, number> = {};
    return local.images.map(image => { seen[image.resource_id] = (seen[image.resource_id] ?? 0) + 1; return `${image.resource_id}#${seen[image.resource_id]}`; });
  })();

  return (
    <div className="ice-doc-form ice-platform-editor">
      <div className="ice-doc-row ice-platform-status">
        <span className="ice-doc-chip">{draft.channel.display_name}</span>
        <span className="ice-doc-muted">来源版本 {formatTime(draft.source.created_at)}</span>
        <span style={{ flex: 1 }} />
        <SaveState state={saving ? "saving" : dirty ? "dirty" : "saved"} />
      </div>
      {draft.source.outdated && !compare && <div className="ice-doc-readiness is-bad ice-platform-banner">
        母稿有新版本（{formatTime(draft.source.latest_created_at ?? "")}）。这份稿不会自动改变。
        <div className="ice-doc-row"><Button size="sm" loading={busy === "compare"} onClick={() => void startCompare()}>对照并选择采纳</Button>
          <Button size="sm" variant="ghost" onClick={() => void ignoreUpdate()}>继续用旧版本</Button></div>
      </div>}
      {!draft.source.outdated && draft.source.unversioned_changes && <p className="ice-doc-muted">母稿还有未保存为版本的修改。
        <button type="button" className="ice-link-btn" disabled={busy === "compare"} onClick={() => void startCompare()}>对照当前编辑</button></p>}
      {compare && <CompareView key={compare.comparison_id} compare={compare} previews={previews}
        stale={dirty || draft.revision !== compare.revision} onRefresh={() => void startCompare()}
        onCancel={() => setCompare(null)} onAdopt={async fields => {
          const current = await settled();
          if (current.revision !== compare.revision) throw new Error("平台稿已修改，请重新对照。");
          const result = await docRpc<PlatformDraft>("channels.source_adopt", { draft_id: draftId, revision: compare.revision,
            version_id: compare.version_id, comparison_id: compare.comparison_id, fields });
          if (here()) {
            accept(result); setCompare(null); onChanged();
            toast.success({ title: "已采纳母稿更新", detail: "已更新选中的字段。" });
          }
        }} />}

      <h4 className="ice-platform-group">内容</h4>
      <label><span className="ice-platform-label-row">标题<Counter value={Array.from(local.title.trim()).length} limit={rules.title_max.value} /></span>
        <Input value={local.title} maxLength={100} onChange={event => edit({ title: event.target.value })} aria-label="平台稿标题" /></label>
      <label><span className="ice-platform-label-row">{spec.body_label}
        <Counter value={composedBodyCount(local.body, local.topics)} limit={rules.body_max.value} /></span>
        <textarea ref={bodyRef} className="ice-platform-body" value={composition ?? local.body} rows={draft.platform === "douyin" ? 5 : 10}
          aria-label={spec.body_label}
          onCompositionStart={() => { composingBody.current = true; }}
          onCompositionEnd={event => {
            composingBody.current = false;
            setComposition(null);
            editBody(event.currentTarget.value);
          }}
          onChange={event => {
            if (composingBody.current) setComposition(event.target.value);
            else editBody(event.target.value);
          }} /></label>
      {bodyLimitError && <p className="ice-platform-error" role="status">{bodyLimitError}</p>}
      <div className="ice-doc-row">
        <button type="button" className="ice-link-btn" aria-expanded={showParagraphs} onClick={() => setShowParagraphs(value => !value)}>{showParagraphs ? "收起原文段落" : "插入原文段落"}</button>
        <span className="ice-doc-muted">来自来源版本；先在{spec.body_label}里点一下光标位置，再选段落插入</span>
      </div>
      {showParagraphs && <ol className="ice-platform-paragraphs" aria-label="原文段落">
        {(paragraphs ?? []).map((item, n) => <li key={item.block_id + n}>
          <span className={item.kind === "heading" ? "is-heading" : ""}>{item.text.length > 120 ? item.text.slice(0, 120) + "…" : item.text}</span>
          <span className="ice-doc-row">
            {local.body.includes(item.text) && <span className="ice-doc-muted">已在{spec.body_label}中</span>}
            <button type="button" className="ice-link-btn" onMouseDown={event => event.preventDefault()} onClick={() => insertParagraph(item.text)}
                    aria-label={`插入原文段落 ${n + 1}`}>插入</button>
            <button type="button" className="ice-link-btn" onClick={() => setCard({ template: item.kind === "code" || item.kind === "raw" ? "table" : "text", text: item.text })}>{item.truncated ? "将前 4000 字做成图卡" : "做成图卡"}</button>
          </span></li>)}
        {paragraphs?.length === 0 && <li className="ice-doc-muted">来源版本里没有文字段落。</li>}
      </ol>}
      <TopicsEditor topics={local.topics} maxTopics={spec.stored_topics_max} maxLength={spec.stored_topic_max}
        onChange={topics => edit({ topics })} />

      <section aria-label="图片顺序">
        <div className="ice-doc-row"><strong>图片（{local.images.length}）</strong><span className="ice-doc-muted">第 1 张为封面 · 建议不超过 {rules.images_max.value} 张</span>
          <span style={{ flex: 1 }} /><Button size="sm" variant="ghost" onClick={() => setCard(value => value ? null : "open")}>图卡</Button>
          <Button size="sm" variant="ghost" onClick={() => setPicker(value => !value)}>{picker ? "收起选图" : "添加图片"}</Button></div>
        {card && <CardMaker key={card === "open" ? "open" : JSON.stringify(card)} draft={draft} seed={card === "open" ? null : card}
          imageCount={local.images.length} cover={local.images[0] ? previews[local.images[0].resource_id] : undefined} onClose={() => setCard(null)}
          onAdd={(cards, first) => {
            const changed = edit(latest => {
              if (latest.images.length + cards.length > draft.spec.stored_images_max) throw new Error("图片数量已变化，剩余位置不足。");
              return { images: first ? [...cards, ...latest.images] : [...latest.images, ...cards] };
            });
            if (!changed) throw new Error("请先核对当前平台稿，再加入图卡。");
          }} />}
        <ol className="ice-platform-images">
          {local.images.map((image, index) => {
            const key = imageKeys[index];
            const status = draft.image_status[index];
            const broken = status && !status.ok && draft.images[index]?.resource_id === image.resource_id;
            return <motion.li key={key} layout="position" transition={LAYOUT} className={broken ? "is-broken" : ""} data-position={index + 1}>
              <Thumb preview={previews[image.resource_id]} aspect={image.aspect} />
              <div className="ice-platform-image-meta">
                <span>{index === 0 ? <span className="ice-doc-chip is-ok">封面</span> : `第 ${index + 1} 张`} {draft.platform === "douyin" ? "" : image.caption}</span>
                {draft.platform === "douyin" && <Input value={image.caption} maxLength={100} placeholder="逐图说明（一句话）" aria-label={`第 ${index + 1} 张说明`}
                  onChange={event => setCaption(index, event.target.value)} />}
                {broken && <span className="ice-platform-error">文件缺失或已改变</span>}
                <div className="ice-doc-row">
                  <select value={image.aspect} aria-label={`第 ${index + 1} 张裁切比例`} onChange={event => setAspect(index, event.target.value as Aspect)}>
                    {aspects.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
                  <button type="button" className="ice-link-btn" disabled={index === 0} onClick={() => moveImage(index, -1)} aria-label={`第 ${index + 1} 张上移`}>上移</button>
                  <button type="button" className="ice-link-btn" disabled={index === local.images.length - 1} onClick={() => moveImage(index, 1)} aria-label={`第 ${index + 1} 张下移`}>下移</button>
                  {index > 0 && <button type="button" className="ice-link-btn" onClick={() => makeCover(index)}>设为封面</button>}
                  <button type="button" className="ice-link-btn" onClick={() => removeImage(index)} aria-label={`移除第 ${index + 1} 张`}>移除</button>
                </div>
              </div>
            </motion.li>;
          })}
        </ol>
        {picker && <ImagePicker key={draft.source_version_id} draftId={draftId} previews={previews} ensure={ensurePreviews} onPick={addImage} />}
        <p className="ice-doc-muted">裁切按居中输出副本，原图不变；导出时未裁切的图片保持原图字节。{spec.caption_hint ? spec.caption_hint + "。" : ""}</p>
      </section>

      <h4 className="ice-platform-group">检查</h4>
      {draft.notices.length > 0 && <details className="ice-doc-images" open={draft.notices.some(n => ["image_slot", "run_output", "copied", "summary", "split", "images_truncated", "body_truncated"].includes(n.kind) || Boolean(n.excerpt))}>
        <summary>来源转换说明（{draft.notices.length}）</summary>
        <ul className="ice-doc-issues">{draft.notices.map((notice, index) => {
          const present = notice.excerpt ? local.body.includes(notice.excerpt) : false;
          return <li key={index} data-severity="warning">{notice.message}
            {notice.excerpt && <span className="ice-doc-row ice-platform-notice-actions">
              {notice.in_body && (present ? <button type="button" className="ice-link-btn" onClick={() => omitExcerpt(notice.excerpt!)}>略去这段</button>
                : <span className="ice-doc-muted">已从{spec.body_label}略去</span>)}
              {notice.in_body && present && <span className="ice-doc-muted">保留为文字</span>}
              <button type="button" className="ice-link-btn" onClick={() => setCard({ template: notice.kind === "quote" ? "text" : "table", text: notice.excerpt! })}>将摘录制成图卡</button>
            </span>}</li>;
        })}</ul>
      </details>}
      {dirty ? <p className="ice-doc-muted">正在保存修改，检查结果稍后更新。</p> : <>
        <div className={"ice-doc-readiness" + (draft.complete ? " is-ok" : " is-bad")}>
          {draft.complete ? "可以导出：没有阻断问题" : `有 ${draft.issues.filter(i => i.severity === "error").length} 个问题需要处理后才能导出图片包`}</div>
        {draft.issues.length > 0 && <ul className="ice-doc-issues">{draft.issues.map((issue, index) =>
          <li key={index} data-severity={issue.severity}>{issue.position
            ? <button type="button" className="ice-link-btn" onClick={() => locate(issue.position)}>{issue.message}</button> : issue.message}
            {issue.kind === "body_long" && <div className="ice-doc-row"><SplitPanel key={draft.rules_version} draft={draft} settled={settled}
              onDone={result => { accept(result.draft); onChanged(); }} /></div>}
            {issue.kind === "no_image" && <div className="ice-doc-row"><Button size="sm" variant="ghost" onClick={() => setCard("open")}>用图卡把文字做成图片</Button></div>}
          </li>)}</ul>}
      </>}
      <RulesPanel draft={draft} onChanged={() => void reload()} />

      <AdaptPanel draft={draft} dirty={dirty} settled={settled} here={here}
                  onApplied={value => { accept(value); onChanged(); }} />

      <h4 className="ice-platform-group">预览与交付</h4>
      <NotePreview fields={local} previews={previews} channel={draft.channel.display_name} label={draft.platform_label}
                   defaultRatio={spec.preview_ratio} showCaptions={draft.platform === "douyin"} />

      {accountStopped && <p role="status">此稿绑定的账号已停用。恢复账号后可以继续交付。</p>}
      <div className="ice-doc-row ice-doc-actions ice-platform-actions" role="toolbar" aria-label="交付操作">
        <Button size="sm" disabled={accountStopped || busy?.startsWith("copy-")} loading={busy === "copy-title"} onClick={() => void copy("title")}>复制标题</Button>
        <Button size="sm" variant="primary" disabled={accountStopped || busy?.startsWith("copy-")} loading={busy === "copy-text"} onClick={() => void copy("text")}>复制{spec.body_label}与话题</Button>
        <Button size="sm" loading={busy === "export"} disabled={accountStopped || (!dirty && !draft.complete)} onClick={() => void exportPackage()}>导出图文包</Button>
        <Button size="sm" disabled={accountStopped} onClick={openCreator}>打开创作者后台</Button>
      </div>
      <p className="ice-doc-muted">导出包含 标题.txt、{draft.platform === "douyin" ? "作品描述.txt、图片说明.txt" : "正文.txt"}、话题.txt、发布文案.txt 与按顺序编号的图片（01-封面…）。在后台上传、预览并由你决定发表。</p>

      <h4 className="ice-platform-group">登记与实测</h4>
      <Publications draft={draft} onChanged={() => { void reload(); onChanged(); }} />
      <FieldTestPanel draft={draft} here={here} />
      <div className="ice-doc-row"><span style={{ flex: 1 }} />
        <button type="button" className="ice-link-btn" onClick={() => void archive()}>归档这份平台稿</button></div>
    </div>
  );
}
// Mirror compose_text: count the text sent to the platform, including separators and #.
function composedBodyCount(body: string, topics: string[]) {
  const tags = topics.map(topic => "#" + topic).join(" ");
  // Python str.strip also treats the four C0 separators as whitespace and leaves BOMs intact.
  const trailing = /[\p{White_Space}\u001c-\u001f]+$/u;
  const plain = (body.replace(trailing, "") + (tags ? "\n\n" + tags : ""))
    .replace(/^[\p{White_Space}\u001c-\u001f]+/u, "").replace(trailing, "");
  return Array.from(plain).length;
}
function Counter({ value, limit }: { value: number; limit: number }) {
  return <span className={"ice-doc-muted ice-platform-counter" + (value > limit ? " is-over" : "")}>{value}/{limit}</span>;
}
function TopicsEditor({ topics, maxTopics, maxLength, onChange }: {
  topics: string[]; maxTopics: number; maxLength: number; onChange: (topics: string[]) => void;
}) {
  const [text, setText] = React.useState("");
  const [error, setError] = React.useState("");
  const composing = React.useRef(false);
  const add = () => {
    if (composing.current || !text.trim()) return;
    // Match the engine's per-topic cleanup after splitting bulk input on commas, hashes and whitespace.
    const parts = text.split(/[\p{White_Space}\u001c-\u001f,，#＃]+/u)
      .map(part => part.replace(/[\[\]【】]/g, "")).filter(Boolean);
    const next = [...new Set([...topics, ...parts])];
    if (!parts.length) { setError("请输入至少一个话题。"); return; }
    if (parts.some(part => Array.from(part).length > maxLength)) {
      setError(`单个话题最多 ${maxLength} 字，请缩短后再添加。`);
      return;
    }
    if (next.length > maxTopics) {
      setError(`去重后有 ${next.length} 个话题，本地最多保存 ${maxTopics} 个。请减少后再添加。`);
      return;
    }
    if (next.length !== topics.length) onChange(next);
    setText(""); setError("");
  };
  return <div className="ice-platform-topics">
    <span>话题</span>
    {topics.map(topic => <span key={topic} className="ice-doc-chip ice-platform-topic">#{topic}
      <button type="button" className="ice-link-btn" aria-label={`删除话题 ${topic}`} onClick={() => onChange(topics.filter(t => t !== topic))}>×</button></span>)}
    <Input value={text} placeholder="输入话题后回车" aria-label="添加话题"
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onChange={event => { setText(event.target.value); setError(""); }}
      onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing && !composing.current) { event.preventDefault(); add(); } }} />
    <Button size="sm" disabled={!text.trim()} onClick={add}>添加话题</Button>
    {error && <p role="status" className="ice-platform-error">{error}</p>}
  </div>;
}
