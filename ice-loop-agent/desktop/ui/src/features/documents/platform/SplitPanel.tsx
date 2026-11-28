// 超长拆篇：先看分页方案，作者确认后再拆。
import * as React from "react";

import { Button } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { docRpc } from "../documentsApi";
import { type PlatformDraft } from "./api";

type SplitPlan = { draft_id: string; revision: number; limit: number; plan_id: string;
  parts: Array<{ index: number; chars: number; paragraphs: number; start: string; end: string }> };
/** 超长拆篇：先看分页方案，作者明确确认后按段落拆成几篇（第一篇保留在本稿）。 */
export function SplitPanel({ settled, onDone }: { draft: PlatformDraft; settled: () => Promise<PlatformDraft>;
  onDone: (value: { draft: PlatformDraft; created: string[] }) => void }) {
  const [plan, setPlan] = React.useState<SplitPlan | null>(null);
  const [busy, setBusy] = React.useState(false);
  const load = async () => {
    setBusy(true);
    try { const current = await settled(); setPlan(await docRpc<SplitPlan>("channels.split_plan", { draft_id: current.draft_id })); }
    catch (problem) { toast.error({ title: "没有生成分页方案", detail: (problem as Error).message }); }
    finally { setBusy(false); }
  };
  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const current = await settled();
      const result = await docRpc<{ draft: PlatformDraft; created: string[] }>("channels.draft_split",
        { draft_id: current.draft_id, revision: current.revision, plan_id: plan.plan_id });
      setPlan(null); onDone(result);
      toast.success({ title: `已拆成 ${result.created.length + 1} 篇`, detail: "后几篇在平台稿列表里；图片从原稿复制，请为每篇挑选图片。" });
    } catch (problem) { toast.error({ title: "没有拆篇", detail: (problem as Error).message }); setPlan(null); }
    finally { setBusy(false); }
  };
  if (!plan) return <Button size="sm" loading={busy} onClick={() => void load()}>查看分页方案</Button>;
  if (plan.parts.length < 2) return <p className="ice-doc-muted" role="status">按段落计算，正文没有超过 {plan.limit} 字，不需要拆篇。
    <button type="button" className="ice-link-btn" onClick={() => setPlan(null)}>知道了</button></p>;
  return <section className="ice-platform-compare" aria-label="分页方案">
    <strong>分页方案：拆成 {plan.parts.length} 篇（每篇不超过 {plan.limit} 字，按段落切开）</strong>
    <ol className="ice-platform-split">{plan.parts.map(part => <li key={part.index}>
      <span>{part.chars} 字 · {part.paragraphs} 段</span><span className="ice-doc-muted">「{part.start}…{part.end}」</span></li>)}</ol>
    <p className="ice-doc-muted">第 1 篇保留在本稿，其余各成一份新平台稿（同一来源版本、话题与图片），标题加上（1/{plan.parts.length}）这样的序号。</p>
    <div className="ice-doc-row"><Button size="sm" variant="primary" loading={busy} onClick={() => void confirm()}>确认拆成 {plan.parts.length} 篇</Button>
      <Button size="sm" variant="ghost" onClick={() => setPlan(null)}>不拆</Button></div>
  </section>;
}
