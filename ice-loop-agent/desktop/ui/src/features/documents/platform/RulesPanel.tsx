// 平台规则：产品建议 / 必需 / 后台实测（可按账号），注明来源与核验日期。
import * as React from "react";

import { Button, Input } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { docRpc } from "../documentsApi";
import { type PlatformDraft } from "./api";

type RuleRow = { value: number; kind: "hint" | "required" | "measured"; source: string; checked: string; hard?: boolean; scope?: string };
const RULE_LABEL: Record<string, string> = { title_max: "标题字数", body_max: "正文/描述字数（含话题）", images_max: "图片张数",
  images_min: "最少图片", topics_max: "话题个数", caption_max: "逐图说明字数" };
const KIND_LABEL: Record<string, string> = { hint: "产品建议", required: "必需", measured: "后台实测" };
/** 平台规则：区分产品建议 / 必需 / 后台实测，注明来源与核验日期；作者可记录实测值（可只用于当前账号）。 */
export function RulesPanel({ draft, onChanged }: { draft: PlatformDraft; onChanged: () => void }) {
  const [editing, setEditing] = React.useState<string | null>(null);
  const [value, setValue] = React.useState("");
  const [scope, setScope] = React.useState<"all" | "channel">("channel");
  const [hard, setHard] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const rules = draft.rules as unknown as Record<string, RuleRow>;
  const save = async (key: string, remove = false, scopeOverride?: "all" | "channel") => {
    const which = scopeOverride ?? scope;
    setBusy(true);
    try {
      await docRpc("channels.rules_save", { platform: draft.platform, channel_id: which === "channel" ? draft.channel_id : "", key,
        value: remove ? null : Number(value), hard, note: note.trim() });
      setEditing(null); onChanged();
      toast.success({ title: remove ? "已删除实测值" : "已记录后台实测值", detail: "检查结果与快照指纹已按新规则更新。" });
    } catch (problem) { toast.error({ title: "没有保存", detail: (problem as Error).message }); }
    finally { setBusy(false); }
  };
  return <details className="ice-platform-section">
    <summary>平台规则与实测值</summary>
    <p className="ice-doc-muted">产品建议来自公开资料、未实测，只提示不阻断；记录后台实测值后按实测提示，标为“硬限制”的实测值超出时会阻断导出。</p>
    <table className="ice-compat__table ice-platform-field__table">
      <thead><tr><th>规则</th><th>值</th><th>来源</th></tr></thead>
      <tbody>{Object.entries(rules).map(([key, rule]) => <React.Fragment key={key}>
        <tr><th scope="row">{RULE_LABEL[key] ?? key}<span>{KIND_LABEL[rule.kind]}{rule.hard ? " · 硬限制" : ""}</span></th>
          <td>{rule.value}</td>
          <td><span className="ice-doc-muted">{rule.source}{rule.checked ? ` · ${rule.checked.slice(0, 10)}` : ""}</span>
            {rule.kind !== "required" && <div className="ice-doc-row">
              <button type="button" className="ice-link-btn" onClick={() => { setEditing(key); setValue(String(rule.value)); setHard(Boolean(rule.hard)); setNote(""); }}>记录实测值</button>
              {rule.kind === "measured" && <button type="button" className="ice-link-btn" disabled={busy}
                onClick={() => void save(key, true, rule.scope === "全部账号" ? "all" : "channel")}>删除实测值</button>}
            </div>}</td></tr>
        {editing === key && <tr><td colSpan={3}><div className="ice-doc-form">
          <div className="ice-doc-row">
            <Input type="number" min={1} value={value} onChange={event => setValue(event.target.value)} aria-label={`${RULE_LABEL[key] ?? key} 实测值`} />
            <select value={scope} onChange={event => setScope(event.target.value as "all" | "channel")} aria-label="适用账号">
              <option value="channel">只用于「{draft.channel.display_name}」</option><option value="all">{draft.platform_label}全部账号</option></select>
          </div>
          <label className="ice-platform-check"><input type="checkbox" checked={hard} onChange={event => setHard(event.target.checked)} />硬限制（超出时阻断导出）</label>
          <Input value={note} maxLength={200} placeholder="说明：在哪里测的、后台怎么表现" onChange={event => setNote(event.target.value)} aria-label="实测说明" />
          <div className="ice-doc-row"><Button size="sm" variant="primary" loading={busy} disabled={!/^\d+$/.test(value) || Number(value) < 1}
            onClick={() => void save(key)}>保存实测值</Button><Button size="sm" variant="ghost" onClick={() => setEditing(null)}>取消</Button></div>
        </div></td></tr>}
      </React.Fragment>)}</tbody>
    </table>
    <p className="ice-doc-muted">规则版本：{draft.rules_version}</p>
  </details>;
}
