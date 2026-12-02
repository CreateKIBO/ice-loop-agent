import * as React from "react";
import { accountStore } from "../../../data/client";
import { useAlive } from "./shared";
import { Button } from "../../../components/ui";
import { docRpc, formatTime } from "../documentsApi";

const statusText = {
  intact: "文件与导出时一致",
  different: "图文包有差异",
  missing_directory: "原导出目录已移动或删除",
  unsafe_directory: "原位置无法安全复核，请检查目录或重新导出",
  unreadable_directory: "无法读取原导出目录，请检查访问权限",
  invalid_evidence: "这次导出的本地校验记录无法读取，请重新导出。",
  no_evidence: "这次导出没有保存校验依据。可重新导出一份图文包后复核。",
};
const issueText = {
  changed: "已修改", missing: "缺失", extra: "多出", unsafe: "类型异常或链接",
  unreadable: "无法读取", more_extra: "此目录还有更多额外项目",
};
type Result = {
  status: keyof typeof statusText;
  matched: number;
  issues: { kind: keyof typeof issueText; path: string }[];
};

export function PackageVerification({ accountId, draftId, deliveryId }: { accountId?: string; draftId: string; deliveryId: string }) {
  const [checked, setChecked] = React.useState<{ result: Result; at: string }>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [owner] = React.useState(() => accountId ?? accountStore.get());
  const alive = useAlive();
  const pending = React.useRef(false);
  const here = () => alive.current && accountStore.get() === owner;
  async function verify() {
    if (!here() || pending.current) return;
    pending.current = true;
    setBusy(true);
    setChecked(undefined);
    setError("");
    try {
      const result = await docRpc<Result>("channels.verify_package", { account_id: owner, draft_id: draftId, delivery_id: deliveryId });
      if (here()) setChecked({ result, at: new Date().toISOString() });
    } catch (problem) {
      if (here()) setError((problem as Error).message);
    } finally {
      pending.current = false;
      if (here()) setBusy(false);
    }
  }
  return <div>
    <Button size="sm" variant="ghost" loading={busy} disabled={busy} onClick={() => void verify()}>复核本地图文包</Button>
    <div role="status">
      {busy && "正在读取导出文件…"}
      {checked && <div><strong>{statusText[checked.result.status]}</strong>
        <div className="ice-doc-muted">{formatTime(checked.at)} 复核
          {["intact", "different"].includes(checked.result.status) && ` · ${checked.result.matched} 个文件一致`}</div>
        {checked.result.issues.length > 0 && <ul>{checked.result.issues.map(issue =>
          <li key={issue.kind + "/" + issue.path}>{issueText[issue.kind]} · {issue.path}</li>)}</ul>}
      </div>}
    </div>
    {error && <p role="alert">复核失败 · {error}</p>}
  </div>;
}
