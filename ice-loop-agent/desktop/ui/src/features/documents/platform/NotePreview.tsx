// 手机卡片预览：模拟滑动顺序、居中裁切与文案。
import * as React from "react";

import { ASPECTS, type ImagePreview } from "./api";
import { type Fields } from "./shared";

export function NotePreview({ fields, previews, channel, label, defaultRatio, showCaptions }: {
  fields: Fields; previews: Record<string, ImagePreview>; channel: string; label: string; defaultRatio: string; showCaptions: boolean;
}) {
  const [index, setIndex] = React.useState(0);
  const count = fields.images.length;
  const current = Math.min(index, Math.max(0, count - 1));
  const image = fields.images[current];
  const ratio = image ? ASPECTS.find(a => a.value === image.aspect)?.ratio : undefined;
  return <div className="ice-platform-phone" aria-label={`${label}预览`}>
    <div className="ice-platform-phone__head">{channel}</div>
    <div className="ice-platform-phone__media" style={{ aspectRatio: ratio ?? defaultRatio }} tabIndex={count > 1 ? 0 : undefined}
         role="group" aria-roledescription="轮播" aria-label={`第 ${current + 1} 张，共 ${count} 张；左右方向键切换`}
         onKeyDown={event => {
           if (event.key === "ArrowLeft" && current > 0) { event.preventDefault(); setIndex(current - 1); }
           if (event.key === "ArrowRight" && current < count - 1) { event.preventDefault(); setIndex(current + 1); }
         }}>
      {image && previews[image.resource_id]?.preview
        ? <img key={current + image.resource_id} className="ice-platform-phone__img" src={previews[image.resource_id].preview} alt={image.caption || `第 ${current + 1} 张`} style={{ objectFit: ratio ? "cover" : "contain" }} />
        : <span className="ice-doc-muted">{count ? "图片载入中…" : "还没有图片"}</span>}
      {count > 1 && <>
        <button type="button" className="ice-platform-nav is-prev" aria-label="上一张" disabled={current === 0} onClick={() => setIndex(current - 1)}>‹</button>
        <button type="button" className="ice-platform-nav is-next" aria-label="下一张" disabled={current === count - 1} onClick={() => setIndex(current + 1)}>›</button>
        <span className="ice-platform-phone__count">{current + 1}/{count}</span></>}
      {showCaptions && image?.caption && <span className="ice-platform-phone__caption">{image.caption}</span>}
    </div>
    <div className="ice-platform-phone__title">{fields.title || "（无标题）"}</div>
    <div className="ice-platform-phone__body">{fields.body}</div>
    {fields.topics.length > 0 && <div className="ice-platform-phone__topics">{fields.topics.map(t => "#" + t).join(" ")}</div>}
    <p className="ice-doc-muted">预览只模拟顺序、居中裁切和文案；平台上传后可能重新压缩或裁切，请以后台预览为准。</p>
  </div>;
}
