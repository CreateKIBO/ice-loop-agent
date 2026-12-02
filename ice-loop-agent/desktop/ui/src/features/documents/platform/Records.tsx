// 作品登记与后台实测记录。
import * as React from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

import { Button, Input, Spinner } from "../../../components/ui";
import { ErrorNote } from "../../../components/ErrorNote";
import { toast } from "../../../components/toast";
import { copyPlainText } from "../../../data/clipboard";
import { docRpc, formatTime } from "../documentsApi";
import type { FieldResult, FieldTest, PlatformDelivery, PlatformDraft } from "./api";

import { accountStore, useCurrentAccount } from "../../../data/client";
import { PublicationForm, refreshPublicationHistory, type RegistrationTarget } from "./PublicationForm";
import { useAlive } from "./shared";
import { PackageVerification } from "./PackageVerification";
import { HandoffPanel } from "./HandoffPanel";

export function PlatformRecords({ draft, here, onChanged }: {
  draft: PlatformDraft; here: () => boolean; onChanged: () => void;
}) {
  const [requested, setRequested] = React.useState<{ delivery: PlatformDelivery }>();
  return <>
    <Publications draft={draft} onChanged={onChanged} onFieldTest={delivery => setRequested({ delivery })} />
    <FieldTestPanel draft={draft} here={here} requested={requested} />
  </>;
}

export function Publications({ draft, onChanged, onFieldTest }: {
  draft: PlatformDraft; onChanged: () => void; onFieldTest?: (delivery: PlatformDelivery) => void;
}) {
  const account = useCurrentAccount();
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [target, setTarget] = React.useState<RegistrationTarget | null>(null);
  const deliveries = draft.deliveries ?? [], records = draft.publications ?? [];
  const withdraw = async (recordId: string) => {
    const owner = accountStore.get();
    try {
      await docRpc("channels.publication_withdraw", { account_id: owner, record_id: recordId });
      refreshPublicationHistory(owner, draft.document_id);
      if (owner === accountStore.get()) onChanged();
    }
    catch (error) { toast.error({ title: "撤销登记失败", detail: (error as Error).message }); }
  };
  return <section className="ice-doc-publish">
    {draft.platform === "douyin" && <HandoffPanel draft={draft} registrationOpen={Boolean(target)} register={op => setTarget(deliveries.find(d => d.delivery_id === op.delivery_id) ?? op)} />}
    <h3>作品登记</h3>
    <p className="ice-doc-muted">在创作者后台发表后，回到这里登记作品链接和时间（作者声明，应用不自动核验）。</p>
    {records.map(record => <div key={record.record_id} className={"ice-doc-record" + (record.state === "withdrawn" ? " is-withdrawn" : "")}>
      <div className="ice-doc-row"><strong>{formatTime(record.published_at)}</strong><span className="ice-doc-chip">作者已登记</span>
        {record.state === "withdrawn" && <span className="ice-doc-chip">已撤销</span>}<span style={{ flex: 1 }} />
        {record.state === "active" && <button type="button" className="ice-link-btn" onClick={() => void withdraw(record.record_id)}>撤销登记</button>}</div>
      <div className="ice-doc-muted" style={{ overflowWrap: "anywhere" }}>绑定交付 {record.delivery_id}</div>
      {record.url && <div className="ice-doc-muted" title={record.url}>{record.url}</div>}
      {record.note && <div className="ice-doc-muted">{record.note}</div>}
    </div>)}
    {target ? <PublicationForm target={target} documentId={draft.document_id} draftId={draft.draft_id} platform={draft.platform}
      close={() => setTarget(null)} onChanged={onChanged} />
      : <Button size="sm" disabled={!deliveries.length} title={deliveries.length ? "" : "请先复制正文或导出图文包"}
          onClick={() => setTarget(deliveries[0])}>登记最近一次交付</Button>}
    {deliveries.length > 0 && <details className="ice-doc-images" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
      <summary>交付记录</summary>
      {historyOpen && <DraftDeliveryHistory key={JSON.stringify([account, draft.draft_id])}
        account={account} draftId={draft.draft_id} latestId={deliveries[0].delivery_id}
        onRegister={target ? undefined : setTarget} onFieldTest={onFieldTest} />}
    </details>}
  </section>;
}

type DeliveryPage = { items: PlatformDelivery[]; next_cursor: string | null };

function DraftDeliveryHistory({ account, draftId, latestId, onRegister, onFieldTest }: {
  account: string; draftId: string; latestId: string; onRegister?: (target: RegistrationTarget) => void;
  onFieldTest?: (delivery: PlatformDelivery) => void;
}) {
  const query = useInfiniteQuery({
    queryKey: ["ice", account, "channels.draft_deliveries", draftId],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => docRpc<DeliveryPage>("channels.draft_deliveries", {
      account_id: account, draft_id: draftId, before: pageParam,
    }),
    getNextPageParam: page => page.next_cursor,
  });
  const previousLatest = React.useRef(latestId);
  const { isFetching, refetch } = query;
  React.useEffect(() => {
    if (previousLatest.current === latestId || isFetching) return;
    previousLatest.current = latestId;
    void refetch();
  }, [latestId, isFetching, refetch]);

  return <div>
    {query.isPending && <p role="status">正在读取交付记录…</p>}
    <ol>{query.data?.pages.flatMap(page => page.items).map(item => <li key={item.delivery_id}>
      {formatTime(item.created_at)} · {item.kind === "export" ? "导出图文包" : "复制正文"}
      · {item.channel_name} · {item.images} 张图 · 第 {item.draft_revision} 版稿
      <span className="ice-doc-muted" title={item.fingerprint}> · 指纹 {item.fingerprint.slice(0, 8)}</span>
      <button type="button" className="ice-link-btn" disabled={!onRegister} onClick={() => onRegister?.(item)}>按这次交付登记</button>
      {onFieldTest && <button type="button" className="ice-link-btn" onClick={() => onFieldTest(item)}>按这次交付实测</button>}
      {item.kind === "export" && <>
        <div className="ice-doc-muted" style={{ overflowWrap: "anywhere" }}>{item.destination}</div>
        <PackageVerification accountId={account} draftId={draftId} deliveryId={item.delivery_id} />
      </>}
    </li>)}</ol>
    {query.error && <ErrorNote error={query.error} retryLabel="重试读取交付记录"
      onRetry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())} />}
    {query.hasNextPage && !query.isFetchNextPageError && <button type="button" className="ice-link-btn"
      disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>查看更早交付</button>}
  </div>;
}

const FIELD_ENV: Array<{ key: string; label: string; placeholder: string }> = [
  { key: "os", label: "系统", placeholder: "Windows 11" }, { key: "browser", label: "后台浏览器", placeholder: "应用内嵌 / Chrome 版本" },
  { key: "phone", label: "手机", placeholder: "机型" }, { key: "app", label: "App 版本", placeholder: "小红书/抖音版本" },
];
/** v3.32 后台实测记录（报告阶段 A）：交付后到创作者后台上传、预览，再逐项记下这一份包的表现与返工。 */
export function FieldTestPanel({ draft, here, requested }: {
  draft: PlatformDraft; here: () => boolean; requested?: { delivery: PlatformDelivery };
}) {
  const [open, setOpen] = React.useState(false);
  const [records, setRecords] = React.useState<FieldTest[] | null>(null);
  const [deliveryId, setDeliveryId] = React.useState("");
  const [recordId, setRecordId] = React.useState<string | null>(null);
  const [loadingError, setLoadingError] = React.useState("");
  const [startError, setStartError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [owner] = React.useState(accountStore.get);
  const alive = useAlive();
  const active = React.useCallback(() => alive.current && here() && owner === accountStore.get(), [alive, here, owner]);
  const creating = React.useRef(false);
  const writes = React.useRef(Promise.resolve());
  const recent = draft.deliveries ?? [];
  const fromHistory = requested?.delivery;
  const deliveries = fromHistory && !recent.some(item => item.delivery_id === fromHistory.delivery_id)
    ? [fromHistory, ...recent] : recent;
  const summary = React.useRef<HTMLElement>(null);
  const selectedDelivery = React.useRef("");
  function chooseDelivery(id: string) {
    selectedDelivery.current = id;
    setDeliveryId(id);
    setStartError("");
  }
  React.useEffect(() => {
    if (!requested || !active()) return;
    chooseDelivery(requested.delivery.delivery_id);
    setRecordId("");
    setOpen(true);
    summary.current?.focus();
  }, [requested, active]);
  const load = React.useCallback(async () => {
    setLoadingError("");
    try {
      const rows = await docRpc<FieldTest[]>("channels.field_tests", { account_id: owner, draft_id: draft.draft_id });
      if (active()) setRecords(rows);
    } catch (problem) { if (active()) setLoadingError((problem as Error).message); }
  }, [owner, draft.draft_id, active]);
  React.useEffect(() => { if (open && records === null) void load(); }, [open, records, load]);
  const create = async () => {
    if (!active() || !deliveryId || creating.current) return;
    creating.current = true; setBusy(true); setStartError("");
    try {
      await writes.current.catch(() => undefined);
      if (!active()) return;
      const record = await docRpc<FieldTest>("channels.field_test_create", {
        account_id: owner, draft_id: draft.draft_id, delivery_id: deliveryId,
      });
      if (active()) {
        setRecords(rows => [record, ...(rows ?? []).filter(r => r.record_id !== record.record_id)]);
        if (selectedDelivery.current === deliveryId) setRecordId(record.record_id);
      }
    } catch (problem) {
      if (active() && selectedDelivery.current === deliveryId) setStartError((problem as Error).message || "没有开始记录");
    }
    finally { creating.current = false; if (active()) setBusy(false); }
  };
  const save = async (record: FieldTest, patch: Record<string, unknown>) => {
    const nextWrite = writes.current.catch(() => undefined).then(async () => {
      const next = await docRpc<FieldTest>("channels.field_test_save", { account_id: owner, record_id: record.record_id, ...patch });
      if (active()) setRecords(rows => (rows ?? []).map(r => r.record_id === next.record_id ? next : r));
    });
    writes.current = nextWrite;
    try { await nextWrite; }
    catch (problem) { if (active()) toast.error({ title: "记录没有保存", detail: (problem as Error).message }); }
  };
  const copyReport = async (params: Record<string, unknown>, title: string) => {
    try {
      await writes.current;
      if (!active()) return;
      const report = await docRpc<{ markdown: string }>("channels.field_report", { account_id: owner, ...params });
      if (!active()) return;
      await copyPlainText(report.markdown);
      toast.success({ title });
    } catch (problem) { if (active()) toast.error({ title: "没有复制", detail: (problem as Error).message }); }
  };
  const selected = recordId === null ? records?.[0] : records?.find(r => r.record_id === recordId);

  return <details className="ice-platform-section ice-platform-field" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary ref={summary}>后台实测记录</summary>
    <p className="ice-doc-muted">选择实际用于后台预览的交付，记录后台和手机上的表现。没有核验的项目保持“未验”。</p>
    {loadingError ? <div role="alert">{loadingError} <Button size="sm" onClick={() => void load()}>重试读取</Button></div>
      : records === null && open ? <div className="ice-doc-center"><Spinner /></div> : null}
    {records !== null && <>
      <div className="ice-doc-row">
        <label>本次实测交付 <select aria-label="本次实测交付" value={deliveryId} disabled={busy} onChange={event => chooseDelivery(event.target.value)}>
          <option value="">请选择交付</option>
          {deliveries.map(item => <option key={item.delivery_id} value={item.delivery_id}>
            {item.kind === "export" ? "导出图文包" : "复制正文"} · 第 {item.draft_revision} 版 · {formatTime(item.created_at)} · {item.delivery_id}
          </option>)}
        </select></label>
        <Button size="sm" loading={busy} disabled={busy || !deliveryId || !deliveries.some(item => item.delivery_id === deliveryId)}
          onClick={() => void create()}>开始或继续这次实测</Button>
        <Button size="sm" variant="ghost"
          onClick={() => void copyReport({ document_id: draft.document_id }, "已复制各平台最近实测对照")}>复制各平台最近实测对照</Button>
      </div>
      {startError && <p role="alert">{startError}</p>}
      {records.length > 0 && <label>查看实测记录 <select aria-label="查看实测记录" value={selected?.record_id ?? ""} disabled={busy} onChange={event => setRecordId(event.target.value)}>
        {!selected && <option value="" disabled>请选择已有记录</option>}
        {records.map(record => <option key={record.record_id} value={record.record_id}>
          {formatTime(record.created_at)} · {record.delivery_id} · {record.record_id}
        </option>)}
      </select></label>}
      {selected && <FieldTestRecord key={selected.record_id} record={selected} save={patch => save(selected, patch)}
        copy={() => void copyReport({ record_id: selected.record_id }, "已复制本次实测记录")} />}
    </>}

  </details>;
}
function FieldTestRecord({ record, save, copy }: { record: FieldTest; save: (patch: Record<string, unknown>) => Promise<void>; copy: () => void }) {
  const snap = record.snapshot;
  return <div className="ice-doc-form">
    <p className="ice-doc-muted">快照：{snap.delivery_kind === "export" ? "导出图文包" : "复制文案"} {formatTime(snap.delivered_at)} · 第 {snap.draft_revision} 版稿 ·
      {snap.images} 张图（裁切 {snap.cropped}）· {snap.channel_name}</p>
    <p className="ice-doc-muted">交付 {record.delivery_id} · 实测 {record.record_id}</p>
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
