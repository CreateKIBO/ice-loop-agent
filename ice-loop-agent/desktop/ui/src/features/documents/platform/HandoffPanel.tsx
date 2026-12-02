import * as React from "react";
import { Button } from "../../../components/ui";
import { docRpc, formatTime } from "../documentsApi";
import { HANDOFF_LABELS, type PlatformDraft } from "./api";

type Operation = {
  op_id: string; status: keyof typeof HANDOFF_LABELS; delivery_id: string; channel_id: string;
  channel_name: string; fingerprint: string; work_id: string; reason: string;
};
type History = { available: boolean; operations: Operation[] };

export function HandoffPanel({ draft, register, registrationOpen }: { draft: PlatformDraft; register: (op: Operation) => void; registrationOpen: boolean }) {
  const exports = (draft.deliveries ?? []).filter(item => item.kind === "export");
  const [selected, select] = React.useState("");
  const item = exports.find(row => row.delivery_id === selected) ?? exports[0];
  const [history, setHistory] = React.useState<History>();
  const [busy, setBusy] = React.useState(false);
  const lock = React.useRef(false);
  const [error, setError] = React.useState("");
  const [tick, refresh] = React.useReducer(n => n + 1, 0);
  React.useEffect(() => {
    let active = true;
    docRpc<History>("channels.h5_history", { draft_id: draft.draft_id }).then(value => {
      if (active) { setHistory(value); setError(""); }
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [draft.draft_id, tick]);
  const existing = history?.operations.find(op => op.channel_id === item?.channel_id && op.fingerprint === item?.fingerprint);
  const run = async (method: string, params: Record<string, unknown>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { await docRpc(method, params); refresh(); }
    catch (e) { setError(String(e)); }
    finally { lock.current = false; setBusy(false); }
  };
  return <section aria-label="抖音 H5 投稿交接">
    <h3>抖音 H5 投稿交接</h3>
    {history && !history.available && <p>官方 H5 投稿待准入，可继续使用导出的图文包。</p>}
    {item && <label>已导出的快照 <select value={item.delivery_id} onChange={e => select(e.target.value)}>
      {exports.map(d => <option key={d.delivery_id} value={d.delivery_id}>{d.channel_name} · 第 {d.draft_revision} 版 · {formatTime(d.created_at)} · {d.fingerprint.slice(0, 8)}</option>)}
    </select></label>}
    {item && history?.available && draft.channel?.state !== "archived" && !existing && <Button size="sm" disabled={busy} onClick={() => void run("channels.h5_start", {
      draft_id: draft.draft_id, delivery_id: item.delivery_id, fingerprint: item.fingerprint, channel_id: item.channel_id,
    })}>交接此快照</Button>}
    {!item && <p>导出抖音图文包后可选择交付快照。</p>}
    {history?.operations.map(op => <div key={op.op_id} className="ice-doc-record">
      <strong>{HANDOFF_LABELS[op.status]}</strong> · {op.channel_name} · {op.op_id}
      <p title={op.fingerprint}>交付指纹 {op.fingerprint.slice(0, 12)}{op.work_id && ' · 作品 ' + op.work_id}</p>
      {op.status === "needs_check" && <p>{op.reason === "timeout" ? "请求超时。" : op.reason === "interrupted" ? "上次操作被程序退出中断。" : "交接回执尚未核实。"}核对时只查询这次操作。</p>}
      {history.available && op.status === "waiting" && <Button size="sm" disabled={busy} onClick={() => void run("channels.h5_cancel", { op_id: op.op_id })}>取消交接</Button>}
      {history.available && ["waiting","needs_check","handed_off"].includes(op.status) && <Button size="sm" disabled={busy} onClick={() => void run("channels.h5_check", { op_id: op.op_id })}>核对原操作</Button>}
      {op.status !== "published" && <Button size="sm" disabled={registrationOpen} onClick={() => register(op)}>按此交付人工登记</Button>}
    </div>)}
    <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>刷新交接记录</Button>
    {error && <p role="alert">{error}</p>}
  </section>;
}
