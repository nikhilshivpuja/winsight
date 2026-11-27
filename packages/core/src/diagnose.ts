import type {
  AppSettings,
  AuditRecord,
  CollectorResponse,
  DiagnosisResponse,
  LocalReceipt,
  TriageDecision,
} from '@winsight/shared';
import { filterCollectorNoise } from './noise-filter.js';
import { scrubCollectorResponse } from './scrubber.js';
import { buildMissingProbeMailto } from './triage.js';
import { needsAiQueryPlanning, runWebGrounding } from './web-grounding.js';
import { planDiagnosticSearchQueries, runLlmDiagnosis } from './llm-router.js';

export interface DiagnosePipelineInput {
  id: string;
  auditId: string;
  question: string;
  triage: TriageDecision;
  collectorResponse?: CollectorResponse;
  settings: AppSettings;
  osVersion?: string;
}

export interface DiagnosePipelineResult {
  diagnosis: DiagnosisResponse;
  audit?: AuditRecord;
}

function buildLocalReceipts(scrubbed: CollectorResponse): LocalReceipt[] {
  const receipts: LocalReceipt[] = [];
  for (const probe of scrubbed.results) {
    for (const ev of probe.events.slice(0, 12)) {
      receipts.push({
        probeId: probe.probeId,
        timestamp: ev.timestamp,
        channel: ev.channel,
        eventId: ev.eventId,
        summary: ev.message.slice(0, 260),
      });
    }
  }
  return receipts.slice(0, 24);
}

export async function runDiagnosticPipeline(
  input: DiagnosePipelineInput,
): Promise<DiagnosePipelineResult> {
  const nowIso = new Date().toISOString();

  if (input.triage.playbook === 'missing_probe' || !input.collectorResponse) {
    const topic = input.triage.missingCapability?.topic ?? 'Unsupported diagnostic check';
    const osVersion = input.osVersion ?? input.collectorResponse?.osVersion ?? 'Windows';
    return {
      diagnosis: {
        id: input.id,
        createdAt: nowIso,
        question: input.question,
        playbook: 'missing_probe',
        confidence: 'Inconclusive',
        bottomLine:
          input.triage.missingCapability?.explanation ??
          "WinSight doesn't have a diagnostic probe for this yet—we'll build it soon.",
        whyItHappened:
          'Rather than guessing without direct system evidence, WinSight flags unsupported checks clearly so you can request this sensor.',
        nextSteps: [],
        localReceipts: [],
        webSources: [],
        auditId: input.auditId,
        collectedAsAdmin: false,
        missingProbe: {
          topic,
          mailtoUrl: buildMissingProbeMailto(input.settings.feedbackEmail, topic, osVersion),
        },
      },
    };
  }

  const { filtered } = filterCollectorNoise(input.collectorResponse);
  const { scrubbed, preScrubJson, postScrubJson, redactionCounts } =
    scrubCollectorResponse(filtered);

  const audit: AuditRecord = {
    id: input.auditId,
    createdAt: nowIso,
    question: input.question,
    playbook: input.triage.playbook,
    preScrubPayload: preScrubJson,
    postScrubPayload: postScrubJson,
    redactionCounts,
  };

  let plannedSearchQueries: string[] = [];
  const canPlanWithLlm =
    input.settings.search.provider !== 'none' &&
    needsAiQueryPlanning(scrubbed) &&
    (input.settings.llm.provider === 'local' || Boolean(input.settings.llm.apiKey?.trim()));

  if (canPlanWithLlm) {
    plannedSearchQueries = await planDiagnosticSearchQueries(input.settings.llm, {
      question: input.question,
      playbook: input.triage.playbook,
      scrubbed,
      machineContext: filtered.machineContext,
    });
  }

  const { citations: webCitations } = await runWebGrounding(
    input.question,
    scrubbed,
    input.settings.search,
    plannedSearchQueries,
    filtered.machineContext,
  );

  const llmOutput = await runLlmDiagnosis(input.settings.llm, input.settings.search, {
    question: input.question,
    playbook: input.triage.playbook,
    scrubbed,
    webCitations,
    targetedSearchQueries: plannedSearchQueries,
  });

  return {
    audit,
    diagnosis: {
      id: input.id,
      createdAt: nowIso,
      question: input.question,
      playbook: input.triage.playbook,
      confidence: llmOutput.confidence,
      bottomLine: llmOutput.bottomLine,
      whyItHappened: llmOutput.whyItHappened,
      nextSteps: llmOutput.nextSteps,
      localReceipts: buildLocalReceipts(scrubbed),
      webSources: llmOutput.webSources,
      auditId: input.auditId,
      collectedAsAdmin: input.collectorResponse.elevated,
    },
  };
}
