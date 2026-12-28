import * as React from "react";
import { Link, useParams } from "react-router-dom";
import { FolderKanban, Loader2 } from "lucide-react";

import { PageSkeleton, PageSurface } from "@/components/layout/page-surface";
import { ProjectView } from "@/components/project/project-view";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { AccessRevokedDialog } from "@/components/shared/access-revoked-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/client-api";
import { useApiResource } from "@/lib/use-api-resource";
import { useDelayedLoading } from "@/lib/use-delayed-loading";
import { useOnSyncComplete } from "@/lib/use-sync-refresh";
import { useRevokedAccess } from "@/lib/use-revoked-access";
import { useSharedProjects } from "@/lib/use-shared-projects";
import type { ProjectDetail } from "@/lib/types";

export function ProjectPage() {
  const { projectId = "" } = useParams();
  const { projects, refresh: refreshWorkspace } = useWorkspace();
  const projectSummary = projects.find((project) => project.id === projectId);
  const { data, error, loading, attempt, retry, refresh } = useApiResource(
    projectId,
    React.useCallback(
      () =>
        api<{ project: ProjectDetail }>(`/api/projects/${projectId}`).then(
          (result) => result.project,
        ),
      [projectId],
    ),
    "Could not load the project.",
  );
  const showSkeleton = useDelayedLoading(loading);
  const revoked = useRevokedAccess(projectId);
  const [revokedNoticed, setRevokedNoticed] = React.useState(false);
  const { pendingProjects } = useSharedProjects();
  const pendingProject = pendingProjects.find((entry) => entry.projectId === projectId);

  const reload = React.useCallback(() => {
    retry();
    void refreshWorkspace();
  }, [retry, refreshWorkspace]);

  useOnSyncComplete(() => {
    void refresh();
  });

  let content: React.ReactNode;
  if (loading) {
    if (!showSkeleton) {
      content = <div className="h-full" aria-busy="true" />;
    } else {
      content = (
        <PageSkeleton label="Loading project" scroll>
          <ProjectSkeleton boardCount={projectSummary?.boardCount ?? 3} />
        </PageSkeleton>
      );
    }
  } else if (error || !data) {
    if (pendingProject) {
      // The membership exists but the entities have not replicated yet:
      // show synchronisation progress instead of a missing-project error.
      content = (
        <PageSurface className="grid h-full place-items-center px-6">
          <div className="max-w-sm text-center">
            <Loader2 className="mx-auto size-5 animate-spin text-primary" aria-hidden="true" />
            <h1 className="font-display mt-4 text-xl font-semibold">
              Synchronising “{pendingProject.name}”
            </h1>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
              This shared project is downloading to your workspace. It becomes available as soon as
              the synchronisation finishes.
            </p>
            <Button
              className="mt-5"
              onClick={() => {
                void window.masarDesktop?.syncNow?.();
              }}
            >
              Sync now
            </Button>
          </div>
        </PageSurface>
      );
    } else {
      content = (
        <PageSurface className="grid h-full place-items-center px-6">
          <div className="max-w-sm text-center">
            <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
              <FolderKanban className="size-5" />
            </span>
            <h1 className="font-display mt-4 text-xl font-semibold">Project could not be loaded</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
              {error ?? "This project may have been deleted."}
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <Button onClick={retry}>Try again</Button>
              <Button asChild variant="outline">
                <Link to="/">Back to overview</Link>
              </Button>
            </div>
          </div>
        </PageSurface>
      );
    }
  } else {
    content = <ProjectView key={`${projectId}:${attempt}`} initialData={data} onChanged={reload} />;
  }

  return (
    <>
      <AccessRevokedDialog
        open={revoked && !revokedNoticed}
        onAcknowledge={() => setRevokedNoticed(true)}
        projectName={projectSummary?.name}
      />
      {content}
    </>
  );
}

function ProjectSkeleton({ boardCount }: { boardCount: number }) {
  return (
    <div className="page-pad mx-auto w-full max-w-[1220px]">
      <header>
        <Skeleton className="h-3 w-20" />
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <Skeleton className="h-8 w-56 max-w-full" />
            <Skeleton className="mt-3 h-3 w-80 max-w-full" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="size-8 rounded-md" />
            <Skeleton className="h-8 w-32 rounded-md" />
          </div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div
              key={index}
              className="rounded-xl border border-border/70 bg-card px-3.5 py-3 shadow-soft"
            >
              <Skeleton className="h-2.5 w-14" />
              <Skeleton className="mt-2 h-5 w-10" />
              <Skeleton className="mt-2 h-2.5 w-20" />
            </div>
          ))}
        </div>
      </header>

      <section className="mt-8">
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="mt-1.5 h-2.5 w-32" />
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: Math.max(1, boardCount) }).map((_, index) => (
            <div
              key={index}
              className="min-h-[104px] rounded-xl border border-border/70 bg-card p-3.5 shadow-soft"
            >
              <div className="flex items-center gap-2.5">
                <Skeleton className="size-8 rounded-lg" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-2/5" />
                  <Skeleton className="h-2.5 w-3/5" />
                </div>
              </div>
              <Skeleton className="mt-5 h-1.5 w-full rounded-full" />
            </div>
          ))}
        </div>
      </section>

      <div className="mt-8 grid gap-5 lg:grid-cols-2">
        {Array.from({ length: 2 }).map((_, index) => (
          <div key={index} className="rounded-xl border border-border/70 bg-card shadow-soft">
            <div className="flex items-center gap-2 border-b border-border/60 px-5 py-4">
              <Skeleton className="size-4 rounded" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-2.5 w-48 max-w-full" />
              </div>
            </div>
            <div className="space-y-2 p-4">
              {Array.from({ length: 3 }).map((_, row) => (
                <div key={row} className="flex items-center gap-3 py-1.5">
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3 w-3/5" />
                    <Skeleton className="h-2.5 w-2/5" />
                  </div>
                  <Skeleton className="h-2.5 w-12" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
