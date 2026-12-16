import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';

type ChangePage = { cursor: string; entities: readonly unknown[] };
type WaitInput = {
  principal: string;
  cursor: string;
  authorize: () => void;
  pull: () => ChangePage;
  stopped: () => boolean;
};

/** Read-only wake-up hint for the EXISTING authorized durable sync feed. This
 * never sends business payloads, writes a cursor, resolves a conflict or claims
 * that non-feed domains are synchronized. Authorization is rechecked in-flight. */
export class SyncChangeWaiter {
  private readonly active = new Map<string, number>();
  private total = 0;
  constructor(private readonly clock = Date.now,
    private readonly pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))) {}

  async wait(input: WaitInput, waitMs = 25000, checkMs = 500) {
    if (!/^(0|[1-9][0-9]{0,15})$/.test(input.cursor) ||
        !Number.isSafeInteger(Number(input.cursor)) || waitMs < 0 || waitMs > 25000 || checkMs < 1) {
      throw new BadRequestException('sync_wait_cursor_or_duration_invalid');
    }
    input.authorize();
    if ((this.active.get(input.principal) ?? 0) >= 2 || this.total >= 256) {
      throw new HttpException('sync_wait_capacity', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.active.set(input.principal, (this.active.get(input.principal) ?? 0) + 1);
    this.total++;
    const deadline = this.clock() + waitMs;
    try {
      while (!input.stopped()) {
        input.authorize();
        const page = input.pull(); // Same per-user/per-company permission filter as /pull.
        if (page.entities.length > 0) return { changed: true, cursor: input.cursor };
        if (this.clock() >= deadline) break;
        await this.pause(Math.min(checkMs, Math.max(1, deadline - this.clock())));
      }
      return { changed: false, cursor: input.cursor };
    } finally {
      const remaining = (this.active.get(input.principal) ?? 1) - 1;
      if (remaining === 0) this.active.delete(input.principal);
      else this.active.set(input.principal, remaining);
      this.total--;
    }
  }
}
