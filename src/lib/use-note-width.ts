import * as React from "react";

/**
 * Per-device preference (local storage) that only sets the editor column's
 * maximum width; it never touches document content.
 */

export type NoteWidth = "narrow" | "standard" | "wide";

export const NOTE_WIDTH_CLASSES: Record<NoteWidth, string> = {
  narrow: "max-w-[640px]",
  standard: "max-w-[800px]",
  wide: "max-w-[1040px]",
};

const NOTE_WIDTH_STORAGE_KEY = "masar:note-width";

function readNoteWidth(): NoteWidth {
  try {
    const stored = window.localStorage.getItem(NOTE_WIDTH_STORAGE_KEY);
    if (stored === "narrow" || stored === "standard" || stored === "wide") {
      return stored;
    }
  } catch {
    // Keep the default width when local storage is unavailable.
  }
  return "standard";
}

export function useNoteWidth(): [NoteWidth, (width: NoteWidth) => void] {
  const [noteWidth, setNoteWidth] = React.useState<NoteWidth>(readNoteWidth);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(NOTE_WIDTH_STORAGE_KEY, noteWidth);
    } catch {
      // The current selection still applies for this session.
    }
  }, [noteWidth]);

  return [noteWidth, setNoteWidth];
}
