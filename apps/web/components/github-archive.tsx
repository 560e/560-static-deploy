"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { api, errorText } from "../lib/api";
import { canAdmin, type Project, type Version, type Workspace } from "../lib/models";
import { Empty, External, Field, Loading, Problem, SectionHead } from "./ui";

const statuses = { ARCHIVING: "正在归档", SUCCESS: "归档成功", FAILED: "归档失败", UNKNOWN: "待确认" };
const ownerTypes = { USER: "个人账户", ORG: "组织" };
const visibilityNames = { PRIVATE: "私有", PUBLIC: "公开" };

type Destination = { owner: string; ownerType: keyof typeof ownerTypes; repository: string; visibility: keyof typeof visibilityNames };
type ArchiveState = Destination & {
  status: keyof typeof statuses;
  locked?: boolean;
  url?: string | null;
  lastVersionId?: string | null;
  commit?: string | null;
  lastError?: string | null;
  pendingVersionId?: string | null;
};
type ArchiveRequest = Destination & { versionId: string; token: string; confirmed: true; confirmPublic?: string };
type ArchiveResponse = { archive: ArchiveState | null };

function versionLabel(version: Version) {
  return "v" + version.number + (version.message ? " · " + version.message : "");
}

export function GitHubArchive({ workspace, project, versions }: { workspace: Workspace; project: Project; versions: Version[] }) {
  const queryClient = useQueryClient();
  const queryKey = ["github-archive", workspace.id, project.id];
  const path = "/projects/" + encodeURIComponent(project.id) + "/github-archive";
  const result = useQuery({
    queryKey, queryFn: ({ signal }) => api<ArchiveResponse>(path, workspace.id, { signal }),
    refetchInterval: query => query.state.data?.archive?.status === "ARCHIVING" ? 3_000 : false,
  });
  const archive = result.data?.archive;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  async function send(input: ArchiveRequest) {
    setBusy(true);
    setFailure("");
    try {
      const saved = await api<ArchiveResponse>(path, workspace.id, { body: input });
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, saved);
    } catch (error) {
      setFailure(errorText(error));
      await result.refetch();
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel form-panel" aria-label="归档到 GitHub">
    <SectionHead title="归档到 GitHub" description="将一个本地静态产物版本保存到 GitHub 仓库。" action={<Archive size={20} />} />
    <Problem message={result.error ? errorText(result.error) : undefined} retry={() => void result.refetch()} />
    <Problem message={failure} />
    {result.isPending && <Loading label="正在读取归档状态" />}
    {archive && <ArchiveSummary archive={archive} versions={versions} />}
    {archive !== undefined && canAdmin(workspace)
      ? versions.length ? <ArchiveForm project={project} versions={versions} archive={archive} busy={busy} send={send} />
        : <Empty title="暂无可归档的版本" icon={Archive} />
      : archive === null && <Empty title="尚无 GitHub 归档" icon={Archive} />}
  </section>;
}

function ArchiveSummary({ archive, versions }: { archive: ArchiveState; versions: Version[] }) {
  const path = archive.owner + "/" + archive.repository;
  const version = versions.find(candidate => candidate.id === archive.lastVersionId);
  return <>
    <dl className="project-properties">
      <div><dt>归档仓库</dt><dd>{archive.url ? <External url={archive.url}>{path}</External> : <code>{path}</code>}</dd></div>
      <div><dt>归档状态</dt><dd role="status">{statuses[archive.status]}</dd></div>
      <div><dt>最近归档版本</dt><dd>{version ? <span title={version.id}>{"v" + version.number}</span> : <code>{archive.lastVersionId ?? "—"}</code>}</dd></div>
      <div><dt>GitHub 提交</dt><dd><code>{archive.commit ?? "—"}</code></dd></div>
      <div><dt>所有者类型</dt><dd>{ownerTypes[archive.ownerType]}</dd></div>
      <div><dt>仓库可见性</dt><dd>{visibilityNames[archive.visibility]}</dd></div>
      {archive.lastError && <div><dt>最近错误</dt><dd><code>{archive.lastError}</code></dd></div>}
    </dl>
    {archive.status === "UNKNOWN" && <div className="notice">请使用同一版本重试。平台会先核对上次归档的结果。</div>}
  </>;
}

function ArchiveForm({ project, versions, archive, busy, send }: {
  project: Project; versions: Version[]; archive: ArchiveState | null; busy: boolean; send(input: ArchiveRequest): Promise<void>;
}) {
  const tokenInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Destination>(() => ({
    owner: archive?.owner ?? "", ownerType: archive?.ownerType ?? "USER",
    repository: archive?.repository ?? project.slug, visibility: archive?.visibility ?? "PRIVATE",
  }));
  const [versionId, setVersionId] = useState(versions[0]?.id ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [publicConfirmation, setPublicConfirmation] = useState("");
  const reconciling = archive?.status === "UNKNOWN";
  const locked = Boolean(archive && (archive.locked !== false || reconciling));
  const versionChoice = reconciling ? archive.pendingVersionId ?? "" : versionId;
  const selectedVersion = versions.find(version => version.id === versionChoice);
  const destination = locked && archive ? archive : draft;
  const { owner, repository, ownerType, visibility } = destination;
  const repositoryPath = (owner.trim() + "/" + repository.trim()).toLowerCase();
  const publicRepository = visibility === "PUBLIC";
  const frozen = busy || archive?.status === "ARCHIVING";
  const ready = Boolean(selectedVersion && owner.trim() && repository.trim() && confirmed &&
    (!publicRepository || publicConfirmation.trim().toLowerCase() === repositoryPath));

  function resetConfirmation() {
    setConfirmed(false);
    setPublicConfirmation("");
  }

  function editDestination(change: Partial<Destination>) {
    setDraft(current => ({ ...current, ...change }));
    resetConfirmation();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = tokenInput.current?.value.trim();
    if (frozen || !ready || !selectedVersion || !token || !tokenInput.current) return;
    tokenInput.current.value = "";
    resetConfirmation();
    void send({
      versionId: selectedVersion.id, owner: owner.trim(), ownerType, repository: repository.trim(), visibility, token,
      confirmed: true, ...(publicRepository && { confirmPublic: publicConfirmation }),
    });
  }

  return <form className="stack" onSubmit={submit}>
    <fieldset className="field-group"><legend>静态产物</legend><div className="field-group-body">
      <Field label="归档版本"><select value={versionChoice} disabled={frozen || reconciling} onChange={event => { setVersionId(event.target.value); resetConfirmation(); }}>
        {reconciling && !selectedVersion && <option value={versionChoice}>待确认版本 {versionChoice}</option>}
        {versions.map(version => <option value={version.id} key={version.id}>{versionLabel(version)}</option>)}
      </select></Field>
    </div></fieldset>
    {!locked && <fieldset className="field-group"><legend>归档仓库</legend><div className="field-group-body form-columns">
        <Field label="所有者类型"><select value={ownerType} disabled={frozen} onChange={event => editDestination({ ownerType: event.target.value as Destination["ownerType"] })}>
          <option value="USER">个人账户</option><option value="ORG">组织</option>
        </select></Field>
        <Field label="归档所有者"><input value={owner} required maxLength={39} disabled={frozen} onChange={event => editDestination({ owner: event.target.value })} /></Field>
        <Field label="归档仓库名称"><input value={repository} required maxLength={100} disabled={frozen} onChange={event => editDestination({ repository: event.target.value })} /></Field>
        <Field label="仓库可见性"><select value={visibility} disabled={frozen} onChange={event => editDestination({ visibility: event.target.value as Destination["visibility"] })}>
          <option value="PRIVATE">私有</option><option value="PUBLIC">公开</option>
        </select></Field>
    </div></fieldset>}
    <fieldset className="field-group"><legend>归档授权</legend><div className="field-group-body">
      <Field label="GitHub 归档令牌" help="使用具有目标仓库写入权限的 GitHub 令牌，每次归档单独输入。"><input ref={tokenInput} type="password" autoComplete="off" minLength={8} maxLength={512} required disabled={frozen} /></Field>
      {publicRepository && <Field label="公开仓库确认" help={"归档内容将公开。请输入「" + repositoryPath + "」确认。"}>
        <input value={publicConfirmation} onChange={event => setPublicConfirmation(event.target.value)} autoComplete="off" maxLength={142} spellCheck={false} required disabled={frozen} />
      </Field>}
      <label className="inline-actions"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={frozen} />我确认归档所选版本</label>
    </div></fieldset>
    {reconciling && !selectedVersion && <Problem message="待确认的版本不可用，请重新加载项目。" />}
    <div className="inline-actions"><button className="button primary" type="submit" disabled={frozen || !ready}>{frozen ? "正在归档…" : "归档所选版本"}</button></div>
  </form>;
}
