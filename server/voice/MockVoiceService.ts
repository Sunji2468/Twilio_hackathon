import { createCall, updateCall } from '../services/callService';
import type { OutboundCallRequest, OutboundCallResult, VoiceService } from './VoiceService';

/** Simulated provider. Places no real calls and sends no network traffic. */
export class MockVoiceService implements VoiceService {
  readonly provider = 'mock';
  readonly simulated = true;

  async requestOutboundCall(req: OutboundCallRequest): Promise<OutboundCallResult> {
    const callId = await createCall({
      donationId: req.donationId, direction: 'outbound', partyType: 'organization', organizationId: req.organizationId,
      partyName: req.organizationName, status: 'initiated', simulated: true, provider: this.provider, externalCallId: `SIM-${req.requestId}`,
    });
    return { callId, externalCallId: `SIM-${req.requestId}`, simulated: true };
  }

  async cancelCall(callId: number): Promise<void> {
    await updateCall(callId, { status: 'failed', failureReason: 'Cancelled by operator' }, { type: 'mock.cancelled' });
  }
}
