import type {
  CollectorResponse,
  ConfidenceLevel,
  LlmConfig,
  NextStepRecommendation,
  PlaybookId,
  RiskLevel,
  SearchConfig,
  WebCitation,
} from '@winsight/shared';
import { filterTrustedCitations } from './web-grounding.js';

export interface LlmDiagnosisOutput {
  confidence: ConfidenceLevel;
  bottomLine: string;
  whyItHappened: string;
  nextSteps: NextStepRecommendation[];
  webSources: WebCitation[];
}

interface LlmPromptInput {
  question: string;
  playbook: PlaybookId;
  scrubbed: CollectorResponse;
  webCitations: WebCitation[];
  useOpenRouterOnline: boolean;
}

const SYSTEM_PROMPT = `You are WinSight, a friendly, transparent Windows diagnostic detective built for everyday laptop and PC users.

Rules you MUST follow:
1. Base every claim ONLY on the provided local diagnostic data and trusted web citations. Never invent Event IDs, timestamps, or drivers.
2. Connect causal clues across logs: pay special attention to "[Pre-Crash -Xs]" events preceding Event 41/6008, Kernel-Power 41 BugcheckCode / SleepInProgress / PowerButtonTimestamp fields, LiveKernelReports dumps, WHEA hardware errors, Display 4101 GPU resets, and verifiedSystemState.
3. STRICT CONTEXTUAL RECOMMENDATION RULE: Before recommending any configuration change (such as enabling Small Memory Dumps, disabling Fast Startup, disabling USB Selective Suspend, or changing Power Plan), check "verifiedSystemState" FIRST! NEVER tell the user to turn ON a setting that is already enabled, or turn OFF a setting that is already disabled. Always identify drives and hardware components (GPUs, monitors/docks, Wi-Fi/Bluetooth/Audio, touchpad/stylus/keyboard, webcam/Windows Hello biometrics, NPU/chipset, card readers/printers, and storage drives) in everyday terms using "verifiedSystemState.hardware", "verifiedSystemState.physicalDisks", and "verifiedSystemState.logicalVolumes" rather than raw IDs like "Disk 1", "PCI\\VEN_...", or "USB\\VID_...".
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
      "sourceLabel": "Source name"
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
      diagnosticEvidence: input.scrubbed,
      trustedWebCitations: input.webCitations,
      webSearchNote: input.useOpenRouterOnline
        ? 'Web search plugin is enabled; prioritize official Microsoft/OEM docs, Reddit, ElevenForums, TenForums, and BleepingComputer, and ignore any third-party PC fixer downloads.'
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
    return true;
  });
}

export function parseStructuredDiagnosis(
  rawText: string,
  existingCitations: WebCitation[],
  verifiedState: VerifiedSystemState = {},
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
      ? parsed.nextSteps.map((step) => ({
          title: typeof step.title === 'string' ? step.title : 'Suggested check',
          instructions: typeof step.instructions === 'string' ? step.instructions : '',
          risk: normalizeRisk(step.risk),
          riskNote:
            typeof step.riskNote === 'string' ? step.riskNote : 'Read-only check or standard setting.',
          sourceUrl: typeof step.sourceUrl === 'string' ? step.sourceUrl : undefined,
          sourceLabel: typeof step.sourceLabel === 'string' ? step.sourceLabel : undefined,
        }))
      : [];

    const nextSteps = filterRedundantRecommendations(rawNextSteps, verifiedState);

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

async function callOpenAiCompatible(
  endpoint: string,
  headers: Record<string, string>,
  model: string,
  userPrompt: string,
  extraBody: Record<string, unknown> = {},
): Promise<{ text: string; citedUrls: Array<{ title: string; url: string }> }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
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
  userPrompt: string,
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
      max_tokens: 1800,
      temperature: 0.2,
      system: SYSTEM_PROMPT,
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

async function callGemini(apiKey: string, model: string, userPrompt: string): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature: 0.2 },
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

export async function runLlmDiagnosis(
  llm: LlmConfig,
  search: SearchConfig,
  input: Omit<LlmPromptInput, 'useOpenRouterOnline'>,
): Promise<LlmDiagnosisOutput> {
  const useOpenRouterOnline =
    llm.provider === 'openrouter' && search.provider === 'openrouter_online';
  const prompt = buildUserPrompt({ ...input, useOpenRouterOnline });

  let rawText = '';
  let extraAnnotations: Array<{ title: string; url: string }> = [];

  if (llm.provider === 'openrouter') {
    const modelId =
      useOpenRouterOnline && !llm.model.endsWith(':online')
        ? `${llm.model}:online`
        : llm.model;
    const out = await callOpenAiCompatible(
      'https://openrouter.ai/api/v1/chat/completions',
      {
        Authorization: `Bearer ${llm.apiKey ?? ''}`,
        'HTTP-Referer': 'https://github.com/nikhilshivpuja/winsight',
        'X-Title': 'WinSight',
      },
      modelId,
      prompt,
      useOpenRouterOnline ? { plugins: [{ id: 'web', max_results: 5 }] } : {},
    );
    rawText = out.text;
    extraAnnotations = out.citedUrls;
  } else if (llm.provider === 'openai') {
    const out = await callOpenAiCompatible(
      'https://api.openai.com/v1/chat/completions',
      { Authorization: `Bearer ${llm.apiKey ?? ''}` },
      llm.model,
      prompt,
    );
    rawText = out.text;
    extraAnnotations = out.citedUrls;
  } else if (llm.provider === 'local') {
    const base = (llm.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '');
    const headers: Record<string, string> = {};
    if (llm.apiKey?.trim()) {
      headers.Authorization = `Bearer ${llm.apiKey.trim()}`;
    }
    const out = await callOpenAiCompatible(`${base}/chat/completions`, headers, llm.model, prompt);
    rawText = out.text;
  } else if (llm.provider === 'anthropic') {
    rawText = await callAnthropic(llm.apiKey ?? '', llm.model, prompt);
  } else if (llm.provider === 'gemini') {
    rawText = await callGemini(llm.apiKey ?? '', llm.model, prompt);
  }

  const annotationCitations = filterTrustedCitations(extraAnnotations);
  const merged = [...input.webCitations];
  const seen = new Set(merged.map((c) => c.url));
  for (const c of annotationCitations) {
    if (!seen.has(c.url)) {
      seen.add(c.url);
      merged.push(c);
    }
  }

  const verifiedState = extractVerifiedSystemState(input.scrubbed);
  return parseStructuredDiagnosis(rawText, merged, verifiedState);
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
