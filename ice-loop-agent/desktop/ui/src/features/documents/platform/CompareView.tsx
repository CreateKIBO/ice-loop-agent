// 母稿更新对照：逐项（标题/正文/图片顺序）选择采纳。
import * as React from "react";

import { Button } from "../../../components/ui";
import { formatTime } from "../documentsApi";
import { type ImagePreview, type SourceCompare } from "./api";
import { Thumb } from "./images";

export function CompareView({ compare, previews, onAdopt, onCancel }: {
  compare: SourceCompare; previews: Record<string, ImagePreview>; onAdopt: (fields: Array<"title" | "body" | "images">) => Promise<void>; onCancel: () => void;
}) {
  const [pick, setPick] = React.useState<Record<"title" | "body" | "images", boolean>>(
    { title: compare.changed.title && !compare.edited.title, body: compare.changed.body && !compare.edited.body, images: compare.changed.images && !compare.edited.images });
  const [busy, setBusy] = React.useState(false);
  const fields = (["title", "body", "images"] as const).filter(k => pick[k]);
  const label = { title: "标题", body: "正文", images: "图片顺序" } as const;
  return <section className="ice-platform-compare" aria-label="对照母稿更新">
    <strong>对照母稿版本 {formatTime(compare.version_created_at)}</strong>
    {compare.same_source && <p className="ice-doc-muted">母稿内容与这份稿的来源相同，没有需要采纳的更新。</p>}
    {(["title", "body", "images"] as const).map(key => <label key={key} className="ice-platform-compare__row">
      <input type="checkbox" checked={pick[key]} disabled={!compare.changed[key]} onChange={event => setPick(p => ({ ...p, [key]: event.target.checked }))} />
      <span><strong>{label[key]}</strong> {compare.changed[key] ? "母稿有变化" : "无变化"}
        {compare.edited[key] && compare.changed[key] && <span className="ice-platform-error"> · 你改过这一项，采纳会覆盖你的平台专用修改</span>}
        {compare.changed[key] && key === "title" && <span className="ice-doc-muted"><br />新：{compare.candidate.title}</span>}
        {compare.changed[key] && key === "body" && <span className="ice-doc-muted ice-platform-excerpt"><br />新：{compare.candidate.body.slice(0, 240)}{compare.candidate.body.length > 240 ? "…" : ""}</span>}
        {compare.changed[key] && key === "images" && <span className="ice-platform-mini">{compare.candidate.images.map((i, n) =>
          <Thumb key={n} preview={previews[i.resource_id]} aspect="1:1" />)}</span>}
      </span></label>)}
    <div className="ice-doc-row">
      <Button size="sm" variant="primary" loading={busy} disabled={!fields.length} onClick={async () => { setBusy(true); try { await onAdopt(fields); } finally { setBusy(false); } }}>采纳所选</Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>暂不处理</Button></div>
    <p className="ice-doc-muted">图片按母稿新顺序更新时，会保留你为同一张原图设定的裁切比例。已导出或已登记的记录继续指向原快照。</p>
  </section>;
}
