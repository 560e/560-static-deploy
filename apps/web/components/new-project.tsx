"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Copy, Download, Folder, GitBranch } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { api, errorText, items } from "../lib/api";
import { branchRefPrefix, derivePublishBranch, documentationPresets, documentationWorkflow, maxPublishBranchLength, type DocumentationFramework } from "../lib/documentation-presets";
import { canWrite, defaultProjectType, providerNames, type Account, type Project, type Provider, type Target, type Workspace } from "../lib/models";
import { Button } from "./button";
import { cloudBaseBody, CloudBaseEndpointFields, type CloudBaseUrls } from "./project-backend";
import { Empty, Field, Go, Header, Loading, Problem, SectionHead } from "./ui";

type ProjectTemplate = "STATIC" | "SPA" | DocumentationFramework;

const projectSlugPattern = /^[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/;
const workflowFile = "560-docs.yml";
const emptyBackend: CloudBaseUrls = { previewUrl: "", productionUrl: "" };

export function NewProject({ workspace }: { workspace: Workspace }) {
  return <div className="page-column">
    <Header title="新建项目" eyebrow={<Link className="back-link" href="/projects"><ArrowLeft size={15} />返回项目</Link>} />
    {canWrite(workspace) ? <ProjectForm workspace={workspace} /> : <section className="panel">
      <Empty title="当前角色无法新建项目" icon={Folder} action={<Go href="/projects">查看项目</Go>} />
    </section>}
  </div>;
}

function ProjectForm({ workspace }: { workspace: Workspace }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const workspaceId = workspace.id;
  const [template, setTemplate] = useState<ProjectTemplate>("STATIC");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [sourceBranch, setSourceBranch] = useState("main");
  const [publishBranchOverride, setPublishBranchOverride] = useState<string>();
  const [autoSync, setAutoSync] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [project, setProject] = useState<Project>();
  const [target, setTarget] = useState<Target>();
  const [linkBackend, setLinkBackend] = useState(false);
  const [backendUrls, setBackendUrls] = useState<CloudBaseUrls>(emptyBackend);
  const [busy, setBusy] = useState("");
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState(false);
  const [clipboard, setClipboard] = useState("");
  const submitting = useRef(false);
  const backendAttempted = useRef(false);
  const framework = template === "VITEPRESS" || template === "VUEPRESS" ? template : undefined;
  const preset = framework && documentationPresets[framework];
  const projectSlug = project?.slug ?? slug;
  const validSlug = projectSlugPattern.test(projectSlug);
  const publishBranch = publishBranchOverride ?? (validSlug ? derivePublishBranch(projectSlug) : "");
  const enableAutomation = Boolean(framework && autoSync);
  const projectHref = project && "/projects/" + encodeURIComponent(project.id);
  const backend = cloudBaseBody(linkBackend ? backendUrls : emptyBackend);
  const hasBackend = Boolean(backend.previewUrl || backend.productionUrl);

  const catalog = useQuery({
    queryKey: ["project-creation-accounts", workspaceId],
    enabled: enableAutomation && !saved,
    queryFn: async ({ signal }) => {
      const [providers, accounts] = await Promise.all([
        items<Provider>("/providers", workspaceId, signal), items<Account>("/provider-accounts", workspaceId, signal),
      ]);
      return accounts.filter(account => account.enabled && providers.some(provider =>
        provider.id === account.provider && provider.available && provider.capabilities?.production === true));
    },
  });
  const accounts = catalog.data ?? [];
  let workflow = "";
  let workflowError = "";
  if (framework && validSlug) {
    try { workflow = documentationWorkflow({ framework, sourceBranch: sourceBranch.trim(), publishBranch: publishBranch.trim() }); }
    catch { workflowError = "请填写两个不同且有效的 Git 分支名称。"; }
  }
  const automationReady = Boolean(catalog.isSuccess && workflow && confirmation === projectSlug && accounts.some(account => account.id === accountId));
  const ready = Boolean(name.trim() && validSlug && (!enableAutomation || automationReady));

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || saved || !ready || !canWrite(workspace)) return;
    const fields = new FormData(event.currentTarget);
    submitting.current = true;
    setFailure("");
    try {
      setBusy(project ? "正在保存配置…" : "正在创建项目…");
      const created = project ?? await api<Project>("/projects", workspaceId, { body: {
        name: name.trim(), slug: projectSlug, description: description.trim(),
        routing: template === "SPA" ? "SPA" : "STATIC",
        projectType: preset ? preset.label : template === "SPA" ? "单页应用" : defaultProjectType,
      } });
      const path = "/projects/" + encodeURIComponent(created.id);
      if (!project) {
        setProject(created);
        void queryClient.invalidateQueries({ queryKey: ["projects", workspaceId] });
        void queryClient.invalidateQueries({ queryKey: ["dashboard", workspaceId] });
      }
      if (hasBackend || backendAttempted.current) {
        setBusy("正在保存后端配置…");
        backendAttempted.current = true;
        await api(path + "/backend", workspaceId, { method: "PUT", body: backend });
      }
      if (!enableAutomation) {
        router.replace(hasBackend ? path + "?tab=backend" : path);
        return;
      }
      setBusy("正在准备托管目标…");
      const deploymentTarget = target ?? await api<Target>(path + "/targets", workspaceId, { body: { accountId } });
      setTarget(deploymentTarget);
      setBusy("正在保存 GitHub 配置…");
      const token = String(fields.get("token") ?? "").trim();
      await api(path + "/github-source", workspaceId, { method: "PUT", body: {
        owner: String(fields.get("owner") ?? "").trim(), repository: String(fields.get("repository") ?? "").trim(),
        ref: branchRefPrefix + publishBranch.trim(), directory: ".", targetIds: [deploymentTarget.id], mode: "PRODUCTION",
        autoSync: true, confirmProduction: confirmation, ...(token ? { token } : {}),
      } });
      setSaved(true);
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      submitting.current = false;
      setBusy("");
    }
  }

  function changeName(value: string) {
    setName(value);
    if (!slugEdited) setSlug(value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").slice(0, 49).replace(/^-+|-+$/g, ""));
  }

  async function copyWorkflow() {
    try {
      await navigator.clipboard.writeText(workflow);
      setClipboard("已复制工作流。");
    } catch {
      setClipboard("无法访问剪贴板，请手动复制或下载。");
    }
  }

  function downloadWorkflow() {
    const url = URL.createObjectURL(new Blob([workflow], { type: "text/yaml;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = workflowFile;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <form className="page-columns" onSubmit={create}>
    <div className="page-column">
      <section className="panel form-panel">
        <SectionHead title="项目信息" />
        <fieldset className="field-group" disabled={Boolean(busy || project)}>
          <legend>基本资料</legend>
          <div className="field-group-body">
            <Field label="项目类型"><select value={template} onChange={event => {
              setTemplate(event.target.value as ProjectTemplate);
              setAutoSync(false);
              setConfirmation("");
            }}>
              <option value="STATIC">静态站点</option>
              <option value="SPA">单页应用（SPA）</option>
              <option value="VITEPRESS">VitePress</option>
              <option value="VUEPRESS">VuePress</option>
            </select></Field>
            <div className="form-columns">
              <Field label="项目名称"><input required maxLength={100} placeholder="例如 产品文档" value={name} onChange={event => changeName(event.target.value)} /></Field>
              <Field label="项目标识" help="使用小写字母、数字和连字符。"><input required maxLength={49} value={slug} pattern={String.raw`[a-z0-9](?:[a-z0-9\-]{0,47}[a-z0-9])?`} placeholder="product-docs" onChange={event => {
                setSlug(event.target.value);
                setSlugEdited(true);
              }} /></Field>
            </div>
            <Field label="项目说明"><textarea value={description} onChange={event => setDescription(event.target.value)} rows={3} maxLength={1000} placeholder="简要描述这个站点（选填）" /></Field>
          </div>
        </fieldset>
      </section>

      {framework && !saved && <section className="panel form-panel">
        <SectionHead title="GitHub 自动发布" description="定期读取产物分支中的静态文件，生成版本并正式发布。" />
        <fieldset className="field-group" disabled={Boolean(busy)}>
          <legend>发布设置</legend>
          <div className="field-group-body">
            <label className="check-option"><input type="checkbox" checked={autoSync} onChange={event => {
              setAutoSync(event.target.checked);
              setConfirmation("");
            }} />启用自动同步并正式发布</label>
            {enableAutomation && <>
              <div className="form-columns">
                <Field label="仓库所有者"><input name="owner" required maxLength={39} placeholder="example-org" /></Field>
                <Field label="仓库名称"><input name="repository" required maxLength={100} placeholder="documentation" /></Field>
              </div>
              <Field label="GitHub 只读令牌" help="私有仓库请填写具有仓库内容读取权限的令牌。"><input name="token" type="password" autoComplete="off" maxLength={512} /></Field>
              <Problem message={catalog.error ? errorText(catalog.error) : undefined} retry={() => void catalog.refetch()} />
              {catalog.isPending ? <Loading label="正在读取托管账户" /> : catalog.isSuccess && (
                accounts.length ? <Field label="托管账户"><select required value={accountId} disabled={Boolean(target)} onChange={event => setAccountId(event.target.value)}>
                  <option value="">选择支持正式发布的账户</option>
                  {accounts.map(account => <option key={account.id} value={account.id}>{account.name} · {providerNames[account.provider]}</option>)}
                </select></Field> : <p className="muted">当前工作空间没有可用的正式发布账户。 <Link className="text-link" href="/accounts">管理托管账户</Link></p>
              )}
              <Field label="正式发布确认" help={projectSlug ? "完整输入项目标识 " + projectSlug + " 以确认。" : "填写项目标识后，在此完整输入该标识。"}>
                <input required value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" />
              </Field>
            </>}
          </div>
        </fieldset>
      </section>}

      {!saved && <section className="panel form-panel">
        <SectionHead title="外部后端" />
        <fieldset className="field-group" disabled={Boolean(busy)}>
          <legend>后端服务</legend>
          <div className="field-group-body">
            <label className="check-option">
              <input type="checkbox" checked={linkBackend} onChange={event => setLinkBackend(event.target.checked)} />
              关联腾讯云 CloudBase
            </label>
            {linkBackend && <>
              <CloudBaseEndpointFields urls={backendUrls} onChange={setBackendUrls} />
              <p className="muted">可只填写一个环境。创建项目后可在「外部后端」分别测试。</p>
            </>}
          </div>
        </fieldset>
      </section>}

      <Problem message={failure} />
      {saved && <div className="notice good" role="status"><CheckCircle2 size={17} />项目已创建，GitHub 自动发布配置已保存。将工作流提交到源码分支后，就可以生成首个产物。</div>}
      <div className="inline-actions">
        {!saved && <Button variant="primary" type="submit" disabled={Boolean(busy) || !ready}>
          {busy || (project ? enableAutomation && !hasBackend ? "重试 GitHub 配置" : "重试项目配置" : "创建项目")}
        </Button>}
        {projectHref && (saved || failure) && <Go href={projectHref}>{saved ? "查看项目" : "查看已创建的项目"}</Go>}
        {projectHref && saved && hasBackend && <Go href={projectHref + "?tab=backend"}>测试后端连通性</Go>}
      </div>
    </div>

    {preset && <section className="panel form-panel">
      <SectionHead title="GitHub Actions 工作流" description={`将工作流保存到 .github/workflows/${workflowFile}。依赖与锁文件放在仓库根目录，文档放在 docs/。`} action={<GitBranch size={20} />} />
      <dl className="release-facts">
        <div><dt>构建命令</dt><dd><code>{preset.command}</code></dd></div>
        <div><dt>产物目录</dt><dd><code>{preset.outputDirectory}</code></dd></div>
      </dl>
      <fieldset className="field-group" disabled={Boolean(busy || saved)}>
        <legend>分支设置</legend>
        <div className="field-group-body">
          <Field label="源码分支"><input value={sourceBranch} maxLength={255} onChange={event => {
            setSourceBranch(event.target.value);
            setClipboard("");
          }} /></Field>
          <Field label="产物分支" help="请使用专供该工作流的新分支。启用自动发布后，平台会同步该分支已有的产物。"><input value={publishBranch} maxLength={maxPublishBranchLength} placeholder="560-docs/product-docs" onChange={event => {
            setPublishBranchOverride(event.target.value || undefined);
            setClipboard("");
          }} /></Field>
        </div>
      </fieldset>
      <Problem message={workflowError} />
      {workflow && <>
        <Field label="工作流 YAML"><textarea style={{ fontFamily: "monospace" }} rows={10} readOnly value={workflow} spellCheck={false} wrap="off" /></Field>
        <div className="inline-actions">
          <Button onClick={() => void copyWorkflow()}><Copy size={16} />复制工作流</Button>
          <Button onClick={downloadWorkflow}><Download size={16} />下载工作流</Button>
        </div>
        {clipboard && <p className="muted" role="status">{clipboard}</p>}
      </>}
    </section>}
  </form>;
}
