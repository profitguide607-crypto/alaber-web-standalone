import type { LoggerService } from '@nestjs/common';

type Event = 'SERVER_RUNTIME_WARNING' | 'SERVER_RUNTIME_ERROR' | 'SERVER_RUNTIME_FATAL';

/** Production diagnostics deliberately never serialize Nest arguments. Even the
 * context, exception message, and stack may contain request or account data. */
export function createRuntimePrivacyLogger(
  emit: (event: Event) => void = (event) => process.stderr.write(`${event}\n`),
): LoggerService {
  return {
    log() {},
    debug() {},
    verbose() {},
    warn() { emit('SERVER_RUNTIME_WARNING'); },
    error() { emit('SERVER_RUNTIME_ERROR'); },
    fatal() { emit('SERVER_RUNTIME_FATAL'); },
  };
}
