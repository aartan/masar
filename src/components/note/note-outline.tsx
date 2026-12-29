import * as React from "react";

import { ListTree } from "lucide-react";
import { type BlockNoteEditor } from "@blocknote/core";
import { useEditorChange } from "@blocknote/react";

import { SpaceSidePanel } from "@/components/shared/space-side-panel";
import { collectNoteHeadings, type NoteHeading } from "@/lib/note-document";
import { cn } from "@/lib/utils";

export function NoteOutline({
  editor,
  open,
  onClose,
}: {
  editor: BlockNoteEditor;
  open: boolean;
  onClose: () => void;
}) {
  const [headings, setHeadings] = React.useState<NoteHeading[]>(() =>
    collectNoteHeadings(JSON.stringify(editor.document)),
  );

  useEditorChange(() => {
    setHeadings(collectNoteHeadings(JSON.stringify(editor.document)));
  }, editor);

  const jumpToHeading = React.useCallback(
    (id: string) => {
      const target = editor.document.find((entry) => entry.id === id);
      if (!target) return;
      editor.setTextCursorPosition(target, "start");
      editor.focus();
      const element = editor.domElement?.querySelector(`[data-id="${CSS.escape(id)}"]`);
      element?.scrollIntoView({ block: "start", behavior: "smooth" });
    },
    [editor],
  );

  return (
    <SpaceSidePanel
      title="Outline"
      icon={<ListTree />}
      ariaLabel="Note outline"
      closeLabel="Close outline"
      open={open}
      onClose={onClose}
    >
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-1.5">
        {headings.length === 0 ? (
          <p className="px-2.5 py-3 text-[12px] leading-relaxed text-muted-foreground">
            No headings yet. Headings you add appear here for quick navigation.
          </p>
        ) : (
          <ul className="space-y-0.5">
            {headings.map((heading) => (
              <li key={heading.id}>
                <button
                  type="button"
                  className={cn(
                    "w-full truncate rounded-lg px-2.5 py-1.5 text-left text-[12.5px] leading-snug text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
                    heading.level === 2 && "pl-6",
                    heading.level >= 3 && "pl-9",
                    heading.level === 1 && "font-medium text-foreground",
                  )}
                  onClick={() => jumpToHeading(heading.id)}
                >
                  {heading.text || "Untitled heading"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SpaceSidePanel>
  );
}
