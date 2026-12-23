import { describe, expect, it } from "vitest";

import {
  centerSceneScroll,
  collectSceneImageIds,
  fileIdsWithEmbeddedImages,
  fitSceneZoom,
  imageReference,
  imageReferenceId,
  parseSceneDocument,
  referencedFileIds,
  sameSceneContent,
  sceneContentBounds,
  sceneImageReferences,
  serializeWhiteboardScene,
  withoutViewportAppState,
} from "@/lib/whiteboard-scene";

const EMBEDDED = "data:image/png;base64,cG5nLWJ5dGVz";

function file(dataURL: string, extra: Record<string, unknown> = {}) {
  return { id: "file", mimeType: "image/png", dataURL, ...extra };
}

describe("whiteboard scene image references", () => {
  it("recognises only masar image references", () => {
    expect(imageReferenceId(imageReference("abc"))).toBe("abc");
    expect(imageReferenceId("masar://")).toBeNull();
    expect(imageReferenceId("data:image/png;base64,abc")).toBeNull();
    expect(imageReferenceId(undefined)).toBeNull();
  });

  it("serializes stored files as references and keeps new files embedded", () => {
    const snapshot = {
      elements: [
        { id: "old", type: "image", fileId: "old-file" },
        { id: "new", type: "image", fileId: "new-file" },
      ],
      appState: { collaborators: { a: {} }, scrollX: 2 },
      files: {
        "old-file": file(EMBEDDED),
        "new-file": file(EMBEDDED),
      },
    };

    const serialized = serializeWhiteboardScene(snapshot, new Map([["old-file", "image-1"]]));
    const parsed = JSON.parse(serialized) as {
      appState: Record<string, unknown>;
      files: Record<string, { dataURL: string }>;
    };

    expect(parsed.files["old-file"]?.dataURL).toBe("masar://image-1");
    expect(parsed.files["new-file"]?.dataURL).toBe(EMBEDDED);
    expect(parsed.appState.collaborators).toBeUndefined();
    expect(parsed.appState.scrollX).toBe(2);
  });

  it("drops files that no live element references", () => {
    const snapshot = {
      elements: [
        { id: "kept", type: "image", fileId: "kept" },
        { id: "deleted", type: "image", fileId: "deleted", isDeleted: true },
      ],
      appState: {},
      files: {
        kept: file(EMBEDDED),
        deleted: file(EMBEDDED),
        orphan: file(EMBEDDED),
      },
    };

    const parsed = JSON.parse(serializeWhiteboardScene(snapshot, new Map())) as {
      files: Record<string, unknown>;
    };
    expect(Object.keys(parsed.files)).toEqual(["kept"]);
  });

  it("collects referenced image ids from a stored scene", () => {
    const scene = JSON.stringify({
      elements: [],
      appState: {},
      files: {
        a: file("masar://image-a"),
        b: file(EMBEDDED),
        c: file("masar://image-c"),
        d: file("masar://image-a"),
      },
    });

    expect(collectSceneImageIds(scene)).toEqual(["image-a", "image-c"]);
    expect([...sceneImageReferences(scene)]).toEqual([
      ["a", "image-a"],
      ["c", "image-c"],
      ["d", "image-a"],
    ]);
    expect(collectSceneImageIds("not json")).toEqual([]);
  });

  it("parses only object scenes and object files", () => {
    expect(parseSceneDocument("{}")?.files).toEqual({});
    expect(parseSceneDocument("[]")).toBeNull();
    expect(parseSceneDocument("not json")).toBeNull();
    expect(parseSceneDocument(JSON.stringify({ files: { bad: "string" } }))?.files).toEqual({});
  });

  it("ignores deleted and malformed elements when finding used files", () => {
    expect([
      ...referencedFileIds([
        { fileId: "a" },
        { fileId: "b", isDeleted: true },
        { fileId: 3 },
        null,
      ]),
    ]).toEqual(["a"]);
  });
});

describe("sameSceneContent", () => {
  function scene(files: Record<string, string>, elements: unknown[] = []) {
    return JSON.stringify({
      elements,
      appState: { scrollX: 1 },
      files: Object.fromEntries(
        Object.entries(files).map(([fileId, dataURL]) => [
          fileId,
          { id: fileId, mimeType: "image/png", dataURL, created: 1 },
        ]),
      ),
    });
  }

  const ELEMENTS = [{ id: "el", type: "image", fileId: "a" }];

  it("treats scenes with different image reference ids as the same content", () => {
    expect(
      sameSceneContent(
        scene({ a: "masar://img-1" }, ELEMENTS),
        scene({ a: "masar://img-2" }, ELEMENTS),
      ),
    ).toBe(true);
  });

  it("treats an embedded file and a stored reference as the same content", () => {
    expect(
      sameSceneContent(
        scene({ a: "data:image/png;base64,cG5n" }, ELEMENTS),
        scene({ a: "masar://img-2" }, ELEMENTS),
      ),
    ).toBe(true);
  });

  it("distinguishes scenes with different file sets", () => {
    expect(
      sameSceneContent(
        scene({ a: "masar://img-1" }, ELEMENTS),
        scene({ a: "masar://img-1", b: "masar://img-2" }, ELEMENTS),
      ),
    ).toBe(false);
  });

  it("distinguishes scenes with different elements or app state", () => {
    const base = scene({ a: "masar://img-1" }, ELEMENTS);
    const moved = scene({ a: "masar://img-2" }, [{ id: "el", type: "image", fileId: "a", x: 10 }]);
    expect(sameSceneContent(base, moved)).toBe(false);

    const otherState = JSON.stringify({
      elements: ELEMENTS,
      appState: { scrollX: 2 },
      files: { a: { id: "a", mimeType: "image/png", dataURL: "masar://img-2", created: 1 } },
    });
    expect(sameSceneContent(base, otherState)).toBe(false);
  });

  it("distinguishes scenes with different file metadata", () => {
    const first = scene({ a: "masar://img-1" }, ELEMENTS);
    const second = JSON.stringify({
      elements: ELEMENTS,
      appState: { scrollX: 1 },
      files: { a: { id: "a", mimeType: "image/jpeg", dataURL: "masar://img-2", created: 1 } },
    });
    expect(sameSceneContent(first, second)).toBe(false);
  });

  it("compares malformed scenes by exact string only", () => {
    expect(sameSceneContent("not json", "not json")).toBe(true);
    expect(sameSceneContent("not json", "other")).toBe(false);
    expect(sameSceneContent("{}", '{"elements":"nope"}')).toBe(false);
  });

  it("distinguishes scenes whose files have different ids", () => {
    expect(sameSceneContent(scene({ a: "masar://img-1" }), scene({ b: "masar://img-1" }))).toBe(
      false,
    );
  });
});

describe("fileIdsWithEmbeddedImages", () => {
  it("lists embedded files that have no stored reference yet", () => {
    const raw = JSON.stringify({
      elements: [],
      appState: {},
      files: {
        embedded: file(EMBEDDED),
        uploaded: file(EMBEDDED),
        referenced: file("masar://img-1"),
      },
    });
    expect(fileIdsWithEmbeddedImages(raw, new Map([["uploaded", "img-2"]]))).toEqual(["embedded"]);
    expect(fileIdsWithEmbeddedImages("not json")).toEqual([]);
  });
});

describe("sceneContentBounds", () => {
  it("returns null when no element is visible", () => {
    expect(sceneContentBounds([])).toBeNull();
    expect(sceneContentBounds([null, "text", 3])).toBeNull();
    expect(sceneContentBounds([{ isDeleted: true, type: "rectangle", x: 0, y: 0 }])).toBeNull();
  });

  it("bounds shapes and text by position and size", () => {
    const bounds = sceneContentBounds([
      { id: "a", type: "rectangle", x: 60, y: 140, width: 200, height: 90 },
      { id: "b", type: "text", x: 75, y: 165, width: 170, height: 30 },
    ]);
    expect(bounds).toEqual({ minX: 60, minY: 140, maxX: 260, maxY: 230 });
  });

  it("bounds linear elements by their points, not their origin and size", () => {
    const bounds = sceneContentBounds([
      {
        id: "a",
        type: "arrow",
        x: 440,
        y: 230,
        width: 235,
        height: 180,
        points: [
          [235, 180],
          [0, 0],
        ],
      },
      {
        id: "b",
        type: "arrow",
        x: 260,
        y: 185,
        width: 80,
        height: 0,
        points: [
          [0, 0],
          [80, 0],
        ],
      },
    ]);
    expect(bounds).toEqual({ minX: 260, minY: 185, maxX: 675, maxY: 410 });
  });

  it("falls back to size for linear elements without points", () => {
    const bounds = sceneContentBounds([
      { id: "a", type: "arrow", x: 10, y: 20, width: 30, height: 40 },
    ]);
    expect(bounds).toEqual({ minX: 10, minY: 20, maxX: 40, maxY: 60 });
  });

  it("bounds rotated shapes by their rotated corners", () => {
    const bounds = sceneContentBounds([
      { id: "r", type: "rectangle", x: 100, y: 100, width: 100, height: 50, angle: 90 },
    ]);
    expect(bounds).not.toBeNull();
    expect(bounds?.minX).toBeCloseTo(125);
    expect(bounds?.maxX).toBeCloseTo(175);
    expect(bounds?.minY).toBeCloseTo(75);
    expect(bounds?.maxY).toBeCloseTo(175);
  });

  it("matches the sample launch roadmap geometry", () => {
    const bounds = sceneContentBounds([
      { id: "wb-title", type: "text", x: 60, y: 40, width: 420, height: 40 },
      { id: "wb-phase-research", type: "rectangle", x: 60, y: 140, width: 200, height: 90 },
      { id: "wb-phase-launch", type: "rectangle", x: 900, y: 140, width: 200, height: 90 },
      {
        id: "wb-arrow-review-launch",
        type: "arrow",
        x: 895,
        y: 230,
        width: 55,
        height: 180,
        points: [
          [0, 180],
          [55, 0],
        ],
      },
      { id: "wb-sticky", type: "rectangle", x: 60, y: 380, width: 220, height: 130 },
    ]);
    expect(bounds).toEqual({ minX: 60, minY: 40, maxX: 1100, maxY: 510 });
  });
});

describe("centerSceneScroll", () => {
  it("centers the bounds in the viewport", () => {
    expect(
      centerSceneScroll(
        { minX: 60, minY: 40, maxX: 1100, maxY: 510 },
        { width: 760, height: 711 },
        1,
      ),
    ).toEqual({ scrollX: 380 - 580, scrollY: 355.5 - 275 });
  });

  it("scales the offset by the zoom", () => {
    expect(
      centerSceneScroll({ minX: 0, minY: 0, maxX: 100, maxY: 50 }, { width: 400, height: 200 }, 2),
    ).toEqual({ scrollX: 200 / 2 - 50, scrollY: 100 / 2 - 25 });
  });

  it("falls back to zoom 1 for a missing or invalid zoom", () => {
    expect(
      centerSceneScroll({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, { width: 400, height: 400 }, 0),
    ).toEqual({ scrollX: 150, scrollY: 150 });
    expect(
      centerSceneScroll(
        { minX: 0, minY: 0, maxX: 100, maxY: 100 },
        { width: 400, height: 400 },
        Number.NaN,
      ),
    ).toEqual({ scrollX: 150, scrollY: 150 });
  });
});

describe("fitSceneZoom", () => {
  it("zooms out when the content is wider than the viewport", () => {
    expect(
      fitSceneZoom({ minX: 60, minY: 40, maxX: 1100, maxY: 510 }, { width: 760, height: 711 }, 1),
    ).toBeCloseTo(Math.min(760 / 1040, 711 / 470) * 0.9);
  });

  it("zooms out when the content is taller than the viewport", () => {
    expect(
      fitSceneZoom({ minX: 0, minY: 0, maxX: 100, maxY: 2000 }, { width: 760, height: 711 }, 1),
    ).toBeCloseTo((711 / 2000) * 0.9);
  });

  it("keeps the stored zoom when the content already fits", () => {
    expect(
      fitSceneZoom({ minX: 0, minY: 0, maxX: 200, maxY: 100 }, { width: 760, height: 711 }, 0.9),
    ).toBe(0.9);
  });

  it("never zooms in beyond the stored zoom", () => {
    expect(
      fitSceneZoom({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, { width: 760, height: 711 }, 0.9),
    ).toBe(0.9);
  });

  it("keeps the stored zoom for degenerate bounds or viewports", () => {
    expect(
      fitSceneZoom({ minX: 10, minY: 10, maxX: 10, maxY: 10 }, { width: 760, height: 711 }, 0.9),
    ).toBe(0.9);
    expect(
      fitSceneZoom({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, { width: 0, height: 0 }, 0.9),
    ).toBe(0.9);
  });

  it("falls back to zoom 1 for an invalid zoom", () => {
    expect(
      fitSceneZoom({ minX: 0, minY: 0, maxX: 2000, maxY: 100 }, { width: 760, height: 711 }, 0),
    ).toBeCloseTo((760 / 2000) * 0.9);
  });
});

describe("withoutViewportAppState", () => {
  it("strips scroll and zoom but keeps other app state", () => {
    expect(
      withoutViewportAppState({
        scrollX: 120,
        scrollY: -40,
        zoom: { value: 1.5 },
        viewBackgroundColor: "#ffffff",
        theme: "dark",
      }),
    ).toEqual({ viewBackgroundColor: "#ffffff", theme: "dark" });
  });

  it("handles missing app state", () => {
    expect(withoutViewportAppState(undefined)).toEqual({});
    expect(withoutViewportAppState(null)).toEqual({});
  });
});
