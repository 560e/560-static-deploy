"use client";

import Link from "next/link";
import { releaseRecordsPath } from "./workspace-tabs";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Folder, Globe2, Rocket, UploadCloud } from "lucide-react";
import { type FormEvent, useCallback, useRef, useState } from "react";
import { isConnectionOnlyProvider } from "../../../packages/provider-account-settings";
import { isRootPublicSegment } from "../../../packages/validation/src/public-site-path";
import { api, ApiError, createVersion, errorText, items, uploadAsset, type UploadCheckpoint, useResource } from "../lib/api";
import { canWrite, formatBytes, providerNames, type Account, type Batch, type Project, type Provider, type Routing, type Target, type Version, type Workspace } from "../lib/models";
import { ProviderRecommendations } from "./provider-recommendations";
import { publicPathPattern, useUnifiedPublicLink, type PublishingDomain } from "./publishing-links";
import { Empty, Field, Go, Header, Loading, Problem, ProviderMark, SectionHead, Status, UploadPicker } from "./ui";

type Progress = {
  project?: Project; artifactId?: string; version?: Version; upload: UploadCheckpoint; targets: Map<string, Target>; requestKey?: string;
};

const steps = [
  { title: "项目信息", detail: "选择或新建项目", icon: Folder },
  { title: "构建产物", detail: "上传文件或选择版本", icon: UploadCloud },
  { title: "托管目标", detail: "选择账户并发布", icon: Globe2 }
];

const routingNames: Record<Routing, string> = { STATIC: "静态文件", SPA: "单页应用（SPA）" };
const releaseModes = { PRODUCTION: "正式发布", PREVIEW: "预览发布" };

export function ReleaseWizard({ workspace, projectId, versionId }: { workspace: Workspace; projectId?: string; versionId?: string }) {
  const router = useRouter();
  const id = workspace.id;
  const load = useCallback(async (signal: AbortSignal) => {
    const [projects, accounts, providers] = await Promise.all([items<Project>("/projects", id, signal),
      items<Account>("/provider-accounts", id, signal), items<Provider>("/providers", id, signal)]);
    const project = projectId ? await api<Project>("/projects/" + encodeURIComponent(projectId), id, { signal }) : undefined;
    return { projects: projects.filter(value => !value.archivedAt),
      accounts: accounts.filter(account => account.enabled !== false && !isConnectionOnlyProvider(account.provider)), project, providers };
  }, [id, projectId]);
  const { data, error, loading, reload } = useResource(["release-wizard", id, projectId ?? ""], load);
  const [step, setStep] = useState(projectId ? 1 : 0);
  const [choice, setChoice] = useState(projectId ?? "new");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [routing, setRouting] = useState<Routing>("STATIC");
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState("");
  const [version, setVersion] = useState(versionId ?? "");
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<"PRODUCTION" | "PREVIEW">("PRODUCTION");
  const [publicPath, setPublicPath] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState("");
  const progress = useRef<Progress>({ upload: {}, targets: new Map() });
  const existing = data?.project ?? data?.projects.find(project => project.id === choice);
  const unifiedLink = useUnifiedPublicLink(id, existing?.id);
  const loadPublishingDomain = useCallback((signal: AbortSignal) => api<PublishingDomain>("/system/publishing-domain", id, { signal }), [id]);
  const publishingDomain = useResource(["publishing-domain", id], loadPublishingDomain);
  const pathPrefix = publicPath && !publishingDomain.data?.hostname && !isRootPublicSegment(publicPath) ? "p/" : "";
  const loadVersions = useCallback((signal: AbortSignal) => existing ? items<Version>("/projects/" + existing.id + "/versions", id, signal) : Promise.resolve([]), [existing, id]);
  const available = useResource(["release-versions", id, existing?.id ?? ""], loadVersions);
  const loadTargets = useCallback((signal: AbortSignal) => existing ? items<Target>("/projects/" + existing.id + "/targets", id, signal) : Promise.resolve([]), [existing, id]);
  const knownTargets = useResource(["release-targets", id, existing?.id ?? ""], loadTargets);
  const modeAccounts = data?.accounts.filter(account => mode === "PRODUCTION" || (
    data.providers.some(provider => provider.id === account.provider && provider.available && provider.capabilities?.preview === true) &&
    ((account.provider !== "cloudflare-workers" && account.provider !== "tencent-edgeone") ||
      knownTargets.data?.some(target => target.accountId === account.id && target.remoteState === "ACTIVE" && !!target.remoteProjectId))
  )) ?? [];
  const frozen = Boolean(progress.current.requestKey);

  function pickProject(value: string) { setChoice(value); setVersion(""); setPublicPath(""); }
  function pickFile(value: File | null) {
    if (progress.current.version) return;
    progress.current.upload = {};
    progress.current.artifactId = undefined;
    setFile(value);
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure("");
    if (step < 2) { setStep(step + 1); return; }
    if (busy) return;
    if (!selected.length || selected.some(accountId => !modeAccounts.some(account => account.id === accountId))) {
      setFailure("请选择支持当前发布模式的托管账户。"); return;
    }
    const current = progress.current;
    try {
      setBusy("创建项目");
      current.project ??= existing ?? await api<Project>("/projects", id, { body: {
        name: name.trim(), slug: slug.trim(), description: description.trim() || undefined, routing
      } });
      const project = current.project;
      if (project.archivedAt) throw new Error("归档项目需要恢复后再发布。");
      if (version) {
        current.version ??= available.data?.find(value => value.id === version);
        if (!current.version) throw new Error("请选择当前项目中的有效版本。");
      } else if (!current.version) {
        if (!file) throw new Error("请先选择要发布的文件。");
        setBusy("上传并验证产物");
        current.artifactId ??= (await uploadAsset(id, file, current.upload)).id;
        setBusy("保存不可变版本");
        current.version = await createVersion(id, project, current.artifactId, message);
      }
      setBusy("准备托管目标");
      const path = "/projects/" + project.id;
      const existingTargets = existing ? await items<Target>(path + "/targets", id) : [];
      for (const accountId of selected) {
        if (current.targets.has(accountId)) continue;
        const target = existingTargets.find(value => value.accountId === accountId) ?? await api<Target>(path + "/targets", id, { body: { accountId } });
        current.targets.set(accountId, target);
      }
      setBusy("提交发布任务");
      current.requestKey ??= crypto.randomUUID();
      const batch = await api<Batch>(path + "/deployments", id, {
        headers: { "Idempotency-Key": current.requestKey },
        body: { versionId: current.version.id, targetIds: selected.map(accountId => current.targets.get(accountId)!.id), mode,
          ...(mode === "PRODUCTION" && publicPath && !unifiedLink.data?.path ? { publicPath } : {}) }
      });
      router.push(batch.deployments.length === 1 ? "/deployments/" + batch.deployments[0].id : "/deployments/batch/" + batch.id);
    } catch (failure) {
      if (failure instanceof ApiError && ["PUBLIC_PATH_IN_USE", "PUBLIC_PATH_ALREADY_ASSIGNED"].includes(failure.code ?? "")) {
        current.requestKey = undefined;
        unifiedLink.reload();
      }
      setFailure(errorText(failure));
      setBusy("");
    }
  }

  if (!canWrite(workspace)) return <section className="panel"><Empty title="当前角色无法新建发布" action={<Go href={releaseRecordsPath}>查看发布记录</Go>} icon={Rocket} /></section>;
  if (data?.project?.archivedAt) return <section className="panel"><Empty title="项目已归档" description="恢复项目后可继续发布。" action={<Go href={"/projects/" + data.project.id}>查看项目</Go>} icon={Folder} /></section>;
  const showVersion = existing && Boolean(available.data?.length);
  const invalidNext = step === 1 && (!file && !version || Boolean(version && !available.data?.some(value => value.id === version)));
  const currentProject = progress.current.project ?? existing;
  const currentVersion = progress.current.version ?? available.data?.find(value => value.id === version);
  const releaseRouting = currentVersion?.routing ?? currentVersion?.routingMode ?? currentProject?.routing ?? routing;
  const projectName = currentProject?.name || (choice === "new" && name.trim()) || "待填写";
  const projectSlug = currentProject?.slug || (choice === "new" && slug.trim());
  const artifactName = currentVersion?.artifact?.originalName ?? currentVersion?.artifact?.filename ?? currentVersion?.filename ?? file?.name;
  const selectedAccounts = modeAccounts.filter(account => selected.includes(account.id));
  return <>
    <Header title="新建发布" eyebrow={<Link className="back-link" href={projectId ? "/projects/" + projectId : releaseRecordsPath}><ArrowLeft size={15} />返回{projectId ? "项目" : "发布记录"}</Link>} />
    <Problem message={error} retry={reload} />
    {loading && !data ? <Loading /> : data && <div className="page-columns release-wizard">
      <div className="page-column">
        <ol className="wizard-steps" aria-label="发布步骤">{steps.map(({ title, detail, icon: Icon }, index) => <li className={(index === step ? "current " : "") + (index < step ? "complete" : "")} key={title} aria-current={index === step ? "step" : undefined}><span>{index < step ? <Check size={19} /> : <Icon size={20} />}</span><div><strong>{title}</strong><small>{detail}</small></div>{index !== steps.length - 1 && <i />}</li>)}</ol>
        <form className="panel wizard-form" onSubmit={publish}>
          <SectionHead title={steps[step].title} />
          <div className="wizard-body">
            {step === 0 && <>
              {data.projects.length > 0 && <Field label="发布项目"><select value={choice} onChange={event => pickProject(event.target.value)} disabled={Boolean(progress.current.project)}><option value="new">创建新项目</option>{data.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></Field>}
              {choice === "new" ? <>
                <fieldset className="field-group">
                  <legend>基本资料</legend>
                  <div className="field-group-body">
                    <div className="form-columns">
                      <Field label="项目名称"><input required value={name} onChange={event => {
                        setName(event.target.value);
                        if (!slugEdited) setSlug(event.target.value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^[-]+|[-]+$/g, ""));
                      }} placeholder="例如 产品文档" maxLength={100} disabled={Boolean(progress.current.project)} /></Field>
                      <Field label="项目标识" help="使用小写字母或数字开头、结尾，可包含连字符。"><input required maxLength={49} value={slug} pattern={String.raw`[a-z0-9](?:[a-z0-9\-]{0,47}[a-z0-9])?`} onChange={event => { setSlug(event.target.value); setSlugEdited(true); }} placeholder="product-docs" disabled={Boolean(progress.current.project)} /></Field>
                    </div>
                    <Field label="项目说明"><textarea rows={3} maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} placeholder="简要描述这个站点（选填）" disabled={Boolean(progress.current.project)} /></Field>
                  </div>
                </fieldset>
                <fieldset className="field-group">
                  <legend>站点访问</legend>
                  <div className="field-group-body"><Field label="路由模式"><select value={routing} onChange={event => setRouting(event.target.value as Routing)} disabled={Boolean(progress.current.project)}>{Object.entries(routingNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field></div>
                </fieldset>
              </> : <div className="notice"><Folder size={18} />{existing?.name} · {existing?.slug}</div>}
            </>}
            {step === 1 && <>
              <Problem message={available.error} retry={available.reload} />
              {showVersion && <Field label="选择发布版本"><select value={version} onChange={event => { setVersion(event.target.value); pickFile(null); }} disabled={Boolean(progress.current.version)}>
                <option value="">上传新版本</option>{available.data?.map(item => <option key={item.id} value={item.id}>v{item.number}{item.message ? " · " + item.message : ""}</option>)}
              </select></Field>}
              {!version && <fieldset className="field-group">
                <legend>上传产物</legend>
                <div className="field-group-body">
                  <UploadPicker file={file} onChange={pickFile} disabled={Boolean(progress.current.version)} />
                  <Field label="版本说明"><input value={message} onChange={event => setMessage(event.target.value)} maxLength={500} placeholder="说明本次更新（选填）" disabled={Boolean(progress.current.version)} /></Field>
                </div>
              </fieldset>}
              {version && available.loading && <Loading label="正在加载版本" />}
            </>}
            {step === 2 && <>
              <Field label="发布模式" help={mode === "PREVIEW" ? "预览使用单独的访问地址。部分平台要求目标已完成首次正式发布。" : "每个目标分别验证正式地址和 HTTPS。"}>
                <select value={mode} disabled={Boolean(busy) || frozen} onChange={event => {
                  setMode(event.target.value === "PREVIEW" ? "PREVIEW" : "PRODUCTION"); setSelected([]); setFailure("");
                }}>{Object.entries(releaseModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
              </Field>
              {mode === "PRODUCTION" && (unifiedLink.data?.path ? <div className="field">
                <span>统一访问地址</span><code>{unifiedLink.data.url}</code>
              </div> : <Field label="发布路径（选填）" help="留空自动生成，后续可在项目域名页修改。">
                <input value={publicPath} onChange={event => setPublicPath(event.target.value.toLowerCase())} maxLength={48}
                  pattern={publicPathPattern} placeholder="例如 lighthouse" spellCheck={false} autoComplete="off" disabled={Boolean(busy) || frozen} />
                {publishingDomain.data?.baseUrl && <small>{publishingDomain.data.baseUrl}{pathPrefix}{publicPath || "随机短码"}/</small>}
              </Field>)}
              {mode === "PREVIEW" && <Problem message={knownTargets.error} retry={knownTargets.reload} />}
              <fieldset className="field-group" disabled={Boolean(busy) || frozen}>
                <legend>选择托管账户</legend>
                <div className="field-group-body">
                  {modeAccounts.length ? <div className="check-list">{modeAccounts.map(account => <label className={"compact-card check-card" + (selected.includes(account.id) ? " checked" : "")} key={account.id}>
                    <input aria-label={account.name} type="checkbox" checked={selected.includes(account.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, account.id] : previous.filter(value => value !== account.id))} />
                    <ProviderMark provider={account.provider} /><span><strong>{account.name}</strong><small>{providerNames[account.provider] ?? account.provider}</small></span><Status value={account.connection ?? account.status} />
                  </label>)}</div> : mode === "PREVIEW" && knownTargets.loading ? <Loading label="正在加载可用预览目标" /> :
                    <Empty title={mode === "PREVIEW" ? "暂无可用预览目标" : "暂无托管账户"} action={<Go href="/accounts">管理托管账户</Go>} icon={Globe2} />}
                </div>
              </fieldset>
              {version && modeAccounts.length > 0 && <ProviderRecommendations key={version + ":" + mode} workspaceId={id} versionId={version}
                accounts={modeAccounts} mode={mode} disabled={Boolean(busy) || frozen}
                choose={accountId => setSelected(previous => [...new Set([...previous, accountId])])} />}
            </>}
            <Problem message={failure} />
            {busy && <Loading label={busy} />}
          </div>
          <div className="wizard-actions">
            {step > (projectId ? 1 : 0) ? <button className="button secondary" type="button" disabled={Boolean(busy) || frozen} onClick={() => { setStep(step - 1); setFailure(""); }}><ArrowLeft size={16} />上一步</button> : <Go href={projectId ? "/projects/" + projectId : releaseRecordsPath} kind="ghost">取消</Go>}
            <button type="submit" className="button primary" disabled={Boolean(busy) || invalidNext || (step === 2 && !selected.length)}>{step === 2 ? <><Rocket size={16} />{frozen ? "重试提交" : "提交发布"}</> : <>下一步<ArrowRight size={16} /></>}</button>
          </div>
        </form>
      </div>
      <aside className="panel form-panel release-wizard-summary" aria-labelledby="release-wizard-summary">
        <h2 id="release-wizard-summary">发布概览</h2>
        <dl className="release-facts">
          <div><dt><Folder size={16} />项目</dt><dd>{projectName}{projectSlug && <small><code>{projectSlug}</code> · {routingNames[releaseRouting]}</small>}</dd></div>
          <div><dt><UploadCloud size={16} />产物</dt><dd>{currentVersion ? "v" + currentVersion.number : artifactName ?? (version && available.loading ? "正在加载版本…" : "待选择")}
            {currentVersion && artifactName ? <small>{artifactName}</small> : !currentVersion && file ? <small>{formatBytes(file.size)} · 新版本</small> : null}</dd></div>
          <div><dt><Rocket size={16} />模式</dt><dd>{releaseModes[mode]}</dd></div>
          <div><dt><Globe2 size={16} />托管目标</dt><dd aria-live="polite">{selectedAccounts.length ? <>
            {selectedAccounts.length} 个目标<ul className="release-selected-accounts">{selectedAccounts.map(account => <li key={account.id}>{account.name}</li>)}</ul>
          </> : "待选择"}</dd></div>
        </dl>
        <p className="wizard-foot section-divider"><CheckCircle2 size={16} />各托管目标的 HTTPS 验证结果可在发布记录中查看。</p>
      </aside>
    </div>}
  </>;
}
