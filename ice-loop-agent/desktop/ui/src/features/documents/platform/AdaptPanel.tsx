import * as React from "react";

import { Button, Input, Spinner } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { docRpc } from "../documentsApi";
import { type AdaptField, type AdaptProposal, type PlatformDraft } from "./api";

const ADAPT_LABEL: Record<AdaptField, string> = { title: "标题", body: "正文", topics: "话题", captions: "逐图说明" };
/** v3.31 可选 AI 改编：只产出建议，作者逐项对照采纳；未配置模型时如实显示失败原因，手动流程不受影响。 */
export function AdaptPanel({ draft, dirty, settled, here, onApplied }: {
  draft: PlatformDraft; dirty: boolean; settled: () => Promise<PlatformDraft>; here: () => boolean; onApplied: (draft: PlatformDraft) => void;
}) {
  const available: AdaptField[] = draft.platform === "douyin" ? ["title", "body", "topics", "captions"] : ["title", "body", "topics"];
  const label = (field: AdaptField) => field === "body" ? draft.spec.body_label : ADAPT_LABEL[field];
  const [open, setOpen] = React.useState(false);
  const [want, setWant] = React.useState<Record<AdaptField, boolean>>({ title: true, body: true, topics: true, captions: false });
  const [instruction, setInstruction] = React.useState("");
  const [proposal, setProposal] = React.useState<AdaptProposal | null>(null);
  const [pick, setPick] = React.useState<Partial<Record<AdaptField, boolean>>>({});
  const [busy, setBusy] = React.useState<string | null>(null);

  const epoch = React.useRef(0);
  const acting = React.useRef(false);
  const [reload, setReload] = React.useState(0);
  const [loaded, setLoaded] = React.useState(false);

  React.useEffect(() => {
    setLoaded(false);
    if (!open || acting.current) return;
    const read = ++epoch.current;
    void docRpc<AdaptProposal[]>("channels.adapt_list", { draft_id: draft.draft_id }).then(rows => {
      if (here() && read === epoch.current)
        setProposal(rows.find(r => r.status === "generating" || r.status === "ready") ?? rows[0] ?? null);
    }).catch(() => undefined).finally(() => {
      if (here() && read === epoch.current) setLoaded(true);
    });
    return () => { epoch.current++; };
  }, [draft.draft_id, here, open, reload]);

  React.useEffect(() => {
    if (!open || !loaded || busy || proposal?.status !== "generating") return;
    const read = epoch.current;
    const id = proposal.proposal_id;
    let active = true;
    let timer: number;
    const current = () => active && here() && epoch.current === read;
    const poll = async () => {
      if (!current()) return;
      try {
        const value = await docRpc<AdaptProposal>("channels.adapt_get", { proposal_id: id });
        if (!current()) return;
        setProposal(previous => previous?.proposal_id === id && previous.status === "generating" ? value : previous);
        if (value.status !== "generating") return;
      } catch { /* 短暂读取失败，下次继续查同一条建议。 */ }
      if (current()) timer = window.setTimeout(poll, 2000);
    };
    timer = window.setTimeout(poll, 2000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, loaded, busy, proposal?.status, proposal?.proposal_id, here]);

  const begin = (action: string) => {
    if (acting.current) return false;
    acting.current = true;
    epoch.current++;
    setBusy(action);
    return true;
  };
  const finish = () => {
    acting.current = false;
    if (here()) { setBusy(null); setLoaded(true); }
  };
  React.useEffect(() => {
    if (proposal?.status === "ready") setPick(Object.fromEntries(Object.keys(proposal.result).map(f =>
      [f, !proposal.stale?.[f as AdaptField] && !proposal.checks[f as AdaptField]])));
  }, [proposal?.proposal_id, proposal?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    const fields = available.filter(f => want[f]);
    if (!fields.length || !begin("start")) return;
    try {
      const current = await settled();
      if (!here()) return;
      const value = await docRpc<AdaptProposal>("channels.adapt_start", { draft_id: current.draft_id, revision: current.revision,
        fields, instruction: instruction.trim() });
      if (here()) setProposal(value);
    } catch (problem) {
      if (here()) { toast.error({ title: "没有发起改编", detail: (problem as Error).message }); setReload(n => n + 1); }
    } finally { finish(); }
  };
  const decide = async (action: "apply" | "dismiss" | "cancel") => {
    if (!proposal || !begin(action)) return;
    try {
      if (action === "apply") {
        const current = await settled();
        if (!here()) return;
        const fields = (Object.keys(pick) as AdaptField[]).filter(f => pick[f]);
        const value = await docRpc<{ proposal: AdaptProposal; draft: PlatformDraft }>("channels.adapt_apply",
          { proposal_id: proposal.proposal_id, revision: current.revision, fields });
        if (!here()) return;
        setProposal(value.proposal); onApplied(value.draft);
        toast.success({ title: `已采纳 ${fields.length} 项改编建议`, detail: "其余内容保持原样；采纳后的内容可以继续手动修改。" });
      } else {
        const value = await docRpc<AdaptProposal>(action === "dismiss" ? "channels.adapt_dismiss" : "channels.adapt_cancel",
          { proposal_id: proposal.proposal_id });
        if (here()) setProposal(value);
      }
    } catch (problem) {
      if (here()) { toast.error({ title: "操作没有完成", detail: (problem as Error).message }); setReload(n => n + 1); }
    } finally { finish(); }
  };

  const show = (field: AdaptField, value: unknown) => {
    if (field === "topics") return (value as string[]).map(t => "#" + t).join(" ") || "（无话题）";
    if (field === "captions") return (value as string[]).map((c, n) => `${n + 1}. ${c || "（空）"}`).join("\n");
    return String(value || "（空）");
  };
  const current = (field: AdaptField) => field === "captions" ? draft.images.map(i => i.caption) : draft[field];
  const chosen = (Object.keys(pick) as AdaptField[]).filter(f => pick[f]);
  return <details className="ice-platform-section" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>AI 改编建议（可选）</summary>
    <p className="ice-doc-muted">按{draft.platform_label}的风格给出修改建议，事实只取自母稿。建议不会直接改稿，你逐项对照后再采纳；没有配置模型时，上面的手动流程照常可用。</p>
    {(!proposal || !["generating", "ready"].includes(proposal.status)) && <div className="ice-doc-form">
      <div className="ice-doc-row ice-platform-adapt__fields" role="group" aria-label="改编内容">
        {available.map(field => <label key={field} className="ice-platform-check">
          <input type="checkbox" aria-label={"改编" + label(field)} checked={want[field]} onChange={event => setWant(w => ({ ...w, [field]: event.target.checked }))} />{label(field)}</label>)}
      </div>
      <Input value={instruction} maxLength={300} placeholder="补充要求（可选）：例如更口语、突出新手注意事项" aria-label="改编要求"
             onChange={event => setInstruction(event.target.value)} />
      <div className="ice-doc-row"><Button size="sm" loading={busy === "start"} disabled={dirty || !available.some(f => want[f])}
        title={dirty ? "请等待保存完成" : ""} onClick={() => void start()}>生成改编建议</Button></div>
      {proposal?.status === "failed" && <p className="ice-platform-error" role="status">上次没有生成：{proposal.error}</p>}
      {proposal?.status === "cancelled" && <p className="ice-doc-muted">上次已取消。</p>}
      {proposal?.status === "applied" && <p className="ice-doc-muted">上一条建议已采纳 {(proposal.decision.applied ?? []).length} 项。</p>}
    </div>}
    {proposal?.status === "generating" && <div className="ice-doc-row" role="status"><Spinner /> <span>正在生成改编建议…</span>
      <Button size="sm" variant="ghost" loading={busy === "cancel"} onClick={() => void decide("cancel")}>取消</Button></div>}
    {proposal?.status === "ready" && <section className="ice-platform-compare" aria-label="改编建议对照">
      {proposal.notes && <p className="ice-doc-muted">{proposal.notes}</p>}
      {(Object.keys(proposal.result) as AdaptField[]).map(field => {
        const stale = proposal.stale?.[field];
        return <label key={field} className="ice-platform-compare__row">
          <input type="checkbox" aria-label={"采纳建议的" + label(field)} checked={Boolean(pick[field])} disabled={stale} onChange={event => setPick(p => ({ ...p, [field]: event.target.checked }))} />
          <span><strong>{label(field)}</strong>
            {stale && <span className="ice-platform-error"> · 建议生成后你改过这一项，不能直接套用</span>}
            {(proposal.checks[field] ?? []).map((check, n) => <span key={n} className="ice-platform-error"><br />⚠ {check}</span>)}
            <span className="ice-doc-muted ice-platform-excerpt"><br />现在：{show(field, current(field)).slice(0, 300)}</span>
            <span className="ice-platform-excerpt"><br />建议：{show(field, proposal.result[field]).slice(0, 600)}</span>
          </span></label>;
      })}
      <div className="ice-doc-row">
        <Button size="sm" variant="primary" loading={busy === "apply"} disabled={!chosen.length || dirty} onClick={() => void decide("apply")}>采纳所选（{chosen.length}）</Button>
        <Button size="sm" variant="ghost" loading={busy === "dismiss"} onClick={() => void decide("dismiss")}>放弃这条建议</Button></div>
      <p className="ice-doc-muted">带 ⚠ 的项默认不勾选：请核对后再决定。模型：{proposal.model_id || "未知"}。</p>
    </section>}
  </details>;
}
