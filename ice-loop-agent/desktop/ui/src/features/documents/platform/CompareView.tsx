// 对照的是当前平台稿与实际采纳结果，包括保留的逐图裁切。
import * as React from "react";
import { Button } from "../../../components/ui";
import { formatTime } from "../documentsApi";
import type { DraftImage, ImagePreview, SourceCompare } from "./api";
import { Thumb } from "./images";

const keys = ["title", "body", "images"] as const;
type Field = typeof keys[number];

function ImageList({ images, previews }: { images: DraftImage[]; previews: Record<string, ImagePreview> }) {
  if (!images.length) return <p>无图片</p>;
  return <ol className="ice-source-images">{images.map((image, index) =>
    <li key={index}><Thumb preview={previews[image.resource_id]} aspect={image.aspect} />
      <span>{index === 0 ? "封面" : `第 ${index + 1} 张`} · {image.caption || "无图注"} · {image.aspect === "original" ? "原图" : image.aspect}
        <small>{previews[image.resource_id]?.title} {image.resource_id}</small></span></li>)}</ol>;
}

function BodyDifference({ current, candidate }: { current: string; candidate: string }) {
  const a = Array.from(current), b = Array.from(candidate);
  let first = 0;
  while (first < a.length && first < b.length && a[first] === b[first]) first++;
  if (first === a.length && first === b.length) return <p>当前内容已与候选一致。</p>;
  let suffix = 0;
  while (suffix < Math.min(a.length, b.length) - first && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const excerpt = (text: string[]) => {
    const end = text.length - suffix;
    return <>{first > 20 && "…"}{text.slice(Math.max(0, first - 20), first).join("")}
      <mark>{text.slice(first, Math.min(end, first + 60)).join("") || "（此处无文字）"}</mark>
      {end > first + 60 && "…"}{text.slice(end, end + 20).join("")}{suffix > 20 && "…"}
    </>;
  };
  return <div>
    <p>首处差异在第 {first + 1} 字</p>
    <p className="ice-platform-excerpt">当前稿 · {excerpt(a)}</p>
    <p className="ice-platform-excerpt">采纳后 · {excerpt(b)}</p>
    <details><summary>查看两版全文</summary>
      <p>当前稿</p><pre className="ice-platform-review-value">{current || "（空）"}</pre>
      <p>采纳后</p><pre className="ice-platform-review-value">{candidate || "（空）"}</pre>
    </details>
  </div>;
}

export function CompareView({ compare, previews, stale, onRefresh, onAdopt, onCancel }: {
  compare: SourceCompare; previews: Record<string, ImagePreview>; stale: boolean; onRefresh: () => void;
  onAdopt: (fields: Field[]) => Promise<void>; onCancel: () => void;
}) {
  const bodyTruncation = compare.notices.find(notice => notice.kind === "body_truncated");
  const [pick, setPick] = React.useState<Record<Field, boolean>>({
    title: compare.changed.title && !compare.edited.title, body: compare.changed.body && !compare.edited.body && !bodyTruncation,
    images: compare.changed.images && !compare.edited.images,
  });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const fields = keys.filter(k => pick[k]);
  const label = { title: "标题", body: "正文或作品描述", images: "图片顺序、图注和裁切" };
  async function confirm() {
    setBusy(true);
    try { await onAdopt(fields); }
    catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="ice-platform-compare" aria-label="对照母稿更新">
    <strong>对照母稿版本 {formatTime(compare.version_created_at)} · 平台稿第 {compare.revision} 版</strong>
    {compare.same_source && <p>母稿内容与来源版本相同。</p>}
    {keys.map(key => <div key={key}>
      <label className="ice-platform-compare__row"><input type="checkbox" aria-label={`采纳${label[key]}`} checked={pick[key]}
        disabled={!compare.changed[key] || busy || stale || Boolean(error)} onChange={event => setPick(p => ({ ...p, [key]: event.target.checked }))} />
        <strong>{label[key]}</strong> {compare.changed[key] ? "可对照更新" : "无变化"}</label>
      {compare.edited[key] && compare.changed[key] && <p className="ice-platform-error">你改过这一项，请核对采纳后的内容。</p>}
      {compare.changed[key] && key === "title" && <><p>当前稿 · {compare.current.title}</p><p>采纳后 · {compare.candidate.title}</p></>}
      {key === "body" && bodyTruncation && <p className="ice-platform-error">{bodyTruncation.message}</p>}
      {compare.changed[key] && key === "body" && <BodyDifference current={compare.current.body} candidate={compare.candidate.body} />}
      {compare.changed[key] && key === "images" && <>
        <p>当前图集</p><ImageList images={compare.current.images} previews={previews} />
        <p>采纳后的图集</p><ImageList images={compare.candidate.images} previews={previews} />
      </>}
    </div>)}
    {compare.notices.filter(n => ["image_unavailable", "images_truncated"].includes(n.kind)).map((n, i) => <p key={i}>{n.message}</p>)}
    {stale && <p role="status">平台稿已修改，请重新对照。</p>}
    {error && <p role="alert">{error}</p>}
    <div className="ice-doc-row">
      <Button size="sm" variant="primary" loading={busy} disabled={busy || !fields.length || stale || Boolean(error)}
        onClick={() => void confirm()}>采纳所选</Button>
      <Button size="sm" disabled={busy} onClick={onRefresh}>重新对照</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>暂不处理</Button>
    </div>
  </section>;
}
