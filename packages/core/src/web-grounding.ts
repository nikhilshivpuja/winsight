import type { CollectorResponse, MachineContext, SearchConfig, WebCitation } from '@winsight/shared';
import { scrubText } from './scrubber.js';

export interface RawSearchResult {
  title: string;
  url: string;
  snippet?: string;
}

const OFFICIAL_DOMAINS = [
  'learn.microsoft.com',
  'support.microsoft.com',
  'microsoft.com',
  'nvidia.com',
  'amd.com',
  'intel.com',
  'dell.com',
  'lenovo.com',
  'hp.com',
  'support.hp.com',
  'asus.com',
  'acer.com',
  'msi.com',
];

const TRUSTED_COMMUNITY_DOMAINS = [
  'reddit.com',
  'elevenforum.com',
  'tenforums.com',
  'bleepingcomputer.com',
  'github.com',
  'superuser.com',
  'stackoverflow.com',
  'answers.microsoft.com',
  'techcommunity.microsoft.com',
];

const BLOCKED_SPAM_DOMAINS = [
  'restoro.com',
  'outbyte.com',
  'reimageplus.com',
  'driverbooster.com',
  'drivereasy.com',
  'driverscape.com',
  'dll-files.com',
  'pchelpsoft.com',
  'pcoptimizer.com',
  'auslogics.com',
  'fortect.com',
  'thewindowsclub.com', // frequently pushes bundled fixer downloads
  'windowsreport.com',
  'partitionwizard.com',
  'minitool.com',
];

const INSTALLER_PUSH_PATTERN =
  /\b(download\s+(?:our|this|the)\s+(?:repair|fixer|cleaner|driver\s+updater|pc\s+tune)|one-click\s+(?:fix|repair)|scan\s+your\s+pc\s+now)\b/i;

export function extractDomain(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function matchesDomainList(domain: string, list: string[]): boolean {
  return list.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

export function classifyUrlTrust(
  url: string,
  title = '',
  snippet = '',
): WebCitation['trustTier'] | 'blocked' {
  const domain = extractDomain(url);
  if (!domain) {
    return 'blocked';
  }

  if (matchesDomainList(domain, BLOCKED_SPAM_DOMAINS)) {
    return 'blocked';
  }

  if (matchesDomainList(domain, OFFICIAL_DOMAINS)) {
    return 'official';
  }

  if (INSTALLER_PUSH_PATTERN.test(`${title} ${snippet}`)) {
    return 'blocked';
  }

  if (matchesDomainList(domain, TRUSTED_COMMUNITY_DOMAINS)) {
    return 'trusted_community';
  }

  return 'blocked';
}

export function filterTrustedCitations(results: RawSearchResult[]): WebCitation[] {
  const seenUrls = new Set<string>();
  const citations: WebCitation[] = [];

  for (const item of results) {
    if (!item.url || seenUrls.has(item.url)) {
      continue;
    }
    const trust = classifyUrlTrust(item.url, item.title, item.snippet ?? '');
    if (trust === 'blocked') {
      continue;
    }
    seenUrls.add(item.url);
    citations.push({
      title: item.title || extractDomain(item.url),
      url: item.url,
      domain: extractDomain(item.url),
      trustTier: trust,
      snippet: item.snippet?.slice(0, 320),
    });
  }

  // Official sources first, then trusted community
  return citations.sort((a, b) => {
    if (a.trustTier === b.trustTier) return 0;
    return a.trustTier === 'official' ? -1 : 1;
  });
}

const DEFAULT_SITE_BIAS = '(site:learn.microsoft.com OR site:reddit.com OR site:elevenforum.com)';

/**
 * Returns false (skip Step 1 AI query planner) when logs already contain clear
 * deterministic search hooks such as a faulting .sys driver, KB ID, non-zero
 * BugCheck code, or clean planned Event 1074 restart.
 */
export function needsAiQueryPlanning(scrubbed: CollectorResponse): boolean {
  for (const probe of scrubbed.results) {
    if (probe.probeId === 'restart_events') {
      const unexpected = Number(probe.summary.unexpectedShutdownCount ?? 0);
      const planned = Number(probe.summary.plannedRestartCount ?? 0);
      if (unexpected === 0 && planned > 0) {
        return false;
      }
    }

    for (const ev of probe.events) {
      if (/\b[a-z0-9_-]+\.sys\b/i.test(ev.message)) {
        return false;
      }
      if (/\bKB\d{6,8}\b/i.test(ev.message)) {
        return false;
      }
      const hexMatches = ev.message.match(/0x[0-9a-f]{4,8}/gi) ?? [];
      for (const hex of hexMatches) {
        const parsed = Number.parseInt(hex, 16);
        if (Number.isFinite(parsed) && parsed !== 0) {
          return false;
        }
      }
    }
  }

  return true;
}

/**
 * Scrubs any residual PII, file paths, registry keys, quotes, and redaction
 * placeholders from a candidate web search query and enforces a clean length cap.
 */
export function sanitizeSearchQuery(
  rawQuery: string,
  machineContext: MachineContext = {},
): string {
  if (!rawQuery || typeof rawQuery !== 'string') {
    return '';
  }

  let cleaned = rawQuery
    .replace(/["'`]/g, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, ' ')
    .replace(/[A-Za-z]:\\[^\s]+/g, ' ')
    .replace(/\\\\[^\s\\]+\\[^\s]+/g, ' ')
    .replace(/\bHK(?:LM|CU|CR|U|CC)\\[^\s]+/gi, ' ');

  cleaned = scrubText(cleaned, machineContext);
  cleaned = cleaned
    .replace(/<[A-Z0-9_]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length > 100) {
    const truncated = cleaned.slice(0, 100);
    const lastSpace = truncated.lastIndexOf(' ');
    cleaned = (lastSpace > 40 ? truncated.slice(0, lastSpace) : truncated).trim();
  }

  return cleaned.length >= 3 ? cleaned : '';
}

export function buildDiagnosticSearchQueries(
  question: string,
  scrubbed: CollectorResponse,
): string[] {
  const tokens = new Set<string>();

  for (const probe of scrubbed.results) {
    for (const ev of probe.events.slice(0, 8)) {
      if (ev.eventId && ev.source) {
        tokens.add(`Windows "${ev.source}" "Event ID ${ev.eventId}"`);
      }
      const sysDriver = ev.message.match(/\b([a-z0-9_-]+\.sys)\b/i);
      if (sysDriver) {
        tokens.add(`Windows ${sysDriver[1]} crash BSOD`);
      }
      const bugCheck = ev.message.match(/\b(0x[0-9a-f]{4,8})\b/i);
      if (bugCheck) {
        tokens.add(`Windows bugcheck ${bugCheck[1]}`);
      }
      const kbMatch = ev.message.match(/\b(KB\d{6,8})\b/i);
      if (kbMatch) {
        tokens.add(`Windows ${kbMatch[1]} issue restart OR crash`);
      }
    }
  }

  if (tokens.size === 0) {
    const cleanQ = question
      .replace(/\b(my|laptop|pc|computer|half an hour ago|minutes ago|yesterday)\b/gi, '')
      .trim()
      .slice(0, 80);
    if (cleanQ) {
      tokens.add(`Windows 11 ${cleanQ}`);
    }
  }

  return Array.from(tokens)
    .slice(0, 2)
    .map((q) => `${q} ${DEFAULT_SITE_BIAS}`);
}

async function searchBrave(query: string, apiKey: string): Promise<RawSearchResult[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=6`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
  });
  if (!res.ok) {
    throw new Error(`Brave Search error (${res.status})`);
  }
  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (data.web?.results ?? [])
    .filter((r) => Boolean(r.url))
    .map((r) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      snippet: r.description ?? '',
    }));
}

async function searchExa(query: string, apiKey: string): Promise<RawSearchResult[]> {
  const res = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
    },
    body: JSON.stringify({
      query,
      numResults: 6,
      type: 'auto',
      contents: { highlights: { numSentences: 2 } },
    }),
  });
  if (!res.ok) {
    throw new Error(`Exa Search error (${res.status})`);
  }
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; highlights?: string[]; text?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => Boolean(r.url))
    .map((r) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      snippet: r.highlights?.join(' ') ?? r.text ?? '',
    }));
}

async function searchSerper(query: string, apiKey: string): Promise<RawSearchResult[]> {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({ q: query, num: 6 }),
  });
  if (!res.ok) {
    throw new Error(`Serper Search error (${res.status})`);
  }
  const data = (await res.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string }>;
  };
  return (data.organic ?? [])
    .filter((r) => Boolean(r.link))
    .map((r) => ({
      title: r.title ?? '',
      url: r.link ?? '',
      snippet: r.snippet ?? '',
    }));
}

async function searchTavily(query: string, apiKey: string): Promise<RawSearchResult[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: 6,
      search_depth: 'basic',
      exclude_domains: BLOCKED_SPAM_DOMAINS,
    }),
  });
  if (!res.ok) {
    throw new Error(`Tavily Search error (${res.status})`);
  }
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return (data.results ?? [])
    .filter((r) => Boolean(r.url))
    .map((r) => ({
      title: r.title ?? '',
      url: r.url ?? '',
      snippet: r.content ?? '',
    }));
}

export async function runWebGrounding(
  question: string,
  scrubbed: CollectorResponse,
  config: SearchConfig,
  plannedQueries?: string[],
  machineContext: MachineContext = scrubbed.machineContext,
): Promise<{ citations: WebCitation[]; warnings: string[] }> {
  if (config.provider === 'none' || config.provider === 'openrouter_online') {
    return { citations: [], warnings: [] };
  }

  const apiKey = config.apiKey?.trim();
  if (!apiKey) {
    return {
      citations: [],
      warnings: [`Web search provider "${config.provider}" is selected but has no API key.`],
    };
  }

  const cleanedPlanned = (plannedQueries ?? [])
    .map((q) => sanitizeSearchQuery(q, machineContext))
    .filter(Boolean)
    .slice(0, 4)
    .map((q) => (/\bsite:/i.test(q) ? q : `${q} ${DEFAULT_SITE_BIAS}`));

  const queries =
    cleanedPlanned.length > 0
      ? Array.from(new Set(cleanedPlanned))
      : buildDiagnosticSearchQueries(question, scrubbed);
  const rawResults: RawSearchResult[] = [];
  const warnings: string[] = [];

  for (const query of queries) {
    try {
      let batch: RawSearchResult[] = [];
      if (config.provider === 'brave') batch = await searchBrave(query, apiKey);
      else if (config.provider === 'exa') batch = await searchExa(query, apiKey);
      else if (config.provider === 'serper') batch = await searchSerper(query, apiKey);
      else if (config.provider === 'tavily') batch = await searchTavily(query, apiKey);
      rawResults.push(...batch);
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : 'Web search request failed');
    }
  }

  return {
    citations: filterTrustedCitations(rawResults).slice(0, 6),
    warnings,
  };
}
