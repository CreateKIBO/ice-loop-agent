import type { Platform } from "./api";

export type CardTemplate = "cover" | "text" | "table";
export const CARD_TEMPLATES: Array<{ value: CardTemplate; label: string; hint: string }> = [
  { value: "cover", label: "标题封面卡", hint: "大标题压在第一张图上（或纯色底）" },
  { value: "text", label: "文字卡", hint: "按阅读顺序把文字排成图卡，适合纯文字笔记" },
  { value: "table", label: "表格/代码卡", hint: "等宽排版，保留换行，适合表格、代码与清单" },
];
export const CARD_COLORS = [
  { bg: "#fff7ed", fg: "#7c2d12", accent: "#ea580c" }, { bg: "#f0fdf4", fg: "#14532d", accent: "#16a34a" },
  { bg: "#eff6ff", fg: "#1e3a8a", accent: "#2563eb" }, { bg: "#111827", fg: "#f9fafb", accent: "#f59e0b" },
];
const SANS = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif';
const MONO = '"Cascadia Mono","Consolas","Noto Sans Mono CJK SC","Menlo",monospace';
/** 平台默认图卡尺寸：小红书 3:4，抖音 9:16。 */
export function cardSize(platform: Platform): { width: number; height: number } {
  return platform === "douyin" ? { width: 1080, height: 1920 } : { width: 1080, height: 1440 };
}
const pad = 96;
const usableWidth = 1080 - 2 * pad;
const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });

function* cardTokens(paragraph: string) {
  let word = "";
  for (const {segment} of graphemes.segment(paragraph)) {
    if (/^[!-~]$/.test(segment)) { word += segment; continue; }
    if (word) { yield word; word = ""; }
    yield segment;
  }
  if (word) yield word;
}

/** Keep short ASCII words together. Long words and Chinese wrap at visible character boundaries. */
function wrapCardLines(ctx: CanvasRenderingContext2D, text: string): string[] {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n")) {
    let line = "";
    for (const token of cardTokens(paragraph)) {
      if (ctx.measureText(token).width <= usableWidth) {
        if (line && ctx.measureText(line + token).width > usableWidth) { lines.push(line); line = ""; }
        line += token;
        continue;
      }
      for (const {segment} of graphemes.segment(token)) {
        if (line && ctx.measureText(line + segment).width > usableWidth) { lines.push(line); line = ""; }
        line += segment;
      }
    }
    lines.push(line);
  }
  return lines;
}

export type CardInput = { template: CardTemplate; title: string; text: string; color: number; footer: string; image?: HTMLImageElement | null };

export function planCard(ctx: CanvasRenderingContext2D, platform: Platform, input: CardInput) {
  const cover = input.template === "cover";
  const mono = input.template === "table";
  const {width, height} = cardSize(platform);
  const titleFont = `bold ${cover ? 96 : 64}px ${SANS}`;
  const size = cover ? 44 : mono ? 36 : 48;
  const bodyFont = `${size}px ${mono ? MONO : SANS}`;
  const lineHeight = mono ? 56 : 80;
  ctx.font = titleFont;
  const title = input.title || (cover ? "（标题）" : "");
  const heading = title ? wrapCardLines(ctx, title) : [];
  const titleLimit = cover ? 5 : 3;
  const titles = heading.slice(0, titleLimit);
  ctx.font = bodyFont;
  const lines = wrapCardLines(ctx, input.text);
  const bodyY = pad + 40 + (titles.length ? titles.length * 88 + 80 : 0);
  const room = cover ? 1 : Math.max(1, Math.floor((height - pad - 80 - bodyY) / lineHeight));
  const pages: string[][] = [];
  for (let i = 0; i < (cover ? 1 : lines.length); i += room) pages.push(lines.slice(i, i + room));
  let error = "";
  if (heading.length > titleLimit) error = `标题需要 ${heading.length} 行，当前模板最多容纳 ${titleLimit} 行，请缩短标题。`;
  else if (cover && lines.length > 1) error = "封面副标题只能放一行，请缩短或改用文字卡。";
  return {width, height, titleFont, titles, bodyFont, bodyY, size, lineHeight, pages, error};
}

export function drawCardPage(canvas: HTMLCanvasElement, input: CardInput, plan: ReturnType<typeof planCard>, page: number) {
  const {width, height, titles, pages} = plan;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建图卡画布");
  const color = CARD_COLORS[input.color];
  const cover = input.template === "cover";
  const photo = cover && input.image;
  ctx.fillStyle = color.bg; ctx.fillRect(0, 0, width, height);
  if (photo) {
    const scale = Math.max(width / photo.width, height / photo.height);
    const w = photo.width * scale, h = photo.height * scale;
    ctx.drawImage(photo, (width - w) / 2, (height - h) / 2, w, h);
    const shade = ctx.createLinearGradient(0, height * 0.35, 0, height);
    shade.addColorStop(0, "rgba(0,0,0,0)"); shade.addColorStop(1, "rgba(0,0,0,0.72)");
    ctx.fillStyle = shade; ctx.fillRect(0, 0, width, height);
  }
  const fg = photo ? "#ffffff" : color.fg;
  let y = cover ? height - pad - 60 - 128 * (titles.length - 1) : pad + 80;
  ctx.font = plan.titleFont; ctx.fillStyle = fg;
  for (const line of titles) { ctx.fillText(line, pad, y, usableWidth); y += cover ? 128 : 88; }
  if (titles.length) {
    ctx.fillStyle = photo ? "#ffffff" : color.accent;
    ctx.fillRect(pad, cover ? height - pad - 210 - 128 * (titles.length - 1) : plan.bodyY - 72, 120, cover ? 14 : 10);
  }
  if (input.template === "table") {
    ctx.fillStyle = color.bg === "#111827" ? "#1f2937" : "rgba(255,255,255,0.75)";
    ctx.fillRect(pad - 32, plan.bodyY - 16, width - (pad - 32) * 2, height - plan.bodyY - pad);
  }
  ctx.font = plan.bodyFont; ctx.fillStyle = fg;
  y = cover ? height - pad : plan.bodyY + plan.size;
  for (const line of pages[page]) { ctx.fillText(line, pad, y, usableWidth); y += plan.lineHeight; }
  ctx.font = `32px ${SANS}`; ctx.globalAlpha = 0.6;
  const pageLabel = pages.length > 1 ? `${page + 1}/${pages.length}` : "";
  ctx.fillText(input.footer, pad, height - 48, usableWidth - (pageLabel ? 120 : 0));
  if (pageLabel) { ctx.textAlign = "right"; ctx.fillText(pageLabel, width - pad, height - 48); }
}
