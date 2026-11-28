// v3.33 平台稿工具：图卡模板（标题封面卡 / 文字卡 / 表格与代码卡）、平台规则与后台实测值、超长拆篇。
// 图卡在界面用 canvas 绘制（系统中文字体），作为派生图片入库，原图与正文不变。
import * as React from "react";

import { Button, Input } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { docRpc } from "../documentsApi";
import { type Platform, type ImagePreview, type PlatformDraft } from "./api";

export type CardTemplate = "cover" | "text" | "table";
export const CARD_TEMPLATES: Array<{ value: CardTemplate; label: string; hint: string }> = [
  { value: "cover", label: "标题封面卡", hint: "大标题压在第一张图上（或纯色底）" },
  { value: "text", label: "文字卡", hint: "一段文字排成一张图，适合纯文字笔记" },
  { value: "table", label: "表格/代码卡", hint: "等宽排版，保留换行，适合表格、代码与清单" },
];
const CARD_COLORS = [
  { bg: "#fff7ed", fg: "#7c2d12", accent: "#ea580c" }, { bg: "#f0fdf4", fg: "#14532d", accent: "#16a34a" },
  { bg: "#eff6ff", fg: "#1e3a8a", accent: "#2563eb" }, { bg: "#111827", fg: "#f9fafb", accent: "#f59e0b" },
];
const SANS = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif';
const MONO = '"Cascadia Mono","Consolas","Noto Sans Mono CJK SC","Menlo",monospace';
/** 平台默认图卡尺寸：小红书 3:4，抖音 9:16。 */
export function cardSize(platform: Platform): { width: number; height: number } {
  return platform === "douyin" ? { width: 1080, height: 1920 } : { width: 1080, height: 1440 };
}
/** 按字宽换行（中文逐字、英文按词），保留原有换行。 */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    if (!raw) { lines.push(""); continue; }
    const tokens = raw.match(/[A-Za-z0-9_.,:;'"!?@#%&*()\-+=/\\[\]{}<>]+|\s+|./gu) ?? [];
    let line = "";
    for (const token of tokens) {
      const next = line + token;
      if (ctx.measureText(next).width <= width || !line) { line = next; continue; }
      lines.push(line.trimEnd());
      line = token.trimStart();
      while (ctx.measureText(line).width > width && line.length > 1) {  // 超长单词按字符折断
        let cut = line.length - 1;
        while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > width) cut--;
        lines.push(line.slice(0, cut)); line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
export type CardInput = { template: CardTemplate; title: string; text: string; color: number; footer: string; image?: HTMLImageElement | null };
/** 绘制图卡，返回是否有文字因超出画布被省略。 */
export function drawCard(canvas: HTMLCanvasElement, platform: Platform, input: CardInput): { overflow: boolean } {
  const { width, height } = cardSize(platform);
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { overflow: false };
  const color = CARD_COLORS[input.color % CARD_COLORS.length];
  const pad = 96;
  let overflow = false;
  ctx.fillStyle = color.bg; ctx.fillRect(0, 0, width, height);
  if (input.template === "cover") {
    if (input.image) {
      const scale = Math.max(width / input.image.width, height / input.image.height);
      const w = input.image.width * scale, h = input.image.height * scale;
      ctx.drawImage(input.image, (width - w) / 2, (height - h) / 2, w, h);
      const shade = ctx.createLinearGradient(0, height * 0.35, 0, height);
      shade.addColorStop(0, "rgba(0,0,0,0)"); shade.addColorStop(1, "rgba(0,0,0,0.72)");
      ctx.fillStyle = shade; ctx.fillRect(0, 0, width, height);
    }
    const fg = input.image ? "#ffffff" : color.fg;
    ctx.font = `bold 96px ${SANS}`;
    const lines = wrap(ctx, input.title || "（标题）", width - pad * 2).slice(0, 5);
    const lineHeight = 128;
    let y = height - pad - 60 - lineHeight * (lines.length - 1);
    ctx.fillStyle = input.image ? "#ffffff" : color.accent;
    ctx.fillRect(pad, y - 150, 120, 14);
    ctx.fillStyle = fg; ctx.textBaseline = "alphabetic";
    for (const line of lines) { ctx.fillText(line, pad, y); y += lineHeight; }
    if (input.text) {
      ctx.font = `44px ${SANS}`; ctx.globalAlpha = 0.9;
      ctx.fillText(wrap(ctx, input.text, width - pad * 2)[0] ?? "", pad, y - lineHeight + 80);
      ctx.globalAlpha = 1;
    }
  } else {
    let y = pad + 40;
    if (input.title) {
      ctx.font = `bold 64px ${SANS}`; ctx.fillStyle = color.fg;
      for (const line of wrap(ctx, input.title, width - pad * 2).slice(0, 3)) { ctx.fillText(line, pad, y + 40); y += 88; }
      ctx.fillStyle = color.accent; ctx.fillRect(pad, y + 8, 120, 10); y += 80;
    }
    const mono = input.template === "table";
    const size = mono ? 36 : 48, lineHeight = mono ? 56 : 80;
    ctx.font = `${size}px ${mono ? MONO : SANS}`; ctx.fillStyle = color.fg;
    if (mono) { ctx.fillStyle = color.bg === "#111827" ? "#1f2937" : "rgba(255,255,255,0.75)"; ctx.fillRect(pad - 32, y - 16, width - (pad - 32) * 2, height - y - pad); ctx.fillStyle = color.fg; }
    const lines = wrap(ctx, input.text || "", width - pad * 2);
    const room = Math.floor((height - pad - 80 - y) / lineHeight);
    overflow = lines.length > room;
    for (const line of lines.slice(0, room)) { ctx.fillText(line, pad, y + size); y += lineHeight; }
  }
  if (input.footer) {
    ctx.font = `32px ${SANS}`; ctx.globalAlpha = 0.6; ctx.fillStyle = input.template === "cover" && input.image ? "#ffffff" : color.fg;
    ctx.fillText(input.footer, pad, height - 48); ctx.globalAlpha = 1;
  }
  return { overflow };
}
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise(resolve => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => resolve(null); image.src = src; });
}
/** 图卡制作：预览后入库为派生图片，加入平台稿（封面卡放第一张）。 */
export function CardMaker({ draft, seed, cover, onAdd, onClose }: {
  draft: PlatformDraft; seed: { template: CardTemplate; text: string; title?: string } | null; cover?: ImagePreview;
  onAdd: (resourceId: string, caption: string, first: boolean) => void; onClose: () => void;
}) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [template, setTemplate] = React.useState<CardTemplate>(seed?.template ?? "cover");
  const [title, setTitle] = React.useState(seed?.title ?? (seed ? "" : draft.title));
  const [text, setText] = React.useState(seed?.text ?? "");
  const [color, setColor] = React.useState(0);
  const [useCover, setUseCover] = React.useState(Boolean(cover?.preview));
  const [overflow, setOverflow] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [image, setImage] = React.useState<HTMLImageElement | null>(null);
  React.useEffect(() => { let live = true; if (cover?.preview) void loadImage(cover.preview).then(value => { if (live) setImage(value); }); return () => { live = false; }; }, [cover?.preview]);
  React.useEffect(() => {
    if (!canvas.current) return;
    const result = drawCard(canvas.current, draft.platform, { template, title, text, color, footer: draft.channel.display_name,
      image: template === "cover" && useCover ? image : null });
    setOverflow(result.overflow);
  }, [template, title, text, color, useCover, image, draft.platform, draft.channel.display_name]);
  const add = async (first: boolean) => {
    if (!canvas.current) return;
    setBusy(true);
    try {
      const name = (CARD_TEMPLATES.find(t => t.value === template)?.label ?? "图卡") + "·" + (title || text).slice(0, 20);
      const view = await docRpc<{ resource_id: string }>("channels.card_import", { data_url: canvas.current.toDataURL("image/png"), name, template });
      onAdd(view.resource_id, template === "cover" ? "封面" : (title || text).slice(0, 30), first);
      toast.success({ title: "图卡已加入图片", detail: "图卡是派生图片，原图和正文不变；可以继续调整顺序与裁切。" });
      onClose();
    } catch (problem) { toast.error({ title: "图卡没有加入", detail: (problem as Error).message }); }
    finally { setBusy(false); }
  };
  const size = cardSize(draft.platform);
  return <section className="ice-platform-card" aria-label="图卡制作">
    <div className="ice-doc-row"><strong>图卡制作</strong><span className="ice-doc-muted">{size.width}×{size.height}</span><span style={{ flex: 1 }} />
      <button type="button" className="ice-link-btn" onClick={onClose}>收起</button></div>
    <div className="ice-doc-row" role="radiogroup" aria-label="图卡模板">
      {CARD_TEMPLATES.map(t => <button key={t.value} type="button" role="radio" aria-checked={template === t.value} title={t.hint}
        className={"ice-doc-chip" + (template === t.value ? " is-ok" : "")} onClick={() => setTemplate(t.value)}>{t.label}</button>)}
    </div>
    <label>标题<Input value={title} maxLength={60} onChange={event => setTitle(event.target.value)} aria-label="图卡标题" /></label>
    <label>{template === "cover" ? "副标题（可选）" : "文字"}<textarea className="ice-platform-body" rows={template === "cover" ? 2 : 6} maxLength={3000}
      value={text} onChange={event => setText(event.target.value)} aria-label="图卡文字" /></label>
    <div className="ice-doc-row">
      {CARD_COLORS.map((c, n) => <button key={n} type="button" className="ice-platform-swatch" aria-label={`配色 ${n + 1}`} aria-pressed={color === n}
        style={{ background: c.bg, borderColor: color === n ? c.accent : "transparent", color: c.fg }} onClick={() => setColor(n)}>文</button>)}
      {template === "cover" && cover?.preview && <label className="ice-platform-check"><input type="checkbox" checked={useCover}
        onChange={event => setUseCover(event.target.checked)} />用第 1 张图作底</label>}
    </div>
    <canvas ref={canvas} className="ice-platform-card__canvas" aria-label="图卡预览" />
    {overflow && <p className="ice-platform-error" role="status">文字太多，超出部分没有画进图卡；请删减，或分成两张图卡。</p>}
    <div className="ice-doc-row">
      <Button size="sm" variant="primary" loading={busy} onClick={() => void add(template === "cover")}>{template === "cover" ? "加入为封面（第 1 张）" : "加入到图片末尾"}</Button>
      {template !== "cover" && <Button size="sm" disabled={busy} onClick={() => void add(true)}>加入为第 1 张</Button>}
    </div>
  </section>;
}
