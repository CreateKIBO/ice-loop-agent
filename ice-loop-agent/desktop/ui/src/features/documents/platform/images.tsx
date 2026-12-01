// 图片缩略图（按裁切比例预览）与选图（本文图片、素材库）。
import * as React from "react";

import { Spinner } from "../../../components/ui";
import { docRpc } from "../documentsApi";
import { ASPECTS, type Aspect, type DraftImage, type ImagePreview, type LibraryImage } from "./api";

export function Thumb({ preview, aspect }: { preview?: ImagePreview; aspect: Aspect }) {
  const ratio = ASPECTS.find(a => a.value === aspect)?.ratio;
  return <span className="ice-platform-thumb" style={ratio ? { aspectRatio: ratio } : undefined}>
    {preview?.preview ? <img src={preview.preview} alt="" style={{ objectFit: ratio ? "cover" : "contain" }} /> : <span className="ice-doc-muted">…</span>}
  </span>;
}
export function ImagePicker({ draftId, previews, ensure, onPick }: {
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
  const grid = (items: Array<{ resource_id: string; caption: string }>) => <div className="ice-platform-picker">
    {items.map(item => <button key={item.resource_id} type="button" title={item.caption || "添加这张图"} onClick={() => onPick(item.resource_id, item.caption)}>
      <Thumb preview={previews[item.resource_id]} aspect="1:1" /><span>{item.caption || "图片"}</span></button>)}
  </div>;
  return <div className="ice-platform-picker-wrap">
    <div className="ice-doc-muted">本文图片（同一张可重复使用）</div>
    {source.length ? grid(source) : <p className="ice-doc-muted">来源版本里没有图片。</p>}
    <div className="ice-doc-muted">素材库</div>
    {others.length ? grid(others.map(i => ({ resource_id: i.resource_id, caption: i.title }))) : <p className="ice-doc-muted">素材库里没有其他图片。</p>}
  </div>;
}
