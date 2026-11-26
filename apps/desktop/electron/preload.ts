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
  getAuditRecord: (auditId: string) => ipcRenderer.invoke('winsight:getAuditRecord', auditId),
  listRecentDiagnoses: (limit?: number) =>
    ipcRenderer.invoke('winsight:listRecentDiagnoses', limit),
  clearDiagnosticHistory: () => ipcRenderer.invoke('winsight:clearDiagnosticHistory'),
  getFlightRecorderStatus: () => ipcRenderer.invoke('winsight:getFlightRecorderStatus'),
  setTrayCollectorEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('winsight:setTrayCollectorEnabled', enabled),
  openExternalUrl: (url: string) => ipcRenderer.invoke('winsight:openExternalUrl', url),
  testLlmConnection: (config: LlmConfig) =>
    ipcRenderer.invoke('winsight:testLlmConnection', config),
};

contextBridge.exposeInMainWorld('winsight', bridge);
