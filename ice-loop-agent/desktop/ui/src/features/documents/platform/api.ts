// v3.29/v3.30 多平台图文（小红书图文笔记、抖音图集）：channels.* 的类型。后端负责账号归属、修订号与快照指纹校验。
export type Platform = "xiaohongshu" | "douyin";
export const HANDOFF_LABELS = {
  starting: "交接中", waiting: "等待交接", handed_off: "已交给平台（H5 交接）", cancelling: "取消确认中",
  needs_check: "结果待核对", cancelled: "已取消", expired: "已过期", published: "平台已确认发布",
};
export type Aspect = "original" | "9:16" | "3:4" | "1:1" | "4:3";
export const ASPECTS: Array<{ value: Aspect; label: string; ratio?: string }> = [
  { value: "original", label: "原图" }, { value: "9:16", label: "9:16 全屏", ratio: "9 / 16" }, { value: "3:4", label: "3:4 竖图", ratio: "3 / 4" },
  { value: "1:1", label: "1:1 方图", ratio: "1 / 1" }, { value: "4:3", label: "4:3 横图", ratio: "4 / 3" },
];

/** 界面文案；规则、裁切比例与创作者后台地址以服务端返回的 spec 为准。 */
export const PLATFORM_INFO: Record<Platform, { label: string; bodyLabel: string; aliasPlaceholder: string; linkPlaceholder: string; intro: string }> = {
  xiaohongshu: { label: "小红书", bodyLabel: "正文", aliasPlaceholder: "例如：香草日记（主号）", linkPlaceholder: "https://www.xiaohongshu.com/explore/…",
    intro: "生成时会先保存当前编辑并冻结为一个版本，完整正文转为纯文字，图片按原文顺序，不调用模型；之后母稿修改不会改动这份稿。" },
  douyin: { label: "抖音", bodyLabel: "作品描述", aliasPlaceholder: "例如：香草日记（抖音）", linkPlaceholder: "https://www.douyin.com/note/…",
    intro: "生成时会先保存当前编辑并冻结为一个版本：作品描述取摘要或开头段落，图片按原文顺序并带逐图说明，不调用模型；可改顺序讲清操作过程。" },
};
export type PlatformSpec = { key: Platform; label: string; aspects: Aspect[]; preview_ratio: string; body_label: string; caption_hint: string;
  creator_url: string; rules_version: string; stored_images_max: number; stored_body_max: number; stored_topics_max: number; stored_topic_max: number };

export type ChannelAccount = {
  channel_id: string; platform: Platform; display_name: string; note: string; state: "active" | "archived";
  capabilities: string[]; verified: boolean; created_at: string; updated_at: string;
};
export type DraftImage = { resource_id: string; caption: string; aspect: Aspect };
export type DraftIssue = { severity: "error" | "warning" | "info"; kind: string; message: string; position: number };
export type DraftNotice = { block_id: string; kind: string; message: string; excerpt?: string; in_body?: boolean };
export type SourceStatus = {
  version_id: string; created_at: string; title: string; latest_version_id: string | null; latest_created_at: string | null;
  outdated: boolean; ignored: boolean; unversioned_changes: boolean; document_revision: number;
};
export type PlatformDelivery = {
  delivery_id: string; draft_revision: number; kind: "copy_text" | "export"; fingerprint: string; source_version_id: string;
  destination: string; created_at: string; channel_id: string; channel_name: string; title: string; images: number;
};
export type PlatformPublication = {
  record_id: string; draft_id: string; delivery_id: string; platform: Platform; channel_id: string; url: string;
  published_at: string; note: string; source: "user_registered"; state: "active" | "withdrawn"; registered_at: string;
};
export type Rule = { value: number; kind: "hint" | "required"; source: string; checked: string };
export type PlatformDraft = {
  draft_id: string; document_id: string; platform: Platform; platform_label: string; spec: PlatformSpec; captions: string;
  channel_id: string; channel: ChannelAccount;
  source_version_id: string; revision: number; title: string; body: string; topics: string[]; images: DraftImage[];
  notices: DraftNotice[]; edited: Partial<Record<"title" | "body" | "topics" | "images", boolean>>; state: "active" | "archived";
  issues: DraftIssue[]; complete: boolean; fingerprint: string; text: string;
  counts: { title: number; body: number; images: number; topics: number };
  image_status: Array<{ position: number; ok: boolean; width?: number; height?: number; mime?: string; size?: number }>;
  rules: Record<"title_max" | "body_max" | "images_max" | "images_min" | "topics_max", Rule>; rules_version: string;
  creator_url: string; source: SourceStatus; deliveries?: PlatformDelivery[]; publications?: PlatformPublication[];
  updated_at: string;
};
export type DraftSummary = {
  draft_id: string; platform: Platform; channel_id: string; channel_name: string; channel_state: string; title: string;
  revision: number; source_version_id: string; updated_at: string; deliveries: number; publications: number;
};
export type SaveResult = PlatformDraft | { conflict: true; message: string; server: PlatformDraft };
export type SourceCompare = {
  comparison_id: string; draft_id: string; revision: number; version_id: string; version_created_at: string; same_source: boolean;
  candidate: { title: string; body: string; images: DraftImage[] }; current: { title: string; body: string; images: DraftImage[] };
  changed: Record<"title" | "body" | "images", boolean>; edited: PlatformDraft["edited"]; notices: DraftNotice[];
};
export type ImagePreview = { resource_id: string; title?: string; preview: string; ok: boolean; width?: number; height?: number };
export type LibraryImage = { resource_id: string; title: string; width: number; height: number; mime: string; size: number };

/** v3.31 平台稿 AI 改编建议（只产出建议，作者逐项采纳）。 */
export type AdaptField = "title" | "body" | "topics" | "captions";
export type AdaptProposal = {
  proposal_id: string; draft_id: string; document_id: string; platform: Platform; base_revision: number;
  fields: AdaptField[]; instruction: string; status: "generating" | "ready" | "failed" | "cancelled" | "applied" | "rejected";
  result: Partial<{ title: string; body: string; topics: string[]; captions: string[] }>;
  checks: Partial<Record<AdaptField, string[]>>; stale?: Partial<Record<AdaptField, boolean>>; notes: string; error: string;
  model_id: string; decision: { applied?: AdaptField[]; offered?: AdaptField[] }; created_at: string; finished_at: string | null;
};

/** v3.32 平台后台实测记录：绑定一次交付快照，按后台/手机两阶段逐项记录。 */
export type FieldResult = "untested" | "pass" | "partial" | "fail";
export type FieldTest = {
  record_id: string; document_id: string; draft_id: string; platform: Platform; delivery_id: string;
  snapshot: { delivery_kind: "copy_text" | "export"; delivered_at: string; fingerprint: string; draft_revision: number; channel_name: string;
    title: string; title_chars: number; body_chars: number; topics: number; images: number; cropped: number; rules_version: string };
  items: Array<{ code: string; label: string; note: string; backend: FieldResult; phone: FieldResult }>;
  stages: Array<{ key: "backend" | "phone"; label: string }>; results: Record<FieldResult, string>;
  number_fields: Array<{ key: string; label: string; max: number }>; numbers: Record<string, number>;
  environment: Record<string, string>; notes: string; progress: { done: number; total: number }; created_at: string; updated_at: string;
};
