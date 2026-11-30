import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";

/**
 * Runs the to-do coordinator's pending work to completion, however its
 * alarm got there (todo:tdo_d68740d7).
 *
 * After a claim or any other transition the coordinator queues a D1 mirror
 * and sets its alarm a second out. A test that calls runDurableObjectAlarm
 * later than that, which a loaded build machine does, finds the alarm has
 * already fired on its own: runDurableObjectAlarm returns false at once
 * while that alarm may still be writing D1, and the next read sees the old
 * state. So this runs the alarm if it is still scheduled, then waits until
 * nothing is left for an alarm to do: no queued mirror (a queue row goes
 * only after its D1 write lands) and no claimed lease past its expiry.
 * That is the state the alarm guarantees, not a retry of the assertion.
 */
export async function settleCoordinator(
  stub: DurableObjectStub,
  timeoutMs = 10_000,
): Promise<void> {
  await runDurableObjectAlarm(stub);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pending = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const tables = new Set(
        sql
          .exec<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table'",
          )
          .toArray()
          .map((row) => row.name),
      );
      // Storage a test wiped has nothing left to settle.
      if (!tables.has("mirror_queue")) return 0;
      const queued = sql
        .exec<{ n: number }>("SELECT COUNT(*) AS n FROM mirror_queue")
        .one().n;
      const expired = tables.has("coordinator_todos")
        ? sql
            .exec<{ n: number }>(
              `SELECT COUNT(*) AS n FROM coordinator_todos
                WHERE state = 'claimed' AND lease_expires_at <= ?`,
              Math.floor(Date.now() / 1000),
            )
            .one().n
        : 0;
      return queued + expired;
    });
    if (pending === 0) return;
    if (Date.now() > deadline)
      throw new Error(
        `The to-do coordinator still had ${pending} pending item(s) after ${timeoutMs} ms.`,
      );
    // Whatever is left belongs to an alarm in flight or one re-armed a
    // second out; run it if it is due to be run by hand, then look again.
    await runDurableObjectAlarm(stub);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
