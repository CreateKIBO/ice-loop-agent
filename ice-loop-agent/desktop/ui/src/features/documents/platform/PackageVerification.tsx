import * as React from "react";
import { accountStore } from "../../../data/client";
import type { PackageVerificationResult } from "../../../data/desktop";
import { useAlive } from "./shared";
import { Button } from "../../../components/ui";
import { docRpc, formatTime } from "../documentsApi";

const statusText = {
  intact: "文件与导出时一致",
  different: "图文包有差异",
  missing_directory: "原导出目录已移动或删除",
  unsafe_directory: "此目录无法安全复核，请检查目录或重新导出",
  unreadable_directory: "无法读取此目录，请检查访问权限",
  invalid_evidence: "这次导出的本地校验记录无法读取，请重新导出。",
  no_evidence: "这次导出没有保存校验依据。可重新导出一份图文包后复核。",
};
const issueText = {
  changed: "已修改", missing: "缺失", extra: "多出", unsafe: "类型异常或链接",
  unreadable: "无法读取", more_extra: "此目录还有更多额外项目",
};
export function PackageVerification({ accountId, draftId, deliveryId }: { accountId?: string; draftId: string; deliveryId: string }) {
  const [checked, setChecked] = React.useState<{ result: PackageVerificationResult; at: string; directory?: string }>();
  const [busy, setBusy] = React.useState<"original" | "selected" | null>(null);
  const [error, setError] = React.useState("");
  const [owner] = React.useState(() => accountId ?? accountStore.get());
  const alive = useAlive();
  const pending = React.useRef(false);
  const here = () => alive.current && accountStore.get() === owner;
  const selectAndVerify = window.ice?.verifyPackageFolder;
  async function verify(location: "original" | "selected") {
    if (!here() || pending.current) return;
    pending.current = true;
    setBusy(location);
    setError("");
    try {
      const params = { account_id: owner, draft_id: draftId, delivery_id: deliveryId };
      const checkedPackage = location === "selected"
        ? await selectAndVerify?.(params)
        : { result: await docRpc<PackageVerificationResult>("channels.verify_package", params) };
      if (here() && checkedPackage) setChecked({ ...checkedPackage, at: new Date().toISOString() });
    } catch (problem) {
      if (here()) setError((problem as Error).message);
    } finally {
      pending.current = false;
      if (here()) setBusy(null);
    }
  }
  return <div>
    <div className="ice-doc-row">
      <Button size="sm" variant="ghost" loading={busy === "original"} disabled={busy !== null}
        onClick={() => void verify("original")}>复核本地图文包</Button>
      {selectAndVerify && <Button size="sm" variant="ghost" loading={busy === "selected"} disabled={busy !== null}
        onClick={() => void verify("selected")}>选择其他目录复核</Button>}
    </div>
    <div role="status">
      {busy && "正在复核图文包…"}
      {!busy && checked && <div><strong>{checked.directory && checked.result.status === "missing_directory"
        ? "所选目录已移动或删除" : statusText[checked.result.status]}</strong>
        <div className="ice-doc-muted">{checked.directory ? `所选目录 ${checked.directory}` : "原导出目录"} · {formatTime(checked.at)} 复核
          {["intact", "different"].includes(checked.result.status) && ` · ${checked.result.matched} 个文件一致`}</div>
        {checked.result.issues.length > 0 && <ul>{checked.result.issues.map(issue =>
          <li key={issue.kind + "/" + issue.path}>{issueText[issue.kind]} · {issue.path}</li>)}</ul>}
      </div>}
    </div>
    {error && <p role="alert">复核失败 · {error}</p>}
  </div>;
}
