import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSettings,
  DeepDiveInput,
  DismissAlertMode,
  LlmConfig,
  PlatformBridge,
  RunDiagnosisInput,
  WindowsToolId,
} from '@winsight/shared';

const bridge: PlatformBridge = {
  getSettings: () => ipcRenderer.invoke('winsight:getSettings'),
  saveSettings: (settings: AppSettings) => ipcRenderer.invoke('winsight:saveSettings', settings),
  triageQuestion: (question: string) => ipcRenderer.invoke('winsight:triageQuestion', question),
  runDiagnosis: (input: RunDiagnosisInput) => ipcRenderer.invoke('winsight:runDiagnosis', input),
  runDeepDiveDiagnosis: (input: DeepDiveInput) =>
    ipcRenderer.invoke('winsight:runDeepDiveDiagnosis', input),
  getAuditRecord: (auditId: string) => ipcRenderer.invoke('winsight:getAuditRecord', auditId),
  listRecentDiagnoses: (limit?: number) =>
    ipcRenderer.invoke('winsight:listRecentDiagnoses', limit),
  clearDiagnosticHistory: () => ipcRenderer.invoke('winsight:clearDiagnosticHistory'),
  getFlightRecorderStatus: () => ipcRenderer.invoke('winsight:getFlightRecorderStatus'),
  setTrayCollectorEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('winsight:setTrayCollectorEnabled', enabled),
  listEarlyWarnings: () => ipcRenderer.invoke('winsight:listEarlyWarnings'),
  dismissEarlyWarning: (warningId: string, mode?: DismissAlertMode) =>
    ipcRenderer.invoke('winsight:dismissEarlyWarning', warningId, mode),
  runPredictiveScanNow: (elevated?: boolean) =>
    ipcRenderer.invoke('winsight:runPredictiveScanNow', elevated),
  investigateEarlyWarning: (warningId: string) =>
    ipcRenderer.invoke('winsight:investigateEarlyWarning', warningId),
  openExternalUrl: (url: string) => ipcRenderer.invoke('winsight:openExternalUrl', url),
  testLlmConnection: (config: LlmConfig) =>
    ipcRenderer.invoke('winsight:testLlmConnection', config),
  getAppLogs: () => ipcRenderer.invoke('winsight:getAppLogs'),
  openAppLogsFolder: () => ipcRenderer.invoke('winsight:openAppLogsFolder'),
  getHardwareSpecs: () => ipcRenderer.invoke('winsight:getHardwareSpecs'),
  runWindowsTool: (toolId: WindowsToolId) => ipcRenderer.invoke('winsight:runWindowsTool', toolId),
};

contextBridge.exposeInMainWorld('winsight', bridge);
