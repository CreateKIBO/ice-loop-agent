import * as React from "react";
import { Button } from "../../../components/ui";
import type { PlatformDraft } from "./api";
import { fieldNames, fieldsOf, sameField, selectFields, type Fields } from "./shared";

export type WorkingCopy = { base: Fields; revision: number; local: Fields; submitted?: Fields };
type Key = keyof Fields;
type Choice = "mine" | "saved";

function display(fields: Fields, key: Key) {
  if (key === "topics") return fields.topics.map(t => "#" + t).join(" ") || "（无话题）";
  if (key === "images") return fields.images.map((image, i) =>
    `${i + 1}. ${image.caption || "无图注"} · ${image.aspect === "original" ? "原图" : image.aspect} · ${image.resource_id}`).join("\n") || "（无图片）";
  return fields[key] || "（空）";
}

export function ConflictReview({ draft, copy, onConfirm, busy }: {
  draft: PlatformDraft; copy: WorkingCopy; busy: boolean; onConfirm: (fields: Fields) => void;
}) {
  const [choices, setChoices] = React.useState<Partial<Record<Key, Choice>>>({});
  const group = React.useId();
  const heading = React.useRef<HTMLHeadingElement>(null);
  React.useEffect(() => { heading.current?.focus(); }, []);
  const saved = fieldsOf(draft);
  const labels = { title: "标题", body: draft.spec.body_label, topics: "话题", images: "图片顺序、图注和裁切" };
  const differing = fieldNames.filter(k => !sameField(copy.local, saved, k));
  const locallyEdited = (key: Key) => !sameField(copy.local, copy.base, key)
    || (copy.submitted !== undefined && !sameField(copy.local, copy.submitted, key));
  const conflicts = differing.filter(k => locallyEdited(k) && !sameField(saved, copy.base, k));
  function choice(k: Key) {
    if (conflicts.includes(k)) return choices[k];
    return locallyEdited(k) ? "mine" : "saved";
  }
  function confirm() {
    onConfirm(selectFields(copy.local, saved, key => choice(key) === "mine"));
  }
  return <section className="ice-doc-form ice-platform-compare" aria-label="核对平台稿修改">
    <h3 ref={heading} tabIndex={-1}>核对平台稿修改</h3>
    <p>「{draft.channel.display_name}」当前已保存第 {draft.revision} 版。本窗口的修改始于第 {copy.revision} 版，确认后可继续编辑和交付。</p>
    {!differing.length && <p>两处内容一致，可以确认后继续。</p>}
    {differing.map(k => <fieldset key={k} disabled={busy}><legend>{labels[k]}</legend>
      {conflicts.includes(k) ? (["mine", "saved"] as const).map(side =>
        <label key={side}><input type="radio" name={group + k} checked={choice(k) === side}
          aria-label={labels[k] + (side === "mine" ? "使用本窗口" : "使用已保存版")}
          onChange={() => setChoices(prev => ({ ...prev, [k]: side }))} />
          {side === "mine" ? "本窗口" : "已保存版"}
          <span className="ice-platform-review-value">{display(side === "mine" ? copy.local : saved, k)}</span>
        </label>) : <><span>{choice(k) === "mine" ? "保留本窗口修改" : "沿用已保存版"}</span>
          <span className="ice-platform-review-value">{display(choice(k) === "mine" ? copy.local : saved, k)}</span></>}
    </fieldset>)}
    <Button size="sm" variant="primary" loading={busy} disabled={busy || conflicts.some(k => !choices[k])}
      onClick={confirm}>确认所选内容</Button>
  </section>;
}
