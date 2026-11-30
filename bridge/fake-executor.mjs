// Deterministic dependency injection for tests. Never selected by LAN requests.
export class FakeExecutor {
  constructor(handler = async () => ({ code: 'OK' })) { this.handler = handler; this.calls = []; }
  async execute(job, options) { this.calls.push(structuredClone(job)); return this.handler(job, options); }
}
