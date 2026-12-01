// v3.34 平台稿面板共用的小工具：可编辑字段、比较与异步边界。
import * as React from "react";

import { DraftImage, PlatformDraft } from "./api";

export type Fields = { title: string; body: string; topics: string[]; images: DraftImage[] };
export const fieldsOf = (draft: PlatformDraft): Fields => ({ title: draft.title, body: draft.body, topics: draft.topics, images: draft.images });
export const fieldNames = ["title", "body", "topics", "images"] as const;
export function sameField(a: Fields, b: Fields, key: keyof Fields) {
  if (a[key] === b[key]) return true;
  if (key === "topics") return a.topics.length === b.topics.length && a.topics.every((t, i) => t === b.topics[i]);
  if (key === "images") return a.images.length === b.images.length && a.images.every((image, i) => {
    const other = b.images[i];
    return image.resource_id === other.resource_id && image.caption === other.caption && image.aspect === other.aspect;
  });
  return false;
}
export const sameFields = (a: Fields, b: Fields) => fieldNames.every(key => sameField(a, b, key));

export function selectFields(first: Fields, second: Fields, useFirst: (key: keyof Fields) => boolean): Fields {
  const get = <K extends keyof Fields>(key: K) => (useFirst(key) ? first : second)[key];
  return { title: get("title"), body: get("body"), topics: get("topics"), images: get("images") };
}
export const shortId = (id: string) => id.slice(-4);
export function useAlive() {
  const alive = React.useRef(true);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return alive;
}
