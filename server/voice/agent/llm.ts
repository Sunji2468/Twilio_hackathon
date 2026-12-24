import OpenAI from 'openai';
import { z } from 'zod';
import { config } from '../../config';

/** Provider-neutral chat types. The session only ever talks to `LlmClient`, so tests use a scripted fake. */
export interface ToolCall { id: string; name: string; arguments: string }
export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export interface ToolDefinition { name: string; description: string; parameters: Record<string, unknown> }
export type LlmEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_calls'; calls: ToolCall[] };

export interface LlmRequest {
  messages: ChatMessage[];
  tools: ToolDefinition[];
  signal: AbortSignal;
  maxTokens: number;
}
export interface LlmClient {
  /** Streams the next assistant turn. Text arrives as deltas, tool calls (if any) once at the end. Abort through the signal. */
  stream(req: LlmRequest): AsyncIterable<LlmEvent>;
}

/** Zod schema to the JSON schema OpenAI expects for a tool's parameters. */
export function toolParameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

export class OpenAiLlmClient implements LlmClient {
  private client: OpenAI;
  constructor(apiKey = config.openai.apiKey, private model = config.openai.model, timeoutMs = 20_000) {
    this.client = new OpenAI({ apiKey, timeout: timeoutMs, maxRetries: 0 });
  }

  async *stream(req: LlmRequest): AsyncIterable<LlmEvent> {
    const isLegacyFamily = /^gpt-(3|4)/.test(this.model);
    const stream = await this.client.chat.completions.create({
      model: this.model,
      stream: true,
      messages: req.messages.map(toOpenAiMessage),
      // The session runs several tool calls from one answer in order, so batching them only saves a model round trip.
      ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
      max_completion_tokens: req.maxTokens,
      ...(isLegacyFamily ? { temperature: 0.3 } : {}),
    }, { signal: req.signal });

    const calls = new Map<number, ToolCall>();
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;
      if (delta.content) yield { type: 'text', delta: delta.content };
      for (const tc of delta.tool_calls ?? []) {
        const cur = calls.get(tc.index) ?? { id: '', name: '', arguments: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.arguments += tc.function.arguments;
        calls.set(tc.index, cur);
      }
    }
    if (calls.size) yield { type: 'tool_calls', calls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c) };
  }
}

function toOpenAiMessage(m: ChatMessage): OpenAI.Chat.ChatCompletionMessageParam {
  switch (m.role) {
    case 'system': return { role: 'system', content: m.content };
    case 'user': return { role: 'user', content: m.content };
    case 'tool': return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    case 'assistant': return {
      role: 'assistant', content: m.content,
      ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments } })) } : {}),
    };
  }
}

/** Used when no OpenAI key is configured: every turn fails, so the caller hears an apology and the call ends politely. */
export class UnavailableLlm implements LlmClient {
  // eslint-disable-next-line require-yield
  async *stream(): AsyncIterable<LlmEvent> { throw new Error('OPENAI_API_KEY is not configured'); }
}
