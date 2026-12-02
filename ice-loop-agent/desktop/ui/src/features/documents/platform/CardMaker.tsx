// v3.33 平台稿工具：图卡模板（标题封面卡 / 文字卡 / 表格与代码卡）、平台规则与后台实测值、超长拆篇。
// 图卡在界面用 canvas 绘制（系统中文字体），作为派生图片入库，原图与正文不变。
import * as React from "react";

import { Button, Input } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { docRpc } from "../documentsApi";
import type { DraftImage, ImagePreview, PlatformDraft } from "./api";
import { accountStore } from "../../../data/client";
import { useAlive } from "./shared";
import { CARD_COLORS, CARD_TEMPLATES, cardSize, drawCardPage, planCard, type CardInput, type CardTemplate } from "./cardLayout";

export type { CardTemplate } from "./cardLayout";

// Bound layout work even when an oversized paste is kept intact for editing.
function exceedsCharacters(value: string, max: number) {
  return value.length > max && (value.length > 2 * max || Array.from(value).length > max);
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => resolve(null); image.src = src; });
}
/** 图卡制作：预览后入库为派生图片，加入平台稿（封面卡放第一张）。 */
export function CardMaker({ draft, seed, cover, imageCount, onAdd, onClose }: {
  draft: PlatformDraft; seed: { template: CardTemplate; text: string; title?: string } | null; cover?: ImagePreview;
  imageCount: number; onAdd: (cards: DraftImage[], first: boolean) => void; onClose: () => void;
}) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [template, setTemplate] = React.useState<CardTemplate>(seed?.template ?? "cover");
  const [title, setTitle] = React.useState(seed?.title ?? (seed ? "" : draft.title));
  const [text, setText] = React.useState(seed?.text ?? "");
  const [color, setColor] = React.useState(0);
  const [useCover, setUseCover] = React.useState(Boolean(cover?.preview));
  const [page, setPage] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [photo, setPhoto] = React.useState<{src: string; image: HTMLImageElement | null} | null>(null);
  const [failure, setFailure] = React.useState<{input: CardInput; message: string} | null>(null);
  const [owner] = React.useState(accountStore.get);
  const alive = useAlive();
  const lock = React.useRef(false);
  const staged = React.useRef<{input: CardInput; cards: DraftImage[]} | null>(null);
  const src = cover?.preview;
  React.useEffect(() => {
    let live = true;
    if (src) void loadImage(src).then(image => { if (live) setPhoto({src, image}); });
    return () => { live = false; };
  }, [src]);
  const wantsPhoto = template === "cover" && useCover && Boolean(src);
  const image = wantsPhoto && photo?.src === src ? photo?.image : null;
  const input = React.useMemo(() => ({template, title, text, color, footer: draft.channel.display_name, image}),
    [template, title, text, color, draft.channel.display_name, image]);
  let inputError = "";
  if (exceedsCharacters(text, 4000)) inputError = "一次最多排 4000 字，请分段制作。";
  else if (exceedsCharacters(title, 100)) inputError = "图卡标题超过 100 字，请缩短标题。";
  const plan = React.useMemo(() => {
    if (inputError) return null;
    const ctx = document.createElement("canvas").getContext("2d");
    return ctx ? planCard(ctx, draft.platform, input) : null;
  }, [draft.platform, input, inputError]);
  const total = plan?.pages.length ?? 0;
  const current = Math.max(0, Math.min(page, total - 1));
  React.useLayoutEffect(() => {
    if (canvas.current && plan) drawCardPage(canvas.current, input, plan, current);
  }, [input, plan, current]);
  const remaining = draft.spec.stored_images_max - imageCount;
  let blocked = inputError || (plan ? plan.error : "无法创建图卡画布。");
  if (!blocked && total > remaining) blocked = `这组图卡需要 ${total} 个图片位置，当前只剩 ${remaining} 个。请减少页数或移除部分图片。`;
  if (!blocked && wantsPhoto && !image) blocked = photo?.src === src ? "底图读取失败，可取消使用底图。" : "正在读取封面底图…";
  const add = async (first: boolean) => {
    if (!plan || blocked || lock.current || owner !== accountStore.get()) return;
    lock.current = true; setBusy(true); setFailure(null);
    const here = () => alive.current && owner === accountStore.get();
    // Keep only acknowledged pages for this exact preview so a retry resumes in order.
    if (staged.current?.input !== input) staged.current = {input, cards: []};
    const cards = staged.current.cards;
    const output = document.createElement("canvas");
    try {
      const label = CARD_TEMPLATES.find(t => t.value === template)!.label;
      const caption = template === "cover" ? "封面" : Array.from(title || text).slice(0, 30).join("");
      while (cards.length < total && here()) {
        const index = cards.length;
        const suffix = total > 1 ? `（${index + 1}/${total}）` : "";
        drawCardPage(output, input, plan, index);
        const view = await docRpc<{resource_id: string}>("channels.card_import", {account_id: owner,
          data_url: output.toDataURL("image/png"), name: label + suffix + "·" + caption, template});
        cards.push({resource_id: view.resource_id, caption: caption + suffix, aspect: "original"});
      }
      if (!here()) return;
      onAdd(cards, first);
      toast.success({title: total > 1 ? `已按顺序加入 ${total} 张图卡` : "图卡已加入图片"});
      onClose();
    } catch (problem) {
      if (here()) setFailure({input, message: (problem as Error).message + `。已入库 ${cards.length}/${total} 页，整组尚未加入平台稿。`});
    } finally {
      output.width = output.height = 1;
      lock.current = false;
      if (here()) setBusy(false);
    }
  };
  const size = cardSize(draft.platform);
  return <section className="ice-platform-card" aria-label="图卡制作">
    <div className="ice-doc-row"><strong>图卡制作</strong><span className="ice-doc-muted">{size.width}×{size.height}</span><span style={{ flex: 1 }} />
      <button type="button" className="ice-link-btn" disabled={busy} onClick={onClose}>收起</button></div>
    <div className="ice-doc-row" role="radiogroup" aria-label="图卡模板">
      {CARD_TEMPLATES.map(t => <button key={t.value} type="button" role="radio" disabled={busy} aria-checked={template === t.value} title={t.hint}
        className={"ice-doc-chip" + (template === t.value ? " is-ok" : "")} onClick={() => setTemplate(t.value)}>{t.label}</button>)}
    </div>
    <label>标题<Input disabled={busy} value={title} onChange={event => setTitle(event.target.value)} aria-label="图卡标题" /></label>
    <label>{template === "cover" ? "副标题（可选）" : "文字"}<textarea disabled={busy} className="ice-platform-body" rows={template === "cover" ? 2 : 6}
      value={text} onChange={event => setText(event.target.value)} aria-label="图卡文字" /></label>
    <div className="ice-doc-row">
      {CARD_COLORS.map((c, n) => <button key={n} type="button" disabled={busy} className="ice-platform-swatch" aria-label={`配色 ${n + 1}`} aria-pressed={color === n}
        style={{ background: c.bg, borderColor: color === n ? c.accent : "transparent", color: c.fg }} onClick={() => setColor(n)}>文</button>)}
      {template === "cover" && cover?.preview && <label className="ice-platform-check"><input type="checkbox" disabled={busy} checked={useCover}
        onChange={event => setUseCover(event.target.checked)} />用第 1 张图作底</label>}
    </div>
    <canvas hidden={!plan} ref={canvas} className="ice-platform-card__canvas" aria-label="图卡预览" />
    {total > 1 && <div className="ice-doc-row" aria-label="图卡翻页">
      <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>上一张</Button>
      <span role="status">第 {current + 1} / {total} 张</span>
      <Button size="sm" disabled={current + 1 === total} onClick={() => setPage(current + 1)}>下一张</Button>
    </div>}
    {blocked && <p className="ice-platform-error" role="status">{blocked}</p>}
    {failure?.input === input && <p className="ice-platform-error" role="alert">{failure.message}</p>}
    <div className="ice-doc-row">
      <Button size="sm" variant="primary" loading={busy} disabled={busy || Boolean(blocked)} onClick={() => void add(template === "cover")}>
        {template === "cover" ? "加入为封面（第 1 张）" : total > 1 ? `将 ${total} 张加入末尾` : "加入到图片末尾"}</Button>
      {template !== "cover" && <Button size="sm" disabled={busy || Boolean(blocked)} onClick={() => void add(true)}>
        {total > 1 ? "整组放在最前" : "加入为第 1 张"}</Button>}
    </div>
  </section>;
}
