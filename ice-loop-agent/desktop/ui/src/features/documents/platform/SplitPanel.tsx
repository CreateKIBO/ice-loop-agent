import * as React from "react";

import { Button } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { docRpc } from "../documentsApi";
import type { PlatformDraft } from "./api";

type SplitPlan = {
  draft_id: string; revision: number; limit: number; target: number; target_kind: "hard" | "suggested";
  overhead: number; plan_id: string; blocked_reason: string;
  parts: Array<{ index: number; title: string; total_chars: number; excerpt: string }>;
};
type SplitResult = { draft: PlatformDraft; created: string[] };

export function SplitPanel({ draft, settled, onDone }: { draft: PlatformDraft; settled: () => Promise<PlatformDraft>;
  onDone: (value: SplitResult) => void }) {
  const [plan, setPlan] = React.useState<SplitPlan | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const load = async () => {
    setBusy(true); setError("");
    try {
      const current = await settled();
      setPlan(await docRpc<SplitPlan>("channels.split_plan", { draft_id: current.draft_id }));
    } catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  };
  const confirm = async () => {
    if (!plan || busy) return;
    setBusy(true); setError("");
    try {
      const current = await settled();
      if (plan.draft_id !== current.draft_id || plan.revision !== current.revision) {
        throw new Error("稿件已更新，请重新查看分页方案。");
      }
      const result = await docRpc<SplitResult>("channels.draft_split",
        { draft_id: plan.draft_id, revision: plan.revision, plan_id: plan.plan_id });
      setPlan(null); onDone(result);
      toast.success({ title: `已拆成 ${result.created.length + 1} 篇`, detail: "后几篇在平台稿列表里，可分别调整配图。" });
    } catch (problem) { setError((problem as Error).message); setPlan(null); }
    finally { setBusy(false); }
  };
  if (!plan || plan.revision !== draft.revision || plan.draft_id !== draft.draft_id) return <div>
    {error && <p role="alert">{error}</p>}
    <Button size="sm" disabled={busy} loading={busy} onClick={() => void load()}>查看分页方案</Button>
  </div>;
  return <section className="ice-platform-compare" aria-label="分页方案">
    <strong>每篇含话题{plan.target_kind === "hard" ? "硬上限" : "建议目标"} {plan.target} 字</strong>
    <p className="ice-doc-muted">话题和分隔符占 {plan.overhead} 字，正文可用 {plan.limit} 字。</p>
    {plan.blocked_reason || plan.parts.length < 2
      ? <p role="status">{plan.blocked_reason || "当前正文和话题已在目标字数内，无需拆篇。"}</p>
      : <>
        <ol className="ice-platform-split">{plan.parts.map(part => <li key={part.index}>
          <strong>{part.title}</strong><span>含话题 {part.total_chars} / {plan.target} 字</span>
          <span className="ice-doc-muted">{part.excerpt}</span></li>)}</ol>
        <p className="ice-doc-muted">第 1 篇保留在本稿，其余另存为平台稿。各篇沿用当前来源版本、话题和图片。</p>
        <Button size="sm" variant="primary" disabled={busy} loading={busy} onClick={() => void confirm()}>确认拆成 {plan.parts.length} 篇</Button>
      </>}
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPlan(null)}>关闭方案</Button>
  </section>;
}
