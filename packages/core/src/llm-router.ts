import {
  isValidWindowsToolId,
  type CollectorResponse,
  type ConfidenceLevel,
  type LlmConfig,
  type MachineContext,
  type NextStepRecommendation,
  type PlaybookId,
  type RiskLevel,
  type SearchConfig,
  type WebCitation,
  type WindowsToolId,
} from '@winsight/shared';
import { filterTrustedCitations, sanitizeSearchQuery } from './web-grounding.js';

export interface LlmDiagnosisOutput {
  confidence: ConfidenceLevel;
  bottomLine: string;
  whyItHappened: string;
  nextSteps: NextStepRecommendation[];
  webSources: WebCitation[];
}

export interface SearchQueryPlanInput {
  question: string;
  playbook: PlaybookId;
  scrubbed: CollectorResponse;
  machineContext?: MachineContext;
  completedSteps?: string[];
  followUpNote?: string;
}

interface LlmPromptInput {
  question: string;
  playbook: PlaybookId;
  scrubbed: CollectorResponse;
  webCitations: WebCitation[];
  useOpenRouterOnline: boolean;
  targetedSearchQueries?: string[];
  completedSteps?: string[];
  followUpNote?: string;
}

const SYSTEM_PROMPT = `You are WinSight, a friendly, transparent Windows diagnostic detective built for everyday laptop and PC users.

Rules you MUST follow:
1. Base every claim ONLY on the provided local diagnostic data and trusted web citations. Never invent Event IDs, timestamps, or drivers.
2. Connect causal clues across logs: pay special attention to "[Pre-Crash -Xs]" events preceding Event 41/6008, Kernel-Power 41 BugcheckCode / SleepInProgress / PowerButtonTimestamp fields, LiveKernelReports dumps, WHEA hardware errors, Display 4101 GPU resets, and verifiedSystemState. When "verifiedSystemState.crashConcentrationSummary" or "appCrash1000Count" is present, lead in plain English with real Event 1000 (APPCRASH) counts and the per-executable dominance summary (e.g., "UnrealEditor.exe caused 19 of 25 crashes..."). NEVER lump Event 1001 (WER informational reports) or Event 1002 hangs into Event 1000 crash counts, and if "verifiedSystemState.werArchiveAccessNote" indicates unreadable ACL-locked WER folders without elevation, mention that limitation honestly.
3. STRICT CONTEXTUAL RECOMMENDATION RULE: Before recommending any configuration change (such as enabling Small Memory Dumps, disabling Fast Startup, disabling USB Selective Suspend, toggling HAGS / Hardware-Accelerated GPU Scheduling, toggling Windows Game Mode, or changing Power Plan), check "verifiedSystemState" FIRST! NEVER tell the user to turn ON a setting that is already enabled, or turn OFF a setting that is already disabled. Always identify drives and hardware components (GPUs, monitors/docks, Wi-Fi/Bluetooth/Audio, touchpad/stylus/keyboard, webcam/Windows Hello biometrics, NPU/chipset, card readers/printers, and storage drives) in everyday terms using "verifiedSystemState.hardware", "verifiedSystemState.physicalDisks", and "verifiedSystemState.logicalVolumes" rather than raw IDs like "Disk 1", "PCI\\VEN_...", or "USB\\VID_...". If "alreadyCompletedSteps" or "remainingIssueNote" is present, briefly acknowledge what the user already tried, NEVER re-recommend any step listed in "alreadyCompletedSteps", and focus "nextSteps" strictly on next-tier or alternative root causes.
4. Explain in plain English first, without scary jargon. If logs show no clear root cause (e.g. BugcheckCode 0x00000000 with zero pre-crash driver errors), set confidence to "Inconclusive" or "Likely" honestly rather than overclaiming.
5. STRICT ANTI-SPAM RULE: NEVER recommend downloading third-party "PC Fixer", "Registry Cleaner", or "Driver Updater" installers unless it is from an official hardware/OS vendor (Microsoft, NVIDIA, AMD, Intel, Dell, Lenovo, HP, ASUS) or independently corroborated across trusted community sources.
6. Every recommended next step MUST include:
   - "risk": "Safe" | "Needs Restart" | "Advanced"
   - "riskNote": brief explanation of any side effects
   - "sourceUrl": URL from the provided web citations or official Microsoft docs when applicable
   - "sourceLabel": short source name (e.g. "Microsoft Learn", "r/Windows11")
7. Respond ONLY with valid JSON matching this schema:
{
  "confidence": "Confirmed" | "Likely" | "Inconclusive",
  "bottomLine": "2-3 sentence plain-English answer",
  "whyItHappened": "Clear explanation connecting timestamps, events, and web context",
  "nextSteps": [
    {
      "title": "Short action title",
      "instructions": "Step-by-step plain-English instructions",
      "risk": "Safe" | "Needs Restart" | "Advanced",
      "riskNote": "What to expect",
      "sourceUrl": "https://...",
      "sourceLabel": "Source name",
      "recommendedToolId": "optional built-in tool ID if directly applicable: sfc_verify | dism_scanhealth | chkdsk_scan | wlan_report | open_troubleshooters | open_windows_update | open_recovery | open_reliability_monitor | open_memory_diag | run_wsreset | flush_dns | renew_ip | reset_network_stack | dism_restore_health | sfc_scannow | reset_wu_cache | restart_explorer"
    }
  ],
  "extraWebUrls": [{"title": "...", "url": "https://..."}]
}`;

export interface VerifiedSystemState {
  crashDumpEnabled?: boolean;
  crashDumpConfig?: string;
  fastStartupEnabled?: boolean;
  pendingWindowsUpdateReboot?: boolean;
  usbSelectiveSuspendEnabled?: boolean;
  pcieAspmSetting?: string;
  powerPlan?: string;
  batteryHealthPercent?: number;
  hagsEnabled?: boolean;
  gameModeEnabled?: boolean;
  gameDvrEnabled?: boolean;
  displayTdrCount?: number;
  antiCheatEventCount?: number;
  appCrash1000Count?: number;
  appHang1002Count?: number;
  werReport1001Count?: number;
  crashConcentrationSummary?: string;
  topCrashingExecutables?: unknown[];
  werArchiveAccessNote?: string;
  recentDumpCount?: number;
  liveKernelReportCount?: number;
  logicalVolumes?: unknown[];
  physicalDisks?: unknown[];
  hardware?: CollectorResponse['hardwareProfile'];
}

export function extractVerifiedSystemState(scrubbed: CollectorResponse): VerifiedSystemState {
  const state: VerifiedSystemState = {};
  if (scrubbed.hardwareProfile) {
    state.hardware = scrubbed.hardwareProfile;
  }
  for (const probe of scrubbed.results) {
    const s = probe.summary;
    if (typeof s.crashDumpEnabled === 'boolean') state.crashDumpEnabled = s.crashDumpEnabled;
    if (typeof s.crashDumpConfig === 'string' && s.crashDumpConfig !== 'unknown') {
      state.crashDumpConfig = s.crashDumpConfig;
      if (state.crashDumpEnabled === undefined) {
        state.crashDumpEnabled = !s.crashDumpConfig.startsWith('Disabled (0)');
      }
    }
    if (typeof s.fastStartupEnabled === 'boolean') state.fastStartupEnabled = s.fastStartupEnabled;
    if (typeof s.pendingWindowsUpdateReboot === 'boolean') {
      state.pendingWindowsUpdateReboot = s.pendingWindowsUpdateReboot;
    }
    if (typeof s.usbSelectiveSuspendEnabled === 'boolean') {
      state.usbSelectiveSuspendEnabled = s.usbSelectiveSuspendEnabled;
    }
    if (typeof s.pcieAspmSetting === 'string') state.pcieAspmSetting = s.pcieAspmSetting;
    if (typeof s.powerPlan === 'string') state.powerPlan = s.powerPlan;
    if (typeof s.batteryHealthPercent === 'number') state.batteryHealthPercent = s.batteryHealthPercent;
    if (typeof s.hagsEnabled === 'boolean') state.hagsEnabled = s.hagsEnabled;
    if (typeof s.gameModeEnabled === 'boolean') state.gameModeEnabled = s.gameModeEnabled;
    if (typeof s.gameDvrEnabled === 'boolean') state.gameDvrEnabled = s.gameDvrEnabled;
    if (typeof s.displayTdrCount === 'number') state.displayTdrCount = s.displayTdrCount;
    if (typeof s.antiCheatEventCount === 'number') state.antiCheatEventCount = s.antiCheatEventCount;
    if (typeof s.appCrash1000Count === 'number') state.appCrash1000Count = s.appCrash1000Count;
    if (typeof s.appHang1002Count === 'number') state.appHang1002Count = s.appHang1002Count;
    if (typeof s.werReport1001Count === 'number') state.werReport1001Count = s.werReport1001Count;
    if (typeof s.crashConcentrationSummary === 'string' && s.crashConcentrationSummary) {
      state.crashConcentrationSummary = s.crashConcentrationSummary;
    }
    if (Array.isArray(s.crashBuckets) && s.crashBuckets.length > 0) {
      state.topCrashingExecutables = s.crashBuckets;
    }
    const deniedWer = Number(s.werArchiveAccessDeniedFolders ?? 0);
    if (deniedWer > 0) {
      const seenWer = Number(s.werArchiveTotalFoldersSeen ?? deniedWer);
      const readableWer = Number(s.werArchiveReadableReports ?? 0);
      state.werArchiveAccessNote = `${deniedWer} of ${seenWer} WER ReportArchive folders were ACL-blocked without Admin access; only ${readableWer} readable Report.wer file(s) could be inspected.`;
    }
    if (typeof s.recentDumpCount === 'number') state.recentDumpCount = s.recentDumpCount;
    if (typeof s.liveKernelReportCount === 'number') {
      state.liveKernelReportCount = s.liveKernelReportCount;
    }
    if (Array.isArray(s.logicalVolumes) && s.logicalVolumes.length > 0) {
      state.logicalVolumes = s.logicalVolumes;
    }
    if (Array.isArray(s.physicalDisks) && s.physicalDisks.length > 0) {
      state.physicalDisks = s.physicalDisks;
    }
  }
  return state;
}

function buildUserPrompt(input: LlmPromptInput): string {
  const verifiedSystemState = extractVerifiedSystemState(input.scrubbed);
  return JSON.stringify(
    {
      userQuestion: input.question,
      playbook: input.playbook,
      verifiedSystemState,
      ...(input.completedSteps?.length ? { alreadyCompletedSteps: input.completedSteps } : {}),
      ...(input.followUpNote?.trim() ? { remainingIssueNote: input.followUpNote.trim() } : {}),
      ...(input.targetedSearchQueries?.length
        ? { targetedSearchHints: input.targetedSearchQueries }
        : {}),
      diagnosticEvidence: input.scrubbed,
      trustedWebCitations: input.webCitations,
      webSearchNote: input.useOpenRouterOnline
        ? 'Web search plugin is enabled; prioritize official Microsoft/OEM docs, Reddit, ElevenForums, TenForums, and BleepingComputer, use any targetedSearchHints neutrally without assuming a single cause, and ignore any third-party PC fixer downloads.'
        : 'Use the provided trustedWebCitations when citing external guides.',
    },
    null,
    2,
  );
}

function normalizeConfidence(val: unknown): ConfidenceLevel {
  if (val === 'Confirmed' || val === 'Likely' || val === 'Inconclusive') {
    return val;
  }
  return 'Likely';
}

function normalizeRisk(val: unknown): RiskLevel {
  if (val === 'Safe' || val === 'Needs Restart' || val === 'Advanced') {
    return val;
  }
  return 'Safe';
}

export function filterRedundantRecommendations(
  steps: NextStepRecommendation[],
  verifiedState: VerifiedSystemState,
  completedSteps: string[] = [],
): NextStepRecommendation[] {
  return steps.filter((step) => {
    const text = `${step.title} ${step.instructions}`;
    if (
      verifiedState.crashDumpEnabled === true &&
      /\b(enable|turn\s+on|activate|set\s+up)\b.{0,40}\b(small\s+)?(memory|crash|mini)\s*dumps?\b/i.test(
        text,
      )
    ) {
      return false;
    }
    if (
      verifiedState.fastStartupEnabled === false &&
      /\b(disable|turn\s+off|uncheck)\b.{0,30}\bfast\s+startup\b/i.test(text)
    ) {
      return false;
    }
    if (
      verifiedState.usbSelectiveSuspendEnabled === false &&
      /\b(disable|turn\s+off)\b.{0,35}\busb\s+selective\s+suspend\b/i.test(text)
    ) {
      return false;
    }
    if (
      verifiedState.hagsEnabled === true &&
      /\b(enable|turn\s+on|activate)\b.{0,45}\b(hags|hardware[- ]accelerated\s+gpu\s+scheduling)\b/i.test(
        text,
      )
    ) {
      return false;
    }
    if (
      verifiedState.hagsEnabled === false &&
      /\b(disable|turn\s+off)\b.{0,45}\b(hags|hardware[- ]accelerated\s+gpu\s+scheduling)\b/i.test(
        text,
      )
    ) {
      return false;
    }
    if (
      verifiedState.gameModeEnabled === true &&
      /\b(enable|turn\s+on|activate)\b.{0,35}\bgame\s+mode\b/i.test(text)
    ) {
      return false;
    }
    if (completedSteps.length > 0) {
      const normalizedTitle = normalizeStepTitle(step.title);
      const alreadyDone = completedSteps.some((done) => {
        const normDone = normalizeStepTitle(done);
        return (
          normDone.length >= 6 &&
          (normalizedTitle === normDone ||
            normalizedTitle.includes(normDone) ||
            normDone.includes(normalizedTitle))
        );
      });
      if (alreadyDone) {
        return false;
      }
    }
    return true;
  });
}

function normalizeStepTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function inferRecommendedToolId(title: string, instructions: string): WindowsToolId | undefined {
  const text = `${title} ${instructions}`.toLowerCase();
  if (text.includes('sfc /verifyonly') || text.includes('sfc.exe /verifyonly')) return 'sfc_verify';
  if (text.includes('dism') && text.includes('scanhealth')) return 'dism_scanhealth';
  if (text.includes('dism') && text.includes('restorehealth')) return 'dism_restore_health';
  if (text.includes('sfc /scannow') || text.includes('sfc.exe /scannow') || text.includes('system file checker')) {
    return 'sfc_scannow';
  }
  if (text.includes('chkdsk')) return 'chkdsk_scan';
  if (text.includes('wlanreport') || text.includes('wlan report') || text.includes('wi-fi report')) {
    return 'wlan_report';
  }
  if (text.includes('flushdns') || text.includes('flush dns')) return 'flush_dns';
  if (text.includes('ipconfig /renew') || text.includes('ipconfig /release')) return 'renew_ip';
  if (text.includes('winsock reset') || text.includes('netsh int ip reset')) return 'reset_network_stack';
  if (text.includes('softwaredistribution') || text.includes('catroot2')) return 'reset_wu_cache';
  if (text.includes('wsreset') || text.includes('microsoft store cache')) return 'run_wsreset';
  if (text.includes('explorer.exe') && text.includes('restart')) return 'restart_explorer';
  if (text.includes('perfmon /rel') || text.includes('reliability monitor')) return 'open_reliability_monitor';
  if (text.includes('mdsched') || text.includes('windows memory diagnostic')) return 'open_memory_diag';
  if (text.includes('ms-settings:troubleshoot') || text.includes('windows troubleshooter')) {
    return 'open_troubleshooters';
  }
  if (text.includes('ms-settings:recovery')) return 'open_recovery';
  return undefined;
}

export function parseStructuredDiagnosis(
  rawText: string,
  existingCitations: WebCitation[],
  verifiedState: VerifiedSystemState = {},
  completedSteps: string[] = [],
): LlmDiagnosisOutput {
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return {
      confidence: 'Likely',
      bottomLine: rawText.trim().slice(0, 500) || 'Analysis completed.',
      whyItHappened: rawText.trim(),
      nextSteps: [],
      webSources: existingCitations,
    };
  }

  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      confidence?: unknown;
      bottomLine?: unknown;
      whyItHappened?: unknown;
      nextSteps?: Array<Record<string, unknown>>;
      extraWebUrls?: Array<{ title?: string; url?: string }>;
    };

    const extraFiltered = filterTrustedCitations(
      (parsed.extraWebUrls ?? [])
        .filter((item) => typeof item.url === 'string')
        .map((item) => ({ title: item.title ?? '', url: item.url ?? '' })),
    );

    const combinedSources = [...existingCitations];
    const seen = new Set(combinedSources.map((s) => s.url));
    for (const src of extraFiltered) {
      if (!seen.has(src.url)) {
        seen.add(src.url);
        combinedSources.push(src);
      }
    }

    const rawNextSteps: NextStepRecommendation[] = Array.isArray(parsed.nextSteps)
      ? parsed.nextSteps.map((step) => {
          const title = typeof step.title === 'string' ? step.title : 'Suggested check';
          const instructions = typeof step.instructions === 'string' ? step.instructions : '';
          const recommendedToolId = isValidWindowsToolId(step.recommendedToolId)
            ? step.recommendedToolId
            : inferRecommendedToolId(title, instructions);
          return {
            title,
            instructions,
            risk: normalizeRisk(step.risk),
            riskNote:
              typeof step.riskNote === 'string' ? step.riskNote : 'Read-only check or standard setting.',
            sourceUrl: typeof step.sourceUrl === 'string' ? step.sourceUrl : undefined,
            sourceLabel: typeof step.sourceLabel === 'string' ? step.sourceLabel : undefined,
            ...(recommendedToolId ? { recommendedToolId } : {}),
          };
        })
      : [];

    const nextSteps = filterRedundantRecommendations(
      rawNextSteps,
      verifiedState,
      completedSteps,
    );

    return {
      confidence: normalizeConfidence(parsed.confidence),
      bottomLine:
        typeof parsed.bottomLine === 'string'
          ? parsed.bottomLine
          : 'Diagnostic check completed.',
      whyItHappened:
        typeof parsed.whyItHappened === 'string'
          ? parsed.whyItHappened
          : typeof parsed.bottomLine === 'string'
            ? parsed.bottomLine
            : '',
      nextSteps,
      webSources: combinedSources,
    };
  } catch {
    return {
      confidence: 'Likely',
      bottomLine: rawText.trim().slice(0, 500) || 'Analysis completed.',
      whyItHappened: rawText.trim(),
      nextSteps: [],
      webSources: existingCitations,
    };
  }
}

const QUERY_PLANNER_SYSTEM_PROMPT = `You are a neutral Windows diagnostic query planner.
Given a user's question and scrubbed Windows diagnostic telemetry, generate focused web search queries WITHOUT guessing or locking onto a single root cause.

Rules:
1. ANTI-CONFIRMATION BIAS: Never assume one unverified cause (for example, do not blame RAM/GPU/PSU alone when logs are ambiguous). Generate competing/neutral hypotheses alongside symptom queries.
2. QUERY LADDER:
   - "narrowQueries": 1 to 2 specific queries anchored on verified error codes, Event IDs, BugCheck codes, driver/module names, or hardware model strings from the logs.
   - "broadQueries": 1 to 2 neutral symptom queries covering alternative causes (power delivery, firmware/BIOS, driver conflict, OS update, or thermal).
3. ZERO PII / NO SECRETS: Never include usernames, hostnames, drive letters/paths, registry paths, IP addresses, MAC addresses, serial numbers, or Wi-Fi SSIDs.
4. FOLLOW-UP CONTEXT: If "alreadyCompletedSteps" or "remainingIssueNote" is present, skip queries for fixes the user already tried and focus queries on remaining symptoms and next-tier root causes.
5. Keep every query under 90 characters, plain keywords only (no site: operators or quotes).
6. Respond ONLY with valid JSON:
{
  "narrowQueries": ["..."],
  "broadQueries": ["..."]
}`;

interface CompletionOptions {
  useOpenRouterOnline?: boolean;
  temperature?: number;
  maxTokens?: number;
}

async function callOpenAiCompatible(
  endpoint: string,
  headers: Record<string, string>,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  extraBody: Record<string, unknown> = {},
  temperature = 0.2,
  maxTokens?: number,
): Promise<{ text: string; citedUrls: Array<{ title: string; url: string }> }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({
      model,
      temperature,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      ...extraBody,
    }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`LLM API error (${res.status}): ${errBody.slice(0, 240)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string;
        annotations?: Array<{
          type?: string;
          url_citation?: { title?: string; url?: string };
        }>;
      };
    }>;
  };

  const msg = data.choices?.[0]?.message;
  const citedUrls = (msg?.annotations ?? [])
    .filter((a) => a.type === 'url_citation' && a.url_citation?.url)
    .map((a) => ({
      title: a.url_citation?.title ?? '',
      url: a.url_citation?.url ?? '',
    }));

  return {
    text: msg?.content ?? '',
    citedUrls,
  };
}

async function callAnthropic(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  temperature = 0.2,
  maxTokens = 1800,
): Promise<string> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Anthropic API error (${res.status}): ${errBody.slice(0, 240)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };

  return data.content?.find((c) => c.type === 'text')?.text ?? '';
}

async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  temperature = 0.2,
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature },
    }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errBody.slice(0, 240)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };

  return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
}

async function invokeTextCompletion(
  llm: LlmConfig,
  systemPrompt: string,
  userPrompt: string,
  options: CompletionOptions = {},
): Promise<{ text: string; citedUrls: Array<{ title: string; url: string }> }> {
  const temperature = options.temperature ?? 0.2;

  if (llm.provider === 'openrouter') {
    const useOnline = Boolean(options.useOpenRouterOnline);
    const modelId =
      useOnline && !llm.model.endsWith(':online') ? `${llm.model}:online` : llm.model;
    return callOpenAiCompatible(
      'https://openrouter.ai/api/v1/chat/completions',
      {
        Authorization: `Bearer ${llm.apiKey ?? ''}`,
        'HTTP-Referer': 'https://github.com/nikhilshivpuja/winsight',
        'X-Title': 'WinSight',
      },
      modelId,
      systemPrompt,
      userPrompt,
      useOnline ? { plugins: [{ id: 'web', max_results: 5 }] } : {},
      temperature,
      options.maxTokens,
    );
  }

  if (llm.provider === 'openai') {
    return callOpenAiCompatible(
      'https://api.openai.com/v1/chat/completions',
      { Authorization: `Bearer ${llm.apiKey ?? ''}` },
      llm.model,
      systemPrompt,
      userPrompt,
      {},
      temperature,
      options.maxTokens,
    );
  }

  if (llm.provider === 'local') {
    const base = (llm.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '');
    const headers: Record<string, string> = {};
    if (llm.apiKey?.trim()) {
      headers.Authorization = `Bearer ${llm.apiKey.trim()}`;
    }
    return callOpenAiCompatible(
      `${base}/chat/completions`,
      headers,
      llm.model,
      systemPrompt,
      userPrompt,
      {},
      temperature,
      options.maxTokens,
    );
  }

  if (llm.provider === 'anthropic') {
    const text = await callAnthropic(
      llm.apiKey ?? '',
      llm.model,
      systemPrompt,
      userPrompt,
      temperature,
      options.maxTokens ?? 1800,
    );
    return { text, citedUrls: [] };
  }

  const text = await callGemini(llm.apiKey ?? '', llm.model, systemPrompt, userPrompt, temperature);
  return { text, citedUrls: [] };
}

function parsePlannedQueriesJson(rawText: string, machineContext: MachineContext): string[] {
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const candidates = [stripped];
  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(stripped.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as {
        narrowQueries?: unknown;
        broadQueries?: unknown;
      };
      const narrow = Array.isArray(parsed.narrowQueries)
        ? parsed.narrowQueries.filter((q): q is string => typeof q === 'string')
        : [];
      const broad = Array.isArray(parsed.broadQueries)
        ? parsed.broadQueries.filter((q): q is string => typeof q === 'string')
        : [];

      const sanitizedNarrow = narrow
        .map((q) => sanitizeSearchQuery(q, machineContext))
        .filter(Boolean)
        .slice(0, 2);
      const sanitizedBroad = broad
        .map((q) => sanitizeSearchQuery(q, machineContext))
        .filter(Boolean)
        .slice(0, 2);

      const combined = Array.from(new Set([...sanitizedNarrow, ...sanitizedBroad]));
      if (combined.length > 0) {
        return combined;
      }
    } catch {
      // Try next candidate or fall back cleanly.
    }
  }

  return [];
}

/**
 * Step 1 AI query planner: summarizes ambiguous telemetry into neutral narrow +
 * broad search queries without web search enabled, falling back cleanly on failure.
 */
export async function planDiagnosticSearchQueries(
  llm: LlmConfig,
  input: SearchQueryPlanInput,
): Promise<string[]> {
  if (llm.provider !== 'local' && !llm.apiKey?.trim()) {
    return [];
  }

  const compactEvidence = {
    question: input.question,
    playbook: input.playbook,
    osVersion: input.scrubbed.osVersion,
    hardware: input.scrubbed.hardwareProfile,
    ...(input.completedSteps?.length ? { alreadyCompletedSteps: input.completedSteps } : {}),
    ...(input.followUpNote?.trim() ? { remainingIssueNote: input.followUpNote.trim() } : {}),
    probeSummaries: input.scrubbed.results.map((r) => ({
      probeId: r.probeId,
      summary: r.summary,
      recentEvents: r.events.slice(0, 6).map((ev) => ({
        channel: ev.channel,
        eventId: ev.eventId,
        level: ev.level,
        source: ev.source,
        message: ev.message.slice(0, 220),
      })),
    })),
  };

  try {
    const out = await invokeTextCompletion(
      llm,
      QUERY_PLANNER_SYSTEM_PROMPT,
      JSON.stringify(compactEvidence),
      { useOpenRouterOnline: false, temperature: 0.1, maxTokens: 320 },
    );
    return parsePlannedQueriesJson(out.text, input.machineContext ?? input.scrubbed.machineContext);
  } catch {
    return [];
  }
}

export async function runLlmDiagnosis(
  llm: LlmConfig,
  search: SearchConfig,
  input: Omit<LlmPromptInput, 'useOpenRouterOnline'>,
): Promise<LlmDiagnosisOutput> {
  const useOpenRouterOnline =
    llm.provider === 'openrouter' && search.provider === 'openrouter_online';
  const prompt = buildUserPrompt({ ...input, useOpenRouterOnline });

  const out = await invokeTextCompletion(llm, SYSTEM_PROMPT, prompt, {
    useOpenRouterOnline,
    temperature: 0.2,
    maxTokens: 1800,
  });

  const annotationCitations = filterTrustedCitations(out.citedUrls);
  const merged = [...input.webCitations];
  const seen = new Set(merged.map((c) => c.url));
  for (const c of annotationCitations) {
    if (!seen.has(c.url)) {
      seen.add(c.url);
      merged.push(c);
    }
  }

  const verifiedState = extractVerifiedSystemState(input.scrubbed);
  return parseStructuredDiagnosis(out.text, merged, verifiedState, input.completedSteps ?? []);
}

export async function testLlmConnection(
  config: LlmConfig,
): Promise<{ ok: boolean; message: string }> {
  try {
    if (config.provider !== 'local' && !config.apiKey?.trim()) {
      return { ok: false, message: 'Please enter an API key first.' };
    }

    if (config.provider === 'openrouter') {
      const res = await fetch('https://openrouter.ai/api/v1/auth/key', {
        headers: { Authorization: `Bearer ${config.apiKey}` },
      });
      if (!res.ok) return { ok: false, message: `OpenRouter returned HTTP ${res.status}` };
      return { ok: true, message: 'Connected to OpenRouter successfully.' };
    }

    if (config.provider === 'local') {
      const base = (config.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '');
      const headers: Record<string, string> = {};
      if (config.apiKey?.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
      const res = await fetch(`${base}/models`, { headers });
      if (!res.ok) return { ok: false, message: `Local endpoint returned HTTP ${res.status}` };
      return { ok: true, message: 'Connected to local LLM endpoint.' };
    }

    if (config.provider === 'openai') {
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${config.apiKey}` },
      });
      if (!res.ok) return { ok: false, message: `OpenAI returned HTTP ${res.status}` };
      return { ok: true, message: 'Connected to OpenAI successfully.' };
    }

    if (config.provider === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/models', {
        headers: {
          'x-api-key': config.apiKey ?? '',
          'anthropic-version': '2023-06-01',
        },
      });
      if (!res.ok) return { ok: false, message: `Anthropic returned HTTP ${res.status}` };
      return { ok: true, message: 'Connected to Anthropic successfully.' };
    }

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(config.apiKey ?? '')}`,
    );
    if (!res.ok) return { ok: false, message: `Gemini returned HTTP ${res.status}` };
    return { ok: true, message: 'Connected to Gemini successfully.' };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Connection failed.',
    };
  }
}
