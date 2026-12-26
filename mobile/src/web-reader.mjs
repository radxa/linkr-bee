const MAX_BYTES = 512 * 1024;
const PAGE_CACHE_TTL_MS = 60_000;
const PAGE_CACHE_MAX = 6;
const fetchCaches = new WeakMap();

function getPageCache(fetchImpl) {
  if (!fetchImpl || (typeof fetchImpl !== "function" && typeof fetchImpl !== "object")) return null;
  let cache = fetchCaches.get(fetchImpl);
  if (!cache) {
    cache = new Map();
    fetchCaches.set(fetchImpl, cache);
  }
  return cache;
}

function webUrl(value, base) {
  const url = new URL(value, base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Use an HTTP(S) URL without embedded credentials.");
  }
  return url.href;
}

function extractMarkdownLinks(source, url) {
  const links = [];
  const seen = new Set();
  const add = (text, href) => {
    if (links.length >= 40) return;
    try {
      const resolved = webUrl(href, url);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        links.push({ text: String(text || "").trim().slice(0, 120), url: resolved });
      }
    } catch { /* ignore invalid links */ }
  };
  const rawMatch = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\//.exec(url);
  const repoRoot = rawMatch ? `https://raw.githubusercontent.com/${rawMatch[1]}/${rawMatch[2]}/${rawMatch[3]}/` : null;
  if (repoRoot) {
    for (const match of source.matchAll(/^\s*(?:source_of_truth|imports_resolve_to)\s*:\s*(.+)$/gm)) {
      const value = match[1].trim().replace(/^["'\[]+|["'\]]+$/g, "");
      for (const token of value.split(/[\s,]+/).filter(Boolean)) {
        const clean = token.replace(/^["']+|["']+$/g, "");
        if (/^(?:docs|i18n)\/[^\s?#]+$/.test(clean) && !clean.includes("..")) add(clean, repoRoot + clean);
      }
    }
    for (const match of source.matchAll(/^\s*-\s*["']?((?:docs|i18n)\/[^"'\s?#]+)["']?/gm)) {
      if (!match[1].includes("..")) add(match[1], repoRoot + match[1]);
    }
  }
  for (const match of source.matchAll(/\bimport\s+[^;\n]+?\s+from\s+["']([^"'\s?#]+\.mdx?)["']/g)) {
    const raw = match[1];
    if (raw.startsWith("@site/") && repoRoot) add(raw, repoRoot + raw.slice("@site/".length));
    else if (raw.startsWith("./") || raw.startsWith("../")) add(raw, raw);
  }
  for (const match of source.matchAll(/\[([^\]]{1,120})\]\(([^)\s]+)\)/g)) {
    add(match[1], match[2]);
    if (links.length >= 40) break;
  }
  return links;
}

function extractNodeText(root) {
  const chunks = [];
  const visit = (node, inPre = false) => {
    if (!node) return;
    if (node.nodeType === 3) {
      const raw = node.nodeValue || "";
      chunks.push(inPre ? raw : raw.replace(/[\t ]+/g, " "));
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    const nextPre = inPre || tag === "pre";
    for (const child of node.childNodes) visit(child, nextPre);
    if (tag === "td" || tag === "th") chunks.push(" | ");
    else if (["br", "p", "div", "li", "pre", "h1", "h2", "h3", "h4", "tr", "section"].includes(tag)) chunks.push("\n");
  };
  visit(root, false);
  return chunks.join("");
}

export function extractWebPage(source, url, contentType) {
  const type = String(contentType || "").toLowerCase();
  if (!type.includes("html")) {
    return { title: "", text: source, links: extractMarkdownLinks(source, url) };
  }
  const doc = new DOMParser().parseFromString(source, "text/html");
  doc.querySelectorAll("script,style,noscript,iframe,template,svg,nav,aside,footer").forEach(node => node.remove());
  const links = [];
  const seen = new Set();
  const primary = doc.querySelector("main,article") || doc.body;
  // Large documentation menus must not consume the link budget before the
  // page's own references and next chapter are reached.
  for (const anchor of [...primary.querySelectorAll("a[href]"), ...doc.querySelectorAll("a[href]")]) {
    try {
      const href = webUrl(anchor.getAttribute("href"), url);
      if (!seen.has(href)) {
        links.push({ text: anchor.textContent.trim().slice(0, 120), url: href });
        seen.add(href);
      }
    } catch { /* Ignore non-web links. */ }
    if (links.length >= 40) break;
  }
  return { title: doc.title, text: extractNodeText(primary), links };
}

export async function readWebPage({ url, offset = 0, limit = 16000, find, signal, fetchImpl = fetch, extract = extractWebPage }) {
  url = webUrl(url);
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 16000 ||
      (find !== undefined && (typeof find !== 'string' || !find.trim() || find.length > 200))) {
    throw new Error('Invalid page offset, limit or search text.');
  }
  const cache = getPageCache(fetchImpl);
  const cached = cache?.get(url);
  let loaded;
  if (cached && Date.now() - cached.time < PAGE_CACHE_TTL_MS && extract === extractWebPage) {
    loaded = cached;
  } else {
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("Web read timed out after 15 seconds.")), 15000);
    timer.unref?.();
    let reader;
    try {
      const response = await fetchImpl(url, { signal: controller.signal, credentials: "omit",
        referrerPolicy: "no-referrer", headers: { Accept: "text/html,text/plain,application/json,application/xml" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (!/^(text\/|application\/(json|xml|xhtml\+xml))/.test(contentType)) {
        throw new Error("This URL is not a text page. Use the download tool for the destination chosen by the user.");
      }
      if (Number(response.headers.get("content-length")) > MAX_BYTES) {
        throw new Error("Page exceeds the 512 KiB reading limit. Use a smaller document or the target shell.");
      }
      if (!response.body) {
        throw new Error("The page response has no body.");
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let source = "", bytes = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BYTES) throw new Error("Page exceeds the 512 KiB reading limit. Use a smaller document or the target shell.");
        source += decoder.decode(value, { stream: true });
      }
      source += decoder.decode();
      const finalUrl = webUrl(response.url || url);
      const page = extract(source, finalUrl, contentType);
      // Raw Markdown/MDX and config examples need their original indentation.
      const text = contentType.includes("html")
        ? page.text.replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, "\n\n").trim() : page.text;
      loaded = { url: finalUrl, title: page.title, text, links: page.links,
        fetchedAt: new Date().toISOString(), time: Date.now() };
      if (cache && extract === extractWebPage) {
        cache.set(url, loaded);
        if (cache.size > PAGE_CACHE_MAX) cache.delete(cache.keys().next().value);
      }
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      const hint = error instanceof TypeError
        ? " Browser CORS or network policy may block access. If a target shell is available, consider curl/wget under the current execution mode."
        : "";
      const detail = String(error.message || error).replace(/\.$/, "");
      throw new Error(`Unable to read ${url}: ${detail}.${hint}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      await reader?.cancel().catch(() => {});
    }
  }
  const { text } = loaded;
  const matchIndex = find === undefined ? null : text.toLowerCase().indexOf(find.toLowerCase(), offset);
  const start = Math.min(text.length, find === undefined ? offset : matchIndex < 0 ? text.length : Math.max(offset, matchIndex - 200));
  const nextOffset = Math.min(text.length, start + limit);
  return { url: loaded.url, title: loaded.title, text: text.slice(start, nextOffset), links: loaded.links,
    offset: start, nextOffset, totalCharacters: text.length, hasMore: nextOffset < text.length,
    matchIndex, matchFound: find === undefined ? null : matchIndex >= 0,
    fetchedAt: loaded.fetchedAt,
    truncated: start > 0 || nextOffset < text.length, untrusted: true };
}
