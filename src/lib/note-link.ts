/**
 * Only https, http, mailto and tel links are accepted; bare entries become
 * https links. Everything else (`javascript:`, `data:`, `file:`) is rejected.
 */

export type NoteLinkValidation =
  | { ok: true; url: string }
  | { ok: false; message: string };

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

const HOST_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

function looksLikeHost(hostWithPort: string): boolean {
  const portMatch = /^(.*):(\d{1,5})$/.exec(hostWithPort);
  const host = portMatch ? portMatch[1]! : hostWithPort;
  if (host === "localhost") return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  return labels.every((label) => HOST_LABEL_PATTERN.test(label));
}

const TEL_CHARACTERS = /^[0-9+()#*.,-]+$/;

export function validateNoteLinkUrl(input: string): NoteLinkValidation {
  const value = input.trim();
  if (value === "") {
    return { ok: false, message: "Enter a link." };
  }

  // `localhost:3000` and `example.com:8080` parse as a scheme; a colon
  // followed only by a port number means a bare host instead.
  const isBareHostWithPort = /^[^/:]+:\d{1,5}(?:[/?#]|$)/.test(value);
  const schemeMatch = isBareHostWithPort
    ? null
    : /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  if (!schemeMatch) {
    if (/\s/.test(value)) {
      return { ok: false, message: "Links can’t contain spaces." };
    }
    const bare = value.split(/[/?#]/, 1)[0] ?? value;
    if (!looksLikeHost(bare)) {
      return {
        ok: false,
        message: "Enter a complete link, for example example.com.",
      };
    }
    return { ok: true, url: `https://${value}` };
  }

  const scheme = `${schemeMatch[1]!.toLowerCase()}:`;
  if (!ALLOWED_PROTOCOLS.has(scheme)) {
    return {
      ok: false,
      message: "Only https://, http://, mailto: and tel: links are allowed.",
    };
  }

  if (scheme === "http:" || scheme === "https:") {
    if (/\s/.test(value)) {
      return { ok: false, message: "Links can’t contain spaces." };
    }
    const rest = value.slice(scheme.length).replace(/^\/\//, "");
    const host = rest.split(/[/?#]/, 1)[0] ?? "";
    if (host === "" || !looksLikeHost(host)) {
      return {
        ok: false,
        message: "Enter a complete link, for example https://example.com.",
      };
    }
    return { ok: true, url: value };
  }

  if (scheme === "mailto:") {
    if (/\s/.test(value)) {
      return { ok: false, message: "Links can’t contain spaces." };
    }
    const address = value.slice(scheme.length).split("?", 1)[0] ?? "";
    if (address === "" || !address.includes("@")) {
      return { ok: false, message: "Enter a valid email address." };
    }
    return { ok: true, url: value };
  }

  const number = value.slice(scheme.length).replace(/\s/g, "");
  if (number === "" || !TEL_CHARACTERS.test(number) || !/\d/.test(number)) {
    return { ok: false, message: "Enter a valid phone number." };
  }
  return { ok: true, url: `tel:${number}` };
}
