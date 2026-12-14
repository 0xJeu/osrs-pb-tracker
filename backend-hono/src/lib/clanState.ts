const retryMinutes = [1, 5, 30, 120, 360, 720, 1440];
export const expiryMs = 72 * 3600_000;

export function expiryCutoff(now: Date) {
  return new Date(+now - expiryMs);
}

export function isExpired(occurredAt: Date, now: Date) {
  return occurredAt <= expiryCutoff(now);
}

export function nextDeliveryState(input: {
  outcome: 'success' | 'failure';
  attemptCount: number;
  consecutiveFailures: number;
  now: Date;
  random: () => number;
}) {
  const { now, outcome, random } = input;
  const attemptCount = input.attemptCount + 1;
  const success = outcome === 'success';
  const dead = !success && attemptCount > retryMinutes.length;
  const consecutiveFailures = success ? 0 : input.consecutiveFailures + 1;
  const delay = (n: number) => retryMinutes[Math.min(n, retryMinutes.length) - 1] * 60_000;
  return {
    event: {
      status: success ? 'delivered' : dead ? 'dead_letter' : 'pending',
      attemptCount,
      nextAttemptAt: success || dead ? null :
        new Date(now.getTime() + Math.round(delay(attemptCount) * (0.9 + 0.2 * random()))),
      deadLetteredAt: dead ? now : null,
    },
    clan: {
      consecutiveFailures,
      retryAfter: success ? null : new Date(now.getTime() + delay(consecutiveFailures)),
    },
  };
}
