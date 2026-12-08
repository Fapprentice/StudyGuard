// StudyGuard 4.0 · 外部信号预批准源核验与自动抓取器
// 仅允许公开 HTTPS 来源（拦截内网/回环地址），支持 GitHub Releases API 与 RSS/Atom 公告源。
// 抓取结果严格视为不可信数据：仅提取结构化标题、链接、时间与纯文本摘要。

const ALLOWED_KINDS = ['github_release', 'https_feed'];

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
    return true;
  }
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe80:/i.test(host)) {
    return true;
  }
  return false;
}

function assertPublicHttpsUrl(rawUrl, fieldName = 'url') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new TypeError(`${fieldName} must be a non-empty HTTPS URL`);
  }
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new TypeError(`${fieldName} must be a public HTTPS URL without credentials`);
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    throw new TypeError(`${fieldName} cannot target localhost or private network hosts`);
  }
  return parsed;
}

function cleanPlainText(text, maxLen = 500) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isoDateOnly(raw) {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export function validateSignalSource(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('signal source must be an object');
  }
  const kind = input.kind;
  if (!ALLOWED_KINDS.includes(kind)) {
    throw new TypeError(`signal source kind must be one of ${ALLOWED_KINDS.join(', ')}`);
  }
  if (typeof input.label !== 'string' || !input.label.trim()) {
    throw new TypeError('signal source label is required');
  }
  const cadenceDays = input.cadenceDays === undefined || input.cadenceDays === '' ? 7 : Number(input.cadenceDays);
  if (!Number.isInteger(cadenceDays) || cadenceDays < 1 || cadenceDays > 90) {
    throw new RangeError('cadenceDays must be an integer from 1 to 90');
  }

  const parsed = assertPublicHttpsUrl(input.url, 'signal source url');
  let normalizedUrl = parsed.toString();

  if (kind === 'github_release') {
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com') {
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length < 2) {
        throw new TypeError('github_release url must include owner/repo');
      }
      const owner = segments[0];
      const repo = segments[1].replace(/\.git$/i, '');
      if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
        throw new TypeError('invalid GitHub owner or repository name');
      }
      normalizedUrl = `https://api.github.com/repos/${owner}/${repo}/releases?per_page=3`;
    } else if (host === 'api.github.com') {
      if (!/^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases(\/latest)?\/?$/.test(parsed.pathname)) {
        throw new TypeError('api.github.com url must point to /repos/:owner/:repo/releases');
      }
    } else {
      throw new TypeError('github_release url must be on github.com or api.github.com');
    }
  }

  return {
    kind,
    label: input.label.trim().slice(0, 100),
    url: normalizedUrl,
    jurisdiction: String(input.jurisdiction || '全球').trim().slice(0, 80) || '全球',
    cadenceDays,
  };
}

export function parseGitHubReleasePayload(payload, source) {
  const list = Array.isArray(payload) ? payload : (payload && typeof payload === 'object' ? [payload] : null);
  if (!list) throw new TypeError('GitHub release payload must be an object or array');
  const signals = [];
  for (const rel of list) {
    if (!rel || typeof rel !== 'object' || rel.draft) continue;
    const htmlUrl = typeof rel.html_url === 'string' ? rel.html_url : '';
    if (!htmlUrl) continue;
    const verifiedUrl = assertPublicHttpsUrl(htmlUrl, 'release html_url').toString();
    const tag = String(rel.tag_name || '').trim();
    const name = String(rel.name || tag || 'Release').trim();
    const publishedAt = isoDateOnly(rel.published_at || rel.created_at);
    const isPrerelease = Boolean(rel.prerelease);
    const bodyText = cleanPlainText(rel.body || '', 600);
    signals.push({
      title: `${source.label} ${name}${tag && !name.includes(tag) ? ` (${tag})` : ''}`.slice(0, 180),
      source: source.label,
      url: verifiedUrl,
      jurisdiction: source.jurisdiction || '全球',
      status: isPrerelease ? 'proposed' : 'effective',
      publishedAt,
      effectiveAt: isPrerelease ? '' : publishedAt,
      summary: bodyText || `${source.label} 发布版本 ${tag || name}${isPrerelease ? '（预发布，仅作可选实验）' : '（正式发布）'}`,
    });
    if (signals.length >= 3) break;
  }
  return signals;
}

function extractTag(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = block.match(re);
  return match ? match[1] : '';
}

function extractAtomLink(block) {
  const attrMatch = block.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/i);
  if (attrMatch) return attrMatch[1];
  return cleanPlainText(extractTag(block, 'link'), 500);
}

export function parseFeedXml(xmlText, source) {
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    throw new TypeError('feed XML must be non-empty text');
  }
  const itemMatches = [...xmlText.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  const entryMatches = itemMatches.length ? itemMatches : [...xmlText.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)];
  if (!entryMatches.length) {
    throw new SyntaxError('feed XML contains no <item> or <entry> records');
  }
  const signals = [];
  for (const match of entryMatches) {
    const block = match[1];
    const title = cleanPlainText(extractTag(block, 'title'), 180);
    const rawLink = extractAtomLink(block).trim();
    if (!title || !rawLink) continue;
    const verifiedUrl = assertPublicHttpsUrl(rawLink, 'feed entry link').toString();
    const publishedAt = isoDateOnly(
      cleanPlainText(extractTag(block, 'pubDate') || extractTag(block, 'published') || extractTag(block, 'updated'), 60),
    );
    const summary = cleanPlainText(
      extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content'),
      600,
    );
    signals.push({
      title,
      source: source.label,
      url: verifiedUrl,
      jurisdiction: source.jurisdiction || '全球',
      status: 'published',
      publishedAt,
      effectiveAt: '',
      summary: summary || `${source.label} 更新公告`,
    });
    if (signals.length >= 3) break;
  }
  if (!signals.length) {
    throw new SyntaxError('feed XML did not contain any valid public HTTPS entries');
  }
  return signals;
}

export async function fetchSignalSource(source, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const validated = validateSignalSource(source);
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
    throw new RangeError('timeoutMs must be an integer between 100 and 60000');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = validated.kind === 'github_release'
      ? { Accept: 'application/vnd.github+json', 'User-Agent': 'StudyGuard/4.0' }
      : { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml', 'User-Agent': 'StudyGuard/4.0' };
    const response = await fetchImpl(validated.url, { method: 'GET', headers, signal: controller.signal });
    if (!response || !response.ok) {
      throw new Error(`HTTP ${response ? response.status : 'NO_RESPONSE'} fetching ${validated.label}`);
    }
    const checkedAt = new Date().toISOString();
    if (validated.kind === 'github_release') {
      const payload = await response.json();
      const signals = parseGitHubReleasePayload(payload, validated);
      return { ok: true, checkedAt, signals };
    }
    const xmlText = await response.text();
    const signals = parseFeedXml(xmlText, validated);
    return { ok: true, checkedAt, signals };
  } finally {
    clearTimeout(timer);
  }
}
