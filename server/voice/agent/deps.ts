import { config } from '../../config';
import { loadFlow, type FlowRuntime } from './flows';
import { OpenAiLlmClient, UnavailableLlm, type LlmClient } from './llm';
import type { RelayClaims } from '../twilio/signature';

/** What a call session depends on. Tests replace these with fakes. */
export interface SessionDeps {
  llm: LlmClient;
  loadFlow: (claims: RelayClaims, opts?: { demo?: boolean }) => Promise<FlowRuntime>;
  setupDeadlineMs?: number;
}

let override: SessionDeps | null = null;
let defaultLlm: LlmClient | null = null;

export const setSessionDeps = (d: SessionDeps | null): void => { override = d; };

export function getSessionDeps(): SessionDeps {
  if (override) return override;
  defaultLlm ??= config.openai.apiKey ? new OpenAiLlmClient() : new UnavailableLlm();
  return { llm: defaultLlm, loadFlow };
}
