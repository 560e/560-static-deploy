"use client";

import { useEffect, useRef, useState } from "react";
import defaultCover from "../app/project-default-cover.webp";
import { fetchProjectHomeImage } from "../lib/api";
import { webUrl, type Project } from "../lib/models";

function HomeImage({ workspaceId, projectId }: { workspaceId: string; projectId: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState("");
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const target = container.current;
    if (!target) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void fetchProjectHomeImage(workspaceId, projectId, controller.signal).then(blob => {
        if (controller.signal.aborted) return;
        if (blob) {
          objectUrl = URL.createObjectURL(blob);
          setImage(objectUrl);
        } else setUnavailable(true);
      }).catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    }, { rootMargin: "140px" });
    observer.observe(target);
    return () => {
      observer.disconnect();
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, workspaceId]);

  return <div className="project-card-cover" ref={container}>
    {image && !unavailable
      ? <img className="project-cover" src={image} alt="首页预览" decoding="async" onError={() => setUnavailable(true)} />
      : <img className="project-cover" src={defaultCover.src} alt="默认项目封面" loading="lazy" decoding="async" />}
  </div>;
}

export function ProjectCardCover({ project, workspaceId }: { project: Project; workspaceId: string }) {
  const manual = webUrl(project.coverUrl);
  const [failed, setFailed] = useState<string | undefined>();
  if (manual?.startsWith("https://") && failed !== manual) {
    return <div className="project-card-cover"><img className="project-cover" src={manual} alt="项目封面" loading="lazy" decoding="async"
      referrerPolicy="no-referrer" onError={() => setFailed(manual)} /></div>;
  }
  const versions = project.targets?.map(target => target.currentVersionId).join(",") ?? "";
  return <HomeImage key={[workspaceId, project.id, project.updatedAt, versions].join(":")} workspaceId={workspaceId} projectId={project.id} />;
}
