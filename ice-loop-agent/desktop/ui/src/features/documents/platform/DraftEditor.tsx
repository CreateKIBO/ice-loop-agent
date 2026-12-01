// 单份平台稿的编辑器：自动保存、母稿更新、内容、图片、检查、改编、预览、交付与记录。
import * as React from "react";
import { motion } from "motion/react";

import { Button, Input, Spinner } from "../../../components/ui";
import { ErrorNote } from "../../../components/ErrorNote";
import { toast } from "../../../components/toast";
import { copyPlainText } from "../../../data/clipboard";
import { openWebsite } from "../../../data/websites";
import { docRpc, formatTime } from "../documentsApi";
import { ASPECTS, type Aspect, type ImagePreview, type PlatformDraft, type SaveResult, type SourceCompare } from "./api";
import { fieldsOf, sameFields, type Fields } from "./shared";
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

export function DraftEditor({ draftId, revision, flush, here, onChanged }: {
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
  const [card, setCard] = React.useState<{ template: CardTemplate; text: string; title?: string } | null | "open">(null);
  const [paragraphs, setParagraphs] = React.useState<Array<{ block_id: string; kind: string; text: string }> | null>(null);
  const [showParagraphs, setShowParagraphs] = React.useState(false);
  const bodyRef = React.useRef<HTMLTextAreaElement>(null);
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
  /** 在正文光标处插入原文段落（前后补空行）。 */
  const insertParagraph = (text: string) => {
    const area = bodyRef.current, body = local.body;
    const at = area && document.activeElement === area ? area.selectionStart : body.length;
    const before = body.slice(0, at).replace(/\s*$/, ""), after = body.slice(at).replace(/^\s*/, "");
    edit({ body: [before, text, after].filter(Boolean).join("\n\n") });
  };
  /** 略去：从正文里删掉某段转换来的原文（找不到就提示，不猜测）。 */
  const omitExcerpt = (excerpt: string) => {
    if (!local.body.includes(excerpt)) { toast.info({ title: "正文里已经没有这段原文" }); return; }
    edit({ body: local.body.replace(excerpt, "").replace(/\n{3,}/g, "\n\n").trim() });
  };
  const locate = (position: number) => {
    const row = document.querySelector(`.ice-platform-images li[data-position="${position}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    row?.classList.add("ice-doc-flash"); window.setTimeout(() => row?.classList.remove("ice-doc-flash"), 1200);
  };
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
        <button type="button" className="ice-link-btn" onClick={() => void startCompare()}>对照当前编辑</button></p>}
      {compare && <CompareView compare={compare} previews={previews} onCancel={() => setCompare(null)} onAdopt={async fields => {
        try {
          const current = await settled();
          accept(await docRpc<PlatformDraft>("channels.source_adopt", { draft_id: draftId, revision: current.revision, version_id: compare.version_id, fields }));
          setCompare(null); toast.success({ title: "已采纳母稿更新", detail: "未选的部分保持平台稿原样。" }); onChanged();
        } catch (problem) { toast.error({ title: "没有采纳", detail: (problem as Error).message }); }
      }} />}

      <h4 className="ice-platform-group">内容</h4>
      <label><span className="ice-platform-label-row">标题<Counter value={draft.counts.title} limit={rules.title_max.value} local={local.title.length} /></span>
        <Input value={local.title} maxLength={100} onChange={event => edit({ title: event.target.value })} aria-label="平台稿标题" /></label>
      <label><span className="ice-platform-label-row">{spec.body_label}<Counter value={draft.counts.body} limit={rules.body_max.value} local={local.body.length} /></span>
        <textarea ref={bodyRef} className="ice-platform-body" value={local.body} rows={draft.platform === "douyin" ? 5 : 10} maxLength={20000} aria-label={spec.body_label}
                  onChange={event => edit({ body: event.target.value })} /></label>
      <div className="ice-doc-row">
        <button type="button" className="ice-link-btn" aria-expanded={showParagraphs} onClick={() => {
          setShowParagraphs(value => !value);
          if (!paragraphs) void docRpc<Array<{ block_id: string; kind: string; text: string }>>("channels.source_paragraphs", { draft_id: draftId })
            .then(rows => { if (here()) setParagraphs(rows); }).catch(problem => toast.error({ title: "没有读取原文", detail: (problem as Error).message }));
        }}>{showParagraphs ? "收起原文段落" : "插入原文段落"}</button>
        <span className="ice-doc-muted">来自来源版本；先在{spec.body_label}里点一下光标位置，再选段落插入</span>
      </div>
      {showParagraphs && <ol className="ice-platform-paragraphs" aria-label="原文段落">
        {(paragraphs ?? []).map((item, n) => <li key={item.block_id + n}>
          <span className={item.kind === "heading" ? "is-heading" : ""}>{item.text.length > 120 ? item.text.slice(0, 120) + "…" : item.text}</span>
          <span className="ice-doc-row">
            {local.body.includes(item.text) && <span className="ice-doc-muted">已在{spec.body_label}中</span>}
            <button type="button" className="ice-link-btn" onMouseDown={event => event.preventDefault()} onClick={() => insertParagraph(item.text)}
                    aria-label={`插入原文段落 ${n + 1}`}>插入</button>
            <button type="button" className="ice-link-btn" onClick={() => setCard({ template: item.kind === "code" || item.kind === "raw" ? "table" : "text", text: item.text })}>做成图卡</button>
          </span></li>)}
        {paragraphs?.length === 0 && <li className="ice-doc-muted">来源版本里没有文字段落。</li>}
      </ol>}
      <TopicsEditor topics={local.topics} onChange={topics => edit({ topics })} />

      <section aria-label="图片顺序">
        <div className="ice-doc-row"><strong>图片（{local.images.length}）</strong><span className="ice-doc-muted">第 1 张为封面 · 建议不超过 {rules.images_max.value} 张</span>
          <span style={{ flex: 1 }} /><Button size="sm" variant="ghost" onClick={() => setCard(value => value ? null : "open")}>图卡</Button>
          <Button size="sm" variant="ghost" onClick={() => setPicker(value => !value)}>{picker ? "收起选图" : "添加图片"}</Button></div>
        {card && <CardMaker key={card === "open" ? "open" : card.text.slice(0, 30)} draft={draft} seed={card === "open" ? null : card}
          cover={local.images[0] ? previews[local.images[0].resource_id] : undefined} onClose={() => setCard(null)}
          onAdd={(resource_id, caption, first) => {
            const image = { resource_id, caption, aspect: "original" as Aspect };
            edit({ images: first ? [image, ...local.images] : [...local.images, image] });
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
        {picker && <ImagePicker draftId={draftId} previews={previews} ensure={ensurePreviews} onPick={addImage} />}
        <p className="ice-doc-muted">裁切按居中输出副本，原图不变；导出时未裁切的图片保持原图字节。{spec.caption_hint ? spec.caption_hint + "。" : ""}</p>
      </section>

      <h4 className="ice-platform-group">检查</h4>
      {draft.notices.length > 0 && <details className="ice-doc-images" open={draft.notices.some(n => ["image_slot", "run_output", "copied", "summary", "split"].includes(n.kind) || Boolean(n.excerpt))}>
        <summary>来源转换说明（{draft.notices.length}）</summary>
        <ul className="ice-doc-issues">{draft.notices.map((notice, index) => {
          const present = notice.excerpt ? local.body.includes(notice.excerpt) : false;
          return <li key={index} data-severity="warning">{notice.message}
            {notice.excerpt && <span className="ice-doc-row ice-platform-notice-actions">
              {notice.in_body && (present ? <button type="button" className="ice-link-btn" onClick={() => omitExcerpt(notice.excerpt!)}>略去这段</button>
                : <span className="ice-doc-muted">已从{spec.body_label}略去</span>)}
              {notice.in_body && present && <span className="ice-doc-muted">保留为文字</span>}
              <button type="button" className="ice-link-btn" onClick={() => setCard({ template: notice.kind === "quote" ? "text" : "table", text: notice.excerpt! })}>制成图卡</button>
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

      <div className="ice-doc-row ice-doc-actions ice-platform-actions" role="toolbar" aria-label="交付操作">
        <Button size="sm" loading={busy === "copy-title"} onClick={() => void copy("title")}>复制标题</Button>
        <Button size="sm" variant="primary" loading={busy === "copy-text"} onClick={() => void copy("text")}>复制{spec.body_label}与话题</Button>
        <Button size="sm" loading={busy === "export"} disabled={!dirty && !draft.complete} onClick={() => void exportPackage()}>导出图文包</Button>
        <Button size="sm" onClick={openCreator}>打开创作者后台</Button>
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
function Counter({ value, limit, local }: { value: number; limit: number; local: number }) {
  const shown = Math.max(value, local);
  return <span className={"ice-doc-muted ice-platform-counter" + (shown > limit ? " is-over" : "")}>{shown}/{limit}</span>;
}
function TopicsEditor({ topics, onChange }: { topics: string[]; onChange: (topics: string[]) => void }) {
  const [text, setText] = React.useState("");
  const add = () => {
    const parts = text.split(/[\s,，#＃]+/).map(t => t.trim()).filter(Boolean);
    if (parts.length) onChange([...topics, ...parts.filter(p => !topics.includes(p))].slice(0, 30));
    setText("");
  };
  return <div className="ice-platform-topics">
    <span>话题</span>
    {topics.map(topic => <span key={topic} className="ice-doc-chip ice-platform-topic">#{topic}
      <button type="button" className="ice-link-btn" aria-label={`删除话题 ${topic}`} onClick={() => onChange(topics.filter(t => t !== topic))}>×</button></span>)}
    <Input value={text} placeholder="输入话题后回车" aria-label="添加话题" onChange={event => setText(event.target.value)}
           onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} onBlur={add} />
  </div>;
}
