// v3.34 平台稿面板共用的小工具：可编辑字段、比较与异步边界。
import * as React from "react";

import { DraftImage, PlatformDraft } from "./api";

export type Fields = { title: string; body: string; topics: string[]; images: DraftImage[] };
export const fieldsOf = (draft: PlatformDraft): Fields => ({ title: draft.title, body: draft.body, topics: draft.topics, images: draft.images });
export const sameFields = (a: Fields, b: Fields) => JSON.stringify(a) === JSON.stringify(b);
export const shortId = (id: string) => id.slice(-4);
export function useAlive() {
  const alive = React.useRef(true);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return alive;
}
