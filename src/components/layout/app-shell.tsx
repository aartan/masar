import * as React from "react";
import { Link, useLocation } from "react-router-dom";
import { Menu, Search, TriangleAlert } from "lucide-react";

import { Logo } from "@/components/brand/logo";
import { SidebarContent } from "@/components/layout/sidebar";
import { useWorkspace } from "@/components/layout/workspace-provider";
import { CreateBoardDialog } from "@/components/board/create-board-dialog";
import { CommandPalette } from "@/components/search/command-palette";
import { ShortcutsDialog } from "@/components/search/shortcuts-dialog";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useSidebarPreference } from "@/lib/use-sidebar-preference";
import { cn } from "@/lib/utils";

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    projects,
    folders,
    boards,
    user,
    conflictCount,
    loading,
    error,
    refresh,
    reorderProjects,
    moveBoards,
    moveFolder,
  } = useWorkspace();
  const location = useLocation();
  const { collapsed: sidebarCollapsed, toggleCollapsed: toggleSidebarCollapsed } =
    useSidebarPreference();
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  const [createBoard, setCreateBoard] = React.useState<{
    open: boolean;
    projectId: string | null;
    folderId: string | null;
  }>({ open: false, projectId: null, folderId: null });

  // Frameless desktop windows (macOS, Windows, Linux) keep a slim drag band
  // above the content column; the sidebar's first row aligns with the page
  // content at the same height.
  const desktopPlatform = window.masarDesktop?.platform;
  const desktopChrome =
    desktopPlatform === "win32" || desktopPlatform === "linux" || desktopPlatform === "darwin";

  React.useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((open) => !open);
        return;
      }

      if (event.key === "?" && !typing) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  function openCreateBoard(projectId: string | null = null, folderId: string | null = null) {
    setMobileOpen(false);
    setCreateBoard({ open: true, projectId, folderId });
  }

  if (error) {
    return (
      <div className="flex h-dvh flex-col bg-background">
        {desktopChrome && <DesktopDragBand />}
        <div className="grid min-h-0 flex-1 place-items-center px-6">
          <div className="max-w-sm text-center">
            <h1 className="font-display text-xl font-semibold">
              Masar could not open the workspace
            </h1>
            <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{error}</p>
            <Button className="mt-5" onClick={() => void refresh()}>
              Try again
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <aside
        id="workspace-sidebar"
        aria-label="Workspace navigation"
        data-state={sidebarCollapsed ? "collapsed" : "expanded"}
        className={cn(
          "hidden shrink-0 overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] lg:flex",
          sidebarCollapsed ? "w-20" : "w-[264px]",
        )}
      >
        <div className="h-full w-full min-w-0">
          {loading ? (
            <SidebarSkeleton collapsed={sidebarCollapsed} />
          ) : (
            <div className="h-full animate-fade">
              <SidebarContent
                projects={projects}
                folders={folders}
                boards={boards}
                conflictCount={conflictCount}
                user={user}
                collapsed={sidebarCollapsed}
                flushTop={desktopChrome}
                onToggleCollapse={toggleSidebarCollapsed}
                onOpenSearch={() => setSearchOpen(true)}
                onCreateBoard={openCreateBoard}
                onOpenShortcuts={() => setShortcutsOpen(true)}
                onReorderProjects={reorderProjects}
                onMoveBoards={moveBoards}
                onMoveFolder={moveFolder}
                onRefresh={refresh}
              />
            </div>
          )}
        </div>
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>Navigation</SheetTitle>
            <SheetDescription>Workspace navigation and board list</SheetDescription>
          </SheetHeader>
          {loading ? (
            <SidebarSkeleton />
          ) : (
            <div className="h-full animate-fade">
              <SidebarContent
                projects={projects}
                folders={folders}
                boards={boards}
                conflictCount={conflictCount}
                user={user}
                onOpenSearch={() => {
                  setMobileOpen(false);
                  setSearchOpen(true);
                }}
                onCreateBoard={openCreateBoard}
                onOpenShortcuts={() => {
                  setMobileOpen(false);
                  setShortcutsOpen(true);
                }}
                onNavigate={() => setMobileOpen(false)}
                showClose
                onClose={() => setMobileOpen(false)}
                onReorderProjects={reorderProjects}
                onMoveBoards={moveBoards}
                onMoveFolder={moveFolder}
                onRefresh={refresh}
              />
            </div>
          )}
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        {desktopChrome && <DesktopDragBand />}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/70 bg-background/80 px-3 backdrop-blur lg:hidden">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
          >
            <Menu className="size-4.5" />
          </Button>
          <Logo />
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setSearchOpen(true)}
              aria-label="Search"
            >
              <Search className="size-4" />
            </Button>
          </div>
        </header>

        {conflictCount > 0 && (
          <div
            className={cn(
              "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-warning/25 bg-warning/10 px-4 py-2 text-[12px]",
              desktopChrome && "mt-3",
            )}
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-warning">
              <TriangleAlert className="size-3.5" />
              {conflictCount} sync conflict{conflictCount === 1 ? "" : "s"} need your review
            </span>
            <span className="text-muted-foreground">
              Changes made on different devices are waiting for you to choose a version.
            </span>
            <Link to="/conflicts" className="ml-auto font-medium text-primary hover:underline">
              Review conflicts
            </Link>
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-hidden bg-background">
          <div key={location.pathname} className="h-full">
            {children}
          </div>
        </main>
      </div>

      <CommandPalette
        boards={boards}
        folders={folders}
        open={searchOpen}
        onOpenChange={setSearchOpen}
      />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <CreateBoardDialog
        open={createBoard.open}
        projectId={createBoard.projectId}
        folderId={createBoard.folderId}
        onOpenChange={(open) => setCreateBoard((state) => ({ ...state, open }))}
        onCreated={() => void refresh()}
      />
    </div>
  );
}

/**
 * Desktop chrome: a slim drag band along the top of the content column. The
 * native window controls float above its right edge (Windows/Linux buttons,
 * macOS traffic lights sit over the sidebar spacer instead). The sidebar's
 * first row and the page content below the band share the same baseline,
 * sized by `.desktop-drag-band` (taller on macOS for the traffic lights).
 */
function DesktopDragBand() {
  return (
    <div
      aria-hidden="true"
      className="desktop-drag-band w-full shrink-0 select-none bg-background"
      style={
        {
          WebkitAppRegion: "drag",
        } as React.CSSProperties
      }
    />
  );
}

/**
 * Mirrors the real sidebar's structure and spacing so the workspace boot does
 * not shift the shell when project data arrives.
 */
function SidebarSkeleton({ collapsed = false }: { collapsed?: boolean }) {
  if (collapsed) {
    return (
      <div
        className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <span className="sr-only">Loading workspace navigation</span>
        <div className="flex flex-col items-center gap-3 px-2 pt-4 pb-3">
          <Skeleton className="size-8 rounded-[10px]" />
          <div className="flex items-center gap-1">
            <Skeleton className="size-7 rounded-md" />
            <Skeleton className="size-7 rounded-md" />
          </div>
        </div>

        <div className="flex justify-center px-3 pb-3">
          <Skeleton className="size-9 rounded-lg" />
        </div>

        <div className="flex flex-col items-center gap-2 px-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="size-9 rounded-lg" />
          ))}
        </div>

        <div className="mt-5 flex min-h-0 flex-1 flex-col items-center gap-2 px-3">
          <Skeleton className="size-8 rounded-lg" />
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="size-9 rounded-lg" />
          ))}
        </div>

        <div className="mt-auto flex justify-center border-t border-sidebar-border/80 px-2 py-3">
          <Skeleton className="size-9 rounded-full" />
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading workspace navigation</span>
      <div className="flex items-center justify-between px-4 pt-5 pb-4">
        <Logo />
      </div>

      <div className="px-3 pb-3">
        <Skeleton className="h-9 w-full rounded-lg" />
      </div>

      <div className="space-y-1 px-3">
        <Skeleton className="h-8 w-full rounded-lg" />
        <Skeleton className="h-8 w-full rounded-lg" />
      </div>

      <div className="mt-5 flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-5 pb-1.5">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="size-4 rounded" />
        </div>
        <div className="space-y-1.5 px-3 pt-1.5">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton
              key={index}
              className={index === 0 ? "h-7 w-full rounded-lg" : "h-6 w-[88%] rounded-lg"}
            />
          ))}
        </div>
      </div>

      <div className="mt-auto border-t border-sidebar-border/80 px-3 py-3">
        <div className="flex items-center gap-2 px-2 py-1.5">
          <Skeleton className="size-7 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-2.5 w-24" />
            <Skeleton className="h-2 w-32" />
          </div>
          <Skeleton className="size-3.5 rounded" />
        </div>
      </div>
    </div>
  );
}
