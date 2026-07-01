// Structured logger (pino). Writes to STDERR (fd 2) on purpose: the `foundry-tg`
// skill CLI prints its machine-readable JSON result to STDOUT, and logs must never
// corrupt that stream. The listener's launchd config captures stderr too.
import pino from 'pino';

const level = process.env.LOG_LEVEL ?? 'info';
// Pretty output in an interactive terminal (dev); plain JSON under launchd / pipes.
const pretty = process.env.LOG_PRETTY === 'true' || Boolean(process.stderr.isTTY);

export const logger: pino.Logger = pretty
  ? pino({
      level,
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss', destination: 2 },
      },
    })
  : pino({ level }, pino.destination(2));

export type Logger = pino.Logger;

/** A child logger tagged with the originating module, e.g. childLogger('listener'). */
export function childLogger(module: string): Logger {
  return logger.child({ module });
}
