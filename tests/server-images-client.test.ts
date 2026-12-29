import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createImageStorageClient } from "@/lib/server/images";
import { PNG_BYTES } from "./helpers/image-fixtures";

interface CapturedRequest {
  url: string;
  init: RequestInit;
}

function installFakeFetch() {
  const calls: CapturedRequest[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ image: { id: "image-1" } }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  });
  return { calls, fetchImpl };
}

function expectedKey(kind: string, bytes: Uint8Array): string {
  return createHash("sha256").update(`kind=${kind}\n`).update(bytes).digest("hex");
}

function idempotencyHeader(init: RequestInit): string | null {
  const headers = init.headers;
  if (!headers || typeof headers !== "object") return null;
  const value = (headers as Record<string, unknown>)["Idempotency-Key"];
  return typeof value === "string" ? value : null;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("premium image upload idempotency", () => {
  it("N6: uploads include the required Idempotency-Key header", async () => {
    const { calls, fetchImpl } = installFakeFetch();
    const client = createImageStorageClient({
      apiUrl: "https://sync.example.test",
      token: "session-token",
      fetchImpl,
    });

    await client.upload({
      bytes: new Uint8Array(PNG_BYTES),
      contentType: "image/png",
      kind: "whiteboard",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://sync.example.test/v1/images");
    expect(calls[0]!.init.method).toBe("POST");
    expect(idempotencyHeader(calls[0]!.init)).toBe(
      expectedKey("whiteboard", new Uint8Array(PNG_BYTES)),
    );
    expect((calls[0]!.init.headers as Record<string, unknown>)["Authorization"]).toBe(
      "Bearer session-token",
    );
  });

  it("N6: the key is stable across retries of identical content", async () => {
    const { calls, fetchImpl } = installFakeFetch();
    const client = createImageStorageClient({
      apiUrl: "https://sync.example.test",
      token: "session-token",
      fetchImpl,
    });

    await client.upload({
      bytes: new Uint8Array(PNG_BYTES),
      contentType: "image/png",
      kind: "note",
    });
    await client.upload({
      bytes: new Uint8Array(PNG_BYTES),
      contentType: "image/png",
      kind: "note",
    });

    expect(calls).toHaveLength(2);
    expect(idempotencyHeader(calls[0]!.init)).toBe(idempotencyHeader(calls[1]!.init));
  });

  it("N6: different content produces a different key", async () => {
    const { calls, fetchImpl } = installFakeFetch();
    const client = createImageStorageClient({
      apiUrl: "https://sync.example.test",
      token: "session-token",
      fetchImpl,
    });

    // A second, valid, distinct PNG (different pixel) so both uploads pass
    // client-side validation while carrying different bytes.
    const otherPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );

    await client.upload({
      bytes: new Uint8Array(PNG_BYTES),
      contentType: "image/png",
      kind: "whiteboard",
    });
    await client.upload({
      bytes: new Uint8Array(otherPng),
      contentType: "image/png",
      kind: "whiteboard",
    });

    expect(calls).toHaveLength(2);
    expect(idempotencyHeader(calls[0]!.init)).not.toBe(idempotencyHeader(calls[1]!.init));
  });

  it("N6: the same bytes under a different kind produce a different key", async () => {
    const { calls, fetchImpl } = installFakeFetch();
    const client = createImageStorageClient({
      apiUrl: "https://sync.example.test",
      token: "session-token",
      fetchImpl,
    });

    await client.upload({
      bytes: new Uint8Array(PNG_BYTES),
      contentType: "image/png",
      kind: "whiteboard",
    });
    await client.upload({
      bytes: new Uint8Array(PNG_BYTES),
      contentType: "image/png",
      kind: "note",
    });

    expect(calls).toHaveLength(2);
    expect(idempotencyHeader(calls[0]!.init)).not.toBe(idempotencyHeader(calls[1]!.init));
  });
});
