// 作品登记与后台实测记录。
import * as React from "react";

import { Button, Input, Spinner } from "../../../components/ui";
import { toast } from "../../../components/toast";
import { copyPlainText } from "../../../data/clipboard";
import { docRpc, formatTime } from "../documentsApi";
import { PLATFORM_INFO, type FieldResult, type FieldTest, type PlatformDraft } from "./api";

import { PackageVerification } from "./PackageVerification";
import { HandoffPanel } from "./HandoffPanel";

export function Publications({ draft, onChanged }: { draft: PlatformDraft; onChanged: () => void }) {
  const [open, setOpen] = React.useState(false);
  const [deliveryId, setDeliveryId] = React.useState("");
  const register = (id: string) => { setDeliveryId(id); setOpen(true); };
  const [url, setUrl] = React.useState("");
  const [when, setWhen] = React.useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const deliveries = draft.deliveries ?? [], records = draft.publications ?? [];
  const submit = async () => {
    setBusy(true);
    try {
      await docRpc("channels.publication_register", { draft_id: draft.draft_id, delivery_id: deliveryId, url: url.trim(), published_at: new Date(when).toISOString(), note: note.trim() });
      toast.success({ title: `已登记${draft.platform_label}作品`, detail: "登记绑定所选交付快照；之后修改平台稿不会改写这条记录。" });
      setOpen(false); setUrl(""); setNote(""); onChanged();
    } catch (error) { toast.error({ title: "登记失败", detail: (error as Error).message }); }
    finally { setBusy(false); }
  };
  const withdraw = async (recordId: string) => {
    try { await docRpc("channels.publication_withdraw", { record_id: recordId }); onChanged(); }
    catch (error) { toast.error({ title: "撤销登记失败", detail: (error as Error).message }); }
  };
  return <section className="ice-doc-publish">
    {draft.platform === "douyin" && <HandoffPanel draft={draft} register={register} />}
    <h3>作品登记</h3>
    <p className="ice-doc-muted">在创作者后台发表后，回到这里登记作品链接和时间（作者声明，应用不自动核验）。</p>
    {records.map(record => <div key={record.record_id} className={"ice-doc-record" + (record.state === "withdrawn" ? " is-withdrawn" : "")}>
      <div className="ice-doc-row"><strong>{formatTime(record.published_at)}</strong><span className="ice-doc-chip">作者已登记</span>
        {record.state === "withdrawn" && <span className="ice-doc-chip">已撤销</span>}<span style={{ flex: 1 }} />
        {record.state === "active" && <button type="button" className="ice-link-btn" onClick={() => void withdraw(record.record_id)}>撤销登记</button>}</div>
      {record.url && <div className="ice-doc-muted" title={record.url}>{record.url}</div>}
      {record.note && <div className="ice-doc-muted">{record.note}</div>}
    </div>)}
    {!open ? <Button size="sm" disabled={!deliveries.length} title={deliveries.length ? "" : "请先复制正文或导出图文包"} onClick={() => register(deliveries[0].delivery_id)}>登记作品链接</Button>
      : <div className="ice-doc-form">
        <span className="ice-doc-muted">绑定交付 {deliveryId}</span>
        <label>作品链接（可留空）<Input value={url} placeholder={PLATFORM_INFO[draft.platform]?.linkPlaceholder} onChange={event => setUrl(event.target.value)} /></label>
        <label>发表时间<input type="datetime-local" value={when} onChange={event => setWhen(event.target.value)} /></label>
        <label>备注<Input value={note} maxLength={500} onChange={event => setNote(event.target.value)} /></label>
        <div className="ice-doc-row"><Button size="sm" variant="primary" loading={busy} onClick={() => void submit()}>确认登记</Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>取消</Button></div>
      </div>}
    {deliveries.length > 0 && <details className="ice-doc-images"><summary>交付记录（{deliveries.length}）</summary>
      <ol>{deliveries.map(item => <li key={item.delivery_id}>{formatTime(item.created_at)} · {item.kind === "export" ? "导出图文包" : "复制正文"}
        · {item.channel_name} · {item.images} 张图 · 第 {item.draft_revision} 版稿
        <span className="ice-doc-muted" title={item.fingerprint}> · 指纹 {item.fingerprint.slice(0, 8)}</span>
        {item.kind === "export" && <>
          <div className="ice-doc-muted" style={{ overflowWrap: "anywhere" }}>{item.destination}</div>
          <PackageVerification draftId={draft.draft_id} deliveryId={item.delivery_id} />
        </>}
      </li>)}</ol>
    </details>}
  </section>;
}
const FIELD_ENV: Array<{ key: string; label: string; placeholder: string }> = [
  { key: "os", label: "系统", placeholder: "Windows 11" }, { key: "browser", label: "后台浏览器", placeholder: "应用内嵌 / Chrome 版本" },
  { key: "phone", label: "手机", placeholder: "机型" }, { key: "app", label: "App 版本", placeholder: "小红书/抖音版本" },
];
/** v3.32 后台实测记录（报告阶段 A）：交付后到创作者后台上传、预览，再逐项记下这一份包的表现与返工。 */
export function FieldTestPanel({ draft, here }: { draft: PlatformDraft; here: () => boolean }) {
  const [open, setOpen] = React.useState(false);
  const [records, setRecords] = React.useState<FieldTest[] | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const delivered = (draft.deliveries ?? []).length > 0;
  const load = React.useCallback(async () => {
    try { const rows = await docRpc<FieldTest[]>("channels.field_tests", { draft_id: draft.draft_id }); if (here()) setRecords(rows); }
    catch { if (here()) setRecords([]); }
  }, [draft.draft_id, here]);
  React.useEffect(() => { if (open) void load(); }, [open, load]);
  const create = async () => {
    setBusy("create");
    try {
      const record = await docRpc<FieldTest>("channels.field_test_create", { draft_id: draft.draft_id });
      if (here()) setRecords(rows => [record, ...(rows ?? [])]);
    } catch (problem) { toast.error({ title: "没有开始记录", detail: (problem as Error).message }); }
    finally { if (here()) setBusy(null); }
  };
  const save = async (record: FieldTest, patch: Record<string, unknown>) => {
    try {
      const next = await docRpc<FieldTest>("channels.field_test_save", { record_id: record.record_id, ...patch });
      if (here()) setRecords(rows => (rows ?? []).map(r => r.record_id === next.record_id ? next : r));
    } catch (problem) { toast.error({ title: "记录没有保存", detail: (problem as Error).message }); }
  };
  const copyReport = async (params: Record<string, unknown>, title: string) => {
    try {
      const report = await docRpc<{ markdown: string }>("channels.field_report", params);
      await copyPlainText(report.markdown);
      toast.success({ title, detail: "Markdown 格式，可以直接粘进验收记录；“未验”不计为可直接用。" });
    } catch (problem) { toast.error({ title: "没有复制", detail: (problem as Error).message }); }
  };
  const latest = records?.[0];
  return <details className="ice-platform-section ice-platform-field" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>后台实测记录{latest ? `（已记 ${latest.progress.done}/${latest.progress.total}）` : ""}</summary>
    <p className="ice-doc-muted">复制或导出后，到{draft.platform_label}创作者后台上传、预览，再在这里逐项记下这一份包的表现。每条记录绑定当时的交付快照，之后改稿不影响记录。没做的项保持“未验”。</p>
    <div className="ice-doc-row">
      <Button size="sm" loading={busy === "create"} disabled={!delivered} title={delivered ? "" : "请先复制文案或导出图文包"}
              onClick={() => void create()}>记录最近一次交付</Button>
      <span style={{ flex: 1 }} />
      <Button size="sm" variant="ghost" onClick={() => void copyReport({ document_id: draft.document_id }, "已复制两平台对照报告")}>复制本文各平台对照</Button>
    </div>
    {records === null && open && <div className="ice-doc-center"><Spinner /></div>}
    {latest && <FieldTestRecord key={latest.record_id} record={latest} save={patch => save(latest, patch)}
                                copy={() => void copyReport({ record_id: latest.record_id }, "已复制本次实测记录")} />}
    {records && records.length > 1 && <p className="ice-doc-muted">这份稿还有 {records.length - 1} 条更早的记录（保留在本机）。这里显示最近一条；对照报告也取每份平台稿最近的一条。</p>}
  </details>;
}
function FieldTestRecord({ record, save, copy }: { record: FieldTest; save: (patch: Record<string, unknown>) => Promise<void>; copy: () => void }) {
  const snap = record.snapshot;
  return <div className="ice-doc-form">
    <p className="ice-doc-muted">快照：{snap.delivery_kind === "export" ? "导出图文包" : "复制文案"} {formatTime(snap.delivered_at)} · 第 {snap.draft_revision} 版稿 ·
      {snap.images} 张图（裁切 {snap.cropped}）· {snap.channel_name}</p>
    <div className="ice-platform-field__grid">
      {FIELD_ENV.map(field => <label key={field.key}>{field.label}
        <Input defaultValue={record.environment[field.key] ?? ""} placeholder={field.placeholder} maxLength={120} aria-label={`实测环境：${field.label}`}
               onBlur={event => { if (event.target.value !== (record.environment[field.key] ?? "")) void save({ environment: { [field.key]: event.target.value } }); }} /></label>)}
      {record.number_fields.map(field => <label key={field.key}>{field.label}
        <Input type="number" min={0} max={field.max} defaultValue={record.numbers[field.key] ?? ""} aria-label={field.label}
               onBlur={event => {
                 const raw = event.target.value.trim(), value = raw === "" ? null : Number(raw);
                 if (value !== (record.numbers[field.key] ?? null) && (value === null || Number.isInteger(value))) void save({ numbers: { [field.key]: value } });
               }} /></label>)}
    </div>
    <table className="ice-compat__table ice-platform-field__table">
      <thead><tr><th>实测项</th>{record.stages.map(stage => <th key={stage.key}>{stage.label}</th>)}</tr></thead>
      <tbody>{record.items.map(item => <React.Fragment key={item.code}>
        <tr><th scope="row" title={item.label}>{item.code}<span>{item.label}</span></th>
          {record.stages.map(stage => <td key={stage.key}>
            <select value={item[stage.key]} className={"is-" + item[stage.key]} aria-label={`${item.code} ${item.label} ${stage.label}`}
                    onChange={event => void save({ items: { [item.code]: { [stage.key]: event.target.value as FieldResult } } })}>
              {(Object.keys(record.results) as FieldResult[]).map(key => <option key={key} value={key}>{record.results[key]}</option>)}
            </select></td>)}</tr>
        {(item.note || ["partial", "fail"].includes(item.backend) || ["partial", "fail"].includes(item.phone)) && <tr className="ice-compat__note">
          <td colSpan={3}><Input defaultValue={item.note} maxLength={300} placeholder="哪里不对、后台改了什么" aria-label={`${item.code} 说明`}
            onBlur={event => { if (event.target.value !== item.note) void save({ items: { [item.code]: { note: event.target.value } } }); }} /></td></tr>}
      </React.Fragment>)}</tbody>
    </table>
    <label>总体说明<textarea className="ice-platform-body" rows={3} maxLength={1000} defaultValue={record.notes} aria-label="实测总体说明"
      onBlur={event => { if (event.target.value !== record.notes) void save({ notes: event.target.value }); }} /></label>
    <div className="ice-doc-row"><span className="ice-doc-muted">已记录 {record.progress.done}/{record.progress.total} 格</span><span style={{ flex: 1 }} />
      <Button size="sm" onClick={copy}>复制本次记录</Button></div>
  </div>;
}
