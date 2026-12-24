/**
 * Guards what is spoken to the caller. Smaller language models sometimes type a function call into their reply
 * ("Goodbye! end_call" or "Goodbye! { \"summary\": ... }") instead of making it, and the voice then reads it out.
 * This filter removes it. Spoken replies never contain braces or the hang-up function's name, so the first sign of
 * either blocks the rest of that reply. `leaked` is true when the dropped text was a hang-up request, so the session
 * can end the call anyway.
 */
const NAME_LEAK = /end_?call/i;
const LEAK = /[`'"]?\bend_?call\b|\{/i;
const NAMES = ['end_call', 'endcall'];

/** How many characters at the end of the text could be the beginning of a function name, and so must wait for the next token. */
function holdLength(buf: string): number {
  for (let k = Math.min(buf.length, 9); k >= 1; k--) {
    const tail = buf.slice(-k).toLowerCase();
    const bare = /^[`'"]/.test(tail) ? tail.slice(1) : tail;
    if (NAMES.some((n) => n.startsWith(bare))) return k;
  }
  return 0;
}

export class LeakFilter {
  private buf = '';
  /** The last character already released, so a word boundary is still seen when a name is split from what precedes it. */
  private prev = '';
  private blocked = false;
  private dropped = '';
  /** True when the model typed a hang-up request (the function name, or its JSON arguments) into its reply. */
  get leaked(): boolean { return NAME_LEAK.test(this.dropped) || /"summary"\s*:/.test(this.dropped); }

  /** Takes the next piece of model text and returns what is safe to speak now. */
  push(delta: string): string {
    if (this.blocked) { this.dropped += delta; return ''; }
    this.buf += delta;
    const at = this.find();
    if (at >= 0) return this.cutAt(at);
    const keep = holdLength(this.buf);
    const out = this.buf.slice(0, this.buf.length - keep);
    this.buf = this.buf.slice(this.buf.length - keep);
    if (out) this.prev = out.slice(-1);
    return out;
  }

  /** The end of the reply: returns the held-back text. */
  end(): string {
    if (this.blocked) return '';
    const at = this.find();
    if (at >= 0) return this.cutAt(at);
    const out = this.buf;
    this.buf = '';
    return out;
  }

  /** Index of a function name in the held text, or -1. */
  private find(): number {
    const m = LEAK.exec(this.prev + this.buf);
    return m ? Math.max(0, m.index - this.prev.length) : -1;
  }

  private cutAt(index: number): string {
    this.blocked = true;
    const out = this.buf.slice(0, index).replace(/[`'"(\[]\s*$/, '');
    this.dropped += this.buf.slice(index);
    this.buf = '';
    return out;
  }
}

const FAREWELL = /\b(good\s?bye|bye[ -]bye|take care|have a (great|good|nice|wonderful|lovely|safe) (day|night|evening|one|rest of)|thanks? for calling)\b/i;
/** True when the agent's last words sound like the end of a conversation. */
export const endsWithFarewell = (spoken: string): boolean => FAREWELL.test(spoken.slice(-100));
