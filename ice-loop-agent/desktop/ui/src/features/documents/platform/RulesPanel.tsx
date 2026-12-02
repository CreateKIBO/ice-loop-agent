// Edit measured overrides by their stored scope, independently of the effective rule.
import * as React from "react";
import { Button, Input } from "../../../components/ui";
import { accountStore } from "../../../data/client";
import { docRpc } from "../documentsApi";
import type { PlatformDraft } from "./api";
import { useAlive } from "./shared";

type Scope = "all" | "channel";
type Override = { value: number; hard: boolean; note: string; checked_at: string };
type Overrides = Record<Scope, Record<string, Override>>;
type RuleRow = { value: number; kind: "hint" | "required" | "measured"; source: string; checked: string; hard?: boolean };
const RULE_LABEL: Record<string, string> = { title_max: "标题字数", body_max: "正文/描述字数（含话题）", images_max: "图片张数",
  images_min: "最少图片", topics_max: "话题个数", caption_max: "逐图说明字数" };
const KIND_LABEL = { hint: "产品建议", required: "必需", measured: "后台实测" };
const SCOPES: Scope[] = ["all", "channel"];

export function RulesPanel({ draft, onChanged }: { draft: PlatformDraft; onChanged: () => void }) {
  const [owner] = React.useState(accountStore.get);
  const alive = useAlive();
  const isHere = React.useCallback(() => alive.current && accountStore.get() === owner, [alive, owner]);
  const [open, setOpen] = React.useState(false);
  const [data, setData] = React.useState<{overrides: Overrides; rules: Record<string, RuleRow>}>();
  const [editing, setEditing] = React.useState<{key: string; scope: Scope; expected: Override | null} | null>(null);
  const [value, setValue] = React.useState("");
  const [hard, setHard] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const lock = React.useRef(false);
  const overrides = data?.overrides;
  const rules: Record<string, RuleRow> = data?.rules ?? draft.rules;
  const label = (scope: Scope) => scope === "all" ? "平台通用" : "此账号专属";
  const load = React.useCallback(async () => {
    const result = await docRpc<{overrides: Overrides; rules: Record<string, RuleRow>}>("channels.rules_get", {
      account_id: owner, platform: draft.platform, channel_id: draft.channel_id,
    });
    if (isHere()) setData(result);
  }, [owner, draft.platform, draft.channel_id, isHere]);
  const refresh = React.useCallback(async () => {
    setError("");
    try { await load(); }
    catch (problem) { if (isHere()) setError((problem as Error).message); }
  }, [load, isHere]);
  React.useEffect(() => { if (open) void refresh(); }, [open, refresh]);

  const save = async (key: string, scope: Scope, expected: Override | null, remove: boolean) => {
    if (!isHere() || lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      await docRpc("channels.rules_save", { account_id: owner, platform: draft.platform,
        channel_id: scope === "channel" ? draft.channel_id : "", key, expected_override: expected,
        value: remove ? null : Number(value), hard, note: note.trim() });
      if (!isHere()) return;
      setEditing(null);
      onChanged();
      await load();
    } catch (problem) {
      if (!isHere()) return;
      setEditing(null);
      onChanged();
      await load().catch(() => undefined);
      if (isHere()) setError((problem as Error).message);
    } finally {
      lock.current = false;
      if (isHere()) setBusy(false);
    }
  };
  const begin = (key: string, scope: Scope, record: Override | null, effective: RuleRow) => {
    setEditing({key, scope, expected: record});
    setValue(String(record?.value ?? effective.value));
    setHard(record?.hard ?? false);
    setNote(record?.note ?? "");
  };

  return <details className="ice-platform-section" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>平台规则与实测值</summary>
    <p className="ice-doc-muted">账号专属值优先于平台通用值。标为硬限制的实测值超出时会阻断导出。</p>
    {open && error && <div role="alert"><span>{error}</span> <Button size="sm" disabled={busy} onClick={() => void refresh()}>刷新规则</Button></div>}
    {open && !overrides && !error && <p role="status">正在读取实测值…</p>}
    {open && <table className="ice-compat__table ice-platform-field__table">
      <thead><tr><th>规则</th><th>生效值</th><th>实测值</th></tr></thead>
      <tbody>{Object.entries(rules).map(([key, rule]) => <React.Fragment key={key}>
        <tr><th scope="row">{RULE_LABEL[key] ?? key}</th>
          <td>{rule.value} · {KIND_LABEL[rule.kind]}{rule.hard ? " · 硬限制" : ""}
            <div className="ice-doc-muted">{rule.source}{rule.checked ? ` · ${rule.checked.slice(0, 10)}` : ""}</div></td>
          <td>{rule.kind !== "required" && overrides && SCOPES.map(scope => {
            const record = overrides[scope][key] ?? null;
            return <div key={scope} className="ice-doc-row">
              <span>{label(scope)} · {record ? `${record.value}${record.hard ? "（硬限制）" : ""} · ${record.checked_at.slice(0, 10)}` : "未设置"}</span>
              <button type="button" className="ice-link-btn" disabled={busy} onClick={() => begin(key, scope, record, rule)}>编辑{label(scope)}</button>
              {record && <button type="button" className="ice-link-btn" disabled={busy}
                onClick={() => void save(key, scope, record, true)}>删除{label(scope)}</button>}
            </div>;
          })}</td></tr>
        {editing?.key === key && <tr><td colSpan={3}><div className="ice-doc-form">
          <strong>{RULE_LABEL[key] ?? key} · {label(editing.scope)}</strong>
          <Input type="number" min={1} max={100000} disabled={busy} value={value} onChange={event => setValue(event.target.value)}
            aria-label={`${RULE_LABEL[key] ?? key} 实测值`} />
          <label className="ice-platform-check"><input type="checkbox" checked={hard} disabled={busy} onChange={event => setHard(event.target.checked)} />硬限制（超出时阻断导出）</label>
          <Input value={note} maxLength={200} disabled={busy} onChange={event => setNote(event.target.value)} aria-label="实测说明" />
          <div className="ice-doc-row"><Button size="sm" variant="primary" loading={busy} disabled={busy || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 100000}
            onClick={() => void save(key, editing.scope, editing.expected, false)}>保存实测值</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>取消</Button></div>
        </div></td></tr>}
      </React.Fragment>)}</tbody>
    </table>}
    <p className="ice-doc-muted">规则版本：{draft.rules_version}</p>
  </details>;
}
