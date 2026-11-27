import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSettings,
  LlmConfig,
  PlatformBridge,
  RunDiagnosisInput,
} from '@winsight/shared';

const bridge: PlatformBridge = {
  getSettings: () => ipcRenderer.invoke('winsight:getSettings'),
  saveSettings: (settings: AppSettings) => ipcRenderer.invoke('winsight:saveSettings', settings),
  triageQuestion: (question: string) => ipcRenderer.invoke('winsight:triageQuestion', question),
  runDiagnosis: (input: RunDiagnosisInput) => ipcRenderer.invoke('winsight:runDiagnosis', input),
  runDeepDiveDiagnosis: (diagnosisId: string) =>
    ipcRenderer.invoke('winsight:runDeepDiveDiagnosis', diagnosisId),
  getAuditRecord: (auditId: string) => ipcRenderer.invoke('winsight:getAuditRecord', auditId),
  listRecentDiagnoses: (limit?: number) =>
    ipcRenderer.invoke('winsight:listRecentDiagnoses', limit),
  clearDiagnosticHistory: () => ipcRenderer.invoke('winsight:clearDiagnosticHistory'),
  getFlightRecorderStatus: () => ipcRenderer.invoke('winsight:getFlightRecorderStatus'),
  setTrayCollectorEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('winsight:setTrayCollectorEnabled', enabled),
  listEarlyWarnings: () => ipcRenderer.invoke('winsight:listEarlyWarnings'),
  dismissEarlyWarning: (warningId: string, snoozeHours?: number) =>
    ipcRenderer.invoke('winsight:dismissEarlyWarning', warningId, snoozeHours),
  runPredictiveScanNow: (elevated?: boolean) =>
    ipcRenderer.invoke('winsight:runPredictiveScanNow', elevated),
  investigateEarlyWarning: (warningId: string) =>
    ipcRenderer.invoke('winsight:investigateEarlyWarning', warningId),
  openExternalUrl: (url: string) => ipcRenderer.invoke('winsight:openExternalUrl', url),
  testLlmConnection: (config: LlmConfig) =>
    ipcRenderer.invoke('winsight:testLlmConnection', config),
};

contextBridge.exposeInMainWorld('winsight', bridge);
