import type { CollectorResponse, MachineContext } from '@winsight/shared';

export interface ScrubResult {
  scrubbed: CollectorResponse;
  preScrubJson: string;
  postScrubJson: string;
  redactionCounts: Record<string, number>;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceAllCounted(
  input: string,
  pattern: RegExp,
  replacement: string,
  bucket: string,
  counts: Record<string, number>,
): string {
  let hits = 0;
  const output = input.replace(pattern, () => {
    hits += 1;
    return replacement;
  });
  if (hits > 0) {
    counts[bucket] = (counts[bucket] ?? 0) + hits;
  }
  return output;
}

export function scrubText(
  input: string,
  context: MachineContext,
  counts: Record<string, number> = {},
): string {
  let text = input;

  if (context.userSid && context.userSid.trim().length > 4) {
    text = replaceAllCounted(
      text,
      new RegExp(escapeRegex(context.userSid), 'gi'),
      '<USER_SID>',
      'userSid',
      counts,
    );
  }

  // Generic Windows SID pattern
  text = replaceAllCounted(
    text,
    /\bS-1-5-21-\d+-\d+-\d+-\d+\b/gi,
    '<USER_SID>',
    'userSid',
    counts,
  );

  if (context.wifiSsid && context.wifiSsid.trim().length > 1) {
    text = replaceAllCounted(
      text,
      new RegExp(escapeRegex(context.wifiSsid), 'gi'),
      '<WIFI_SSID>',
      'wifiSsid',
      counts,
    );
  }

  if (context.username && context.username.trim().length > 1) {
    const escapedUser = escapeRegex(context.username);
    text = replaceAllCounted(
      text,
      new RegExp(`([A-Za-z]:\\\\Users\\\\)${escapedUser}(?=\\\\|/|"|'|$|\\s)`, 'gi'),
      '$1<USER>',
      'userPath',
      counts,
    );
    text = replaceAllCounted(
      text,
      new RegExp(`\\b${escapedUser}\\b`, 'gi'),
      '<USER>',
      'username',
      counts,
    );
  }

  // Fallback for any other C:\Users\<name>\ path
  text = replaceAllCounted(
    text,
    /([A-Za-z]:\\Users\\)(?!Public\b|Default\b|<USER>\b)[^\\/:*?"<>|\s]+/gi,
    '$1<USER>',
    'userPath',
    counts,
  );

  if (context.hostname && context.hostname.trim().length > 2) {
    text = replaceAllCounted(
      text,
      new RegExp(`\\b${escapeRegex(context.hostname)}\\b`, 'gi'),
      '<HOST>',
      'hostname',
      counts,
    );
  }

  for (const mac of context.macAddresses ?? []) {
    if (mac.trim()) {
      text = replaceAllCounted(
        text,
        new RegExp(escapeRegex(mac), 'gi'),
        '<MAC_ADDRESS>',
        'macAddress',
        counts,
      );
    }
  }
  text = replaceAllCounted(
    text,
    /\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g,
    '<MAC_ADDRESS>',
    'macAddress',
    counts,
  );

  for (const ip of context.localIps ?? []) {
    if (ip.trim()) {
      text = replaceAllCounted(
        text,
        new RegExp(`\\b${escapeRegex(ip)}\\b`, 'g'),
        '<LOCAL_IP>',
        'ipAddress',
        counts,
      );
    }
  }
  text = replaceAllCounted(
    text,
    /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g,
    '<LOCAL_IP>',
    'ipAddress',
    counts,
  );

  text = replaceAllCounted(
    text,
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '<EMAIL>',
    'email',
    counts,
  );

  return text;
}

function scrubUnknown(
  value: unknown,
  context: MachineContext,
  counts: Record<string, number>,
): unknown {
  if (typeof value === 'string') {
    return scrubText(value, context, counts);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknown(item, context, counts));
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      result[key] = scrubUnknown(val, context, counts);
    }
    return result;
  }
  return value;
}

export function scrubCollectorResponse(response: CollectorResponse): ScrubResult {
  const preScrubJson = JSON.stringify(response, null, 2);
  const counts: Record<string, number> = {};

  const scrubbed: CollectorResponse = {
    ...response,
    machineContext: {
      username: response.machineContext.username ? '<USER>' : undefined,
      hostname: response.machineContext.hostname ? '<HOST>' : undefined,
      userSid: response.machineContext.userSid ? '<USER_SID>' : undefined,
      wifiSsid: response.machineContext.wifiSsid ? '<WIFI_SSID>' : undefined,
      localIps: response.machineContext.localIps?.length ? ['<LOCAL_IP>'] : undefined,
      macAddresses: response.machineContext.macAddresses?.length ? ['<MAC_ADDRESS>'] : undefined,
    },
    hardwareProfile: response.hardwareProfile
      ? (scrubUnknown(response.hardwareProfile, response.machineContext, counts) as CollectorResponse['hardwareProfile'])
      : undefined,
    results: response.results.map((probe) => ({
      ...probe,
      summary: scrubUnknown(probe.summary, response.machineContext, counts) as Record<
        string,
        unknown
      >,
      events: probe.events.map((ev) => ({
        ...ev,
        message: scrubText(ev.message, response.machineContext, counts),
        metadata: ev.metadata
          ? (scrubUnknown(ev.metadata, response.machineContext, counts) as Record<string, unknown>)
          : undefined,
      })),
      warnings: probe.warnings?.map((w) => scrubText(w, response.machineContext, counts)),
    })),
  };

  const postScrubJson = JSON.stringify(scrubbed, null, 2);

  return {
    scrubbed,
    preScrubJson,
    postScrubJson,
    redactionCounts: counts,
  };
}
