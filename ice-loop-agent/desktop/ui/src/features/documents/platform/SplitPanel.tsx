import * as React from "react";

import { Button } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { accountStore } from "../../../data/client";
import { useAlive } from "./shared";
import { docRpc } from "../documentsApi";
import type { PlatformDraft } from "./api";

type SplitPlan = {
  draft_id: string; revision: number; limit: number; target: number; target_kind: "hard" | "suggested";
  overhead: number; plan_id: string; blocked_reason: string;
  parts: Array<{ index: number; title: string; total_chars: number; excerpt: string }>;
};
type SplitResult = { draft: PlatformDraft; created: string[] };

export function SplitPanel({ draft, settled, onDone, here, canPreview }: {
  draft: PlatformDraft; settled: () => Promise<PlatformDraft>; onDone: (value: SplitResult) => void;
  here: () => boolean; canPreview: boolean;
}) {
  const alive = useAlive();
  const [owner] = React.useState(() => accountStore.get());
  const [plan, setPlan] = React.useState<(SplitPlan & { rulesVersion: string }) | null>(null);
  const [submitted, setSubmitted] = React.useState<SplitPlan | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const active = () => alive.current && here() && accountStore.get() === owner;
  const load = async () => {
    setBusy(true); setError("");
    try {
      const current = await settled();
      if (!active()) return;
      const next = await docRpc<SplitPlan>("channels.split_plan", { draft_id: current.draft_id });
      if (active()) {
        setPlan({ ...next, rulesVersion: current.rules_version }); setSubmitted(null); setNotice("");
      }
    } catch (problem) { if (active()) setError((problem as Error).message); }
    finally { if (active()) setBusy(false); }
  };
  const finish = (result: SplitResult) => {
    setPlan(null); setSubmitted(null);
    onDone(result);
    toast.success({ title: `已拆成 ${result.created.length + 1} 篇`, detail: "后几篇在平台稿列表里，可分别调整配图。" });
  };
  const paramsFor = (value: SplitPlan) => ({
    draft_id: value.draft_id, revision: value.revision, plan_id: value.plan_id,
  });
  const confirm = async () => {
    if (!plan || busy) return;
    let dispatched = false;
    setBusy(true); setError("");
    try {
      const current = await settled();
      if (!active()) return;
      if (plan.draft_id !== current.draft_id || plan.revision !== current.revision || plan.rulesVersion !== current.rules_version) {
        throw new Error("稿件已更新，请重新查看分页方案。");
      }
      dispatched = true;
      const result = await docRpc<SplitResult>("channels.draft_split", paramsFor(plan));
      if (active()) finish(result);
    } catch (problem) {
      if (active()) {
        setError((problem as Error).message);
        setPlan(null);
        if (dispatched) setSubmitted(plan);
      }
    } finally { if (active()) setBusy(false); }
  };
  const check = async () => {
    if (!submitted || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await docRpc<SplitResult | null>("channels.split_result", paramsFor(submitted));
      if (!active()) return;
      if (result) finish(result);
      else setNotice("暂未找到这次拆篇的回执。可以再次核对，或重新查看分页方案。");
    } catch (problem) { if (active()) setError((problem as Error).message); }
    finally { if (active()) setBusy(false); }
  };
  if (submitted || !plan || plan.revision !== draft.revision || plan.draft_id !== draft.draft_id || plan.rulesVersion !== draft.rules_version || !canPreview) {
    if (!submitted && !canPreview) return null;
    return <div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="ice-doc-row">
        {submitted && <Button size="sm" variant="primary" disabled={busy} onClick={() => void check()}>核对这次拆篇</Button>}
        {canPreview && <Button size="sm" disabled={busy} onClick={() => void load()}>查看分页方案</Button>}
      </div>
    </div>;
  }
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
