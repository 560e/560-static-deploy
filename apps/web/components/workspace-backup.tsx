"use client";

import { ArrowDownToLine, ArrowUpFromLine, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { errorText, exportWorkspaceBackup, importWorkspaceBackup } from "../lib/api";
import type { Workspace } from "../lib/models";
import { Field, Problem, SectionHead } from "./ui";

export function WorkspaceBackup({ workspace, kind, projectId, onImported, onClose }: {
  workspace: Workspace;
  kind: "accounts" | "projects";
  projectId?: string;
  onImported?(): void;
  onClose(): void;
}) {
  const accountBackup = kind === "accounts";
  const label = accountBackup ? "托管账户" : "项目";
  const [action, setAction] = useState<"export" | "import">("export");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const passphrase = String(data.get("passphrase") ?? "");
    setError("");
    setNotice("");
    if (action === "export" && passphrase !== data.get("confirm")) {
      setError("两次输入的备份口令不一致。");
      return;
    }
    const file = data.get("backup");
    if (action === "import" && (!(file instanceof File) || file.size === 0)) {
      setError("请选择备份文件。");
      return;
    }
    setBusy(true);
    try {
      if (action === "export") {
        await exportWorkspaceBackup(workspace.id, kind, passphrase, projectId);
        setNotice("已下载加密备份。请单独保管备份口令。");
      } else if (file instanceof File) {
        const result = await importWorkspaceBackup(workspace.id, kind, passphrase, file);
        setNotice("导入完成。新增 " + result.added + " 项，匹配已有 " + result.matched + " 项。");
        onImported?.();
      }
      form.reset();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  function select(next: "export" | "import") {
    setAction(next);
    setError("");
    setNotice("");
  }

  return <section className="panel form-panel" aria-label={label + "导入导出"}>
    <SectionHead title={projectId ? "导出当前项目" : label + "导入导出"}
      description={accountBackup ? "备份包含账户配置和已保存的 API 密钥，使用独立口令加密。" :
        projectId ? "备份包含版本文件、发布记录、原部署目标和域名。" :
          "迁移新服务器时，先导入托管账户，再导入项目。已有部署继续使用原地址。"}
      action={<button type="button" className="icon-button" aria-label="关闭导入导出" disabled={busy} onClick={onClose}><X size={18} /></button>} />
    {!projectId && <div className="form-actions" role="group" aria-label="选择导入或导出">
      <button type="button" className={"button " + (action === "export" ? "primary" : "secondary")} aria-pressed={action === "export"} disabled={busy} onClick={() => select("export")}><ArrowDownToLine size={16} />导出{label}</button>
      <button type="button" className={"button " + (action === "import" ? "primary" : "secondary")} aria-pressed={action === "import"} disabled={busy} onClick={() => select("import")}><ArrowUpFromLine size={16} />导入{label}</button>
    </div>}
    <form key={action} className="stack" onSubmit={transfer}>
      {action === "import" && <Field label="加密备份文件"><input name="backup" type="file" accept=".560backup" required disabled={busy} /></Field>}
      <Field label="备份口令" help={action === "export" ? "至少 12 个字符，用于在新服务器解锁备份。" : undefined}>
        <input name="passphrase" type="password" autoComplete={action === "export" ? "new-password" : "off"} minLength={12} maxLength={128} required disabled={busy} />
      </Field>
      {action === "export" && <Field label="确认备份口令">
        <input name="confirm" type="password" autoComplete="new-password" minLength={12} maxLength={128} required disabled={busy} />
      </Field>}
      <Problem message={error} />
      {notice && <div className="notice good" role="status">{notice}</div>}
      <div className="form-actions"><button className="button primary" disabled={busy}>
        {busy ? "处理中…" : action === "import" ? "开始导入" : "下载加密备份"}
      </button></div>
    </form>
  </section>;
}
