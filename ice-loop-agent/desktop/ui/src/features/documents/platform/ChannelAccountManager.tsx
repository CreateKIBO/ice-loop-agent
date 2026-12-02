import * as React from "react";
import { Button, Input } from "../../../components/ui";
import { docRpc } from "../documentsApi";
import type { ChannelAccount } from "./api";
import { shortId } from "./shared";

export function ChannelAccountManager({ accounts, accountId, here, onChanged }: {
  accounts: ChannelAccount[]; accountId: string; here: () => boolean; onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = React.useState<{id: string; name: string} | null>(null);
  const [confirm, setConfirm] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const lock = React.useRef(false);

  const change = async (row: ChannelAccount, rename: boolean) => {
    if (!here() || lock.current) return;
    lock.current = true; setBusy(true); setError("");
    const scope = {account_id: accountId, channel_id: row.channel_id};
    try {
      if (rename && editing) {
        await docRpc("channels.account_save", {...scope, display_name: editing.name.trim()});
      } else {
        await docRpc("channels.account_archive", {...scope, restore: row.state === "archived"});
      }
      if (!here()) return;
      setEditing(null); setConfirm(null);
      await onChanged();
    } catch (problem) { if (here()) setError((problem as Error).message); }
    finally { lock.current = false; if (here()) setBusy(false); }
  };

  return <details className="ice-platform-section">
    <summary>管理账号别名</summary>
    {error && <p role="alert">{error}</p>}
    {!accounts.length && <p className="ice-doc-muted">还没有账号别名。</p>}
    <ul>{accounts.map(row => <li key={row.channel_id}>
      <div className="ice-doc-row">
        <strong>{row.display_name}（{shortId(row.channel_id)}）</strong>
        <span className="ice-doc-muted">{row.state === "archived" ? "已停用" : "使用中"}</span>
        <Button size="sm" disabled={busy} onClick={() => { setEditing({id: row.channel_id, name: row.display_name}); setConfirm(null); setError(""); }}>改名</Button>
        {row.state === "archived"
          ? <Button size="sm" disabled={busy} onClick={() => void change(row, false)}>恢复账号</Button>
          : <Button size="sm" disabled={busy} onClick={() => { setConfirm(row.channel_id); setEditing(null); setError(""); }}>停用账号</Button>}
      </div>
      {editing?.id === row.channel_id && <form className="ice-doc-row" onSubmit={event => { event.preventDefault(); if (editing.name.trim()) void change(row, true); }}>
        <Input aria-label="新的账号别名" value={editing.name} maxLength={30} disabled={busy}
          onChange={event => setEditing({...editing, name: event.target.value})} />
        <Button size="sm" type="submit" disabled={busy || !editing.name.trim()}>保存别名</Button>
        <Button size="sm" type="button" disabled={busy} onClick={() => setEditing(null)}>取消改名</Button>
      </form>}
      {confirm === row.channel_id && <div className="ice-doc-row">
        <span>停用后暂停该账号的新交付，已有稿件和记录仍可查阅。</span>
        <Button size="sm" disabled={busy} onClick={() => void change(row, false)}>确认停用</Button>
        <Button size="sm" disabled={busy} onClick={() => setConfirm(null)}>取消停用</Button>
      </div>}
    </li>)}</ul>
  </details>;
}
