import type { VoiceService } from './VoiceService';
import { MockVoiceService } from './MockVoiceService';

let service: VoiceService = new MockVoiceService();
export const getVoiceService = (): VoiceService => service;
/** Swap in a real implementation here (for example TwilioVoiceService). */
export const setVoiceService = (s: VoiceService): void => { service = s; };
