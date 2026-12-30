// Kleiner, toleranter XML-Leser (kein DOMParser: läuft auch in Tests und Workern).
// Namensräume werden abgestreift, Namen klein geschrieben, kaputte Enden verziehen.

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? all;
    const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

export const escapeXml = (s: string): string =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const local = (n: string) => n.slice(n.indexOf(":") + 1).toLowerCase();

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    out[local(m[1])] = decodeEntities(m[2] ?? m[3] ?? "");
  return out;
}

export function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) break;
    if (lt > i) {
      const t = src.slice(i, lt).trim();
      if (t) top.text += decodeEntities(t);
    }
    if (src.startsWith("<!--", lt)) {
      const e = src.indexOf("-->", lt + 4);
      i = e < 0 ? src.length : e + 3;
    } else if (src.startsWith("<![CDATA[", lt)) {
      const e = src.indexOf("]]>", lt + 9);
      top.text += src.slice(lt + 9, e < 0 ? src.length : e);
      i = e < 0 ? src.length : e + 3;
    } else {
      // Tag-Ende suchen, ">" in Anführungszeichen überspringen.
      let j = lt + 1;
      let q = "";
      for (; j < src.length; j++) {
        const c = src[j];
        if (q) {
          if (c === q) q = "";
        } else if (c === '"' || c === "'") q = c;
        else if (c === ">") break;
      }
      const body = src.slice(lt + 1, j);
      i = j + 1;
      if (body[0] === "?" || body[0] === "!") continue;
      if (body[0] === "/") {
        const name = local(body.slice(1).trim());
        let k = stack.length - 1;
        while (k > 0 && stack[k].name !== name) k--;
        if (k > 0) stack.length = k;
        continue;
      }
      const selfClose = body.endsWith("/");
      const m = /^([\w:.-]+)/.exec(body);
      if (!m) continue;
      const node: XmlNode = {
        name: local(m[1]),
        attrs: parseAttrs(body.slice(m[1].length)),
        children: [],
        text: "",
      };
      top.children.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  return root;
}

export const child = (n: XmlNode, name: string) => n.children.find((c) => c.name === name);
export const childText = (n: XmlNode, name: string): string | null => child(n, name)?.text ?? null;

/** Alle Nachfahren mit diesem Namen, in Dokumentreihenfolge. */
export function descendants(n: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of n.children) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}
