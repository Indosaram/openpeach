/**
 * A port that is free on 127.0.0.1. Port 0 on a wildcard address can be one that another program holds on
 * 127.0.0.1, and that program would then answer the test's requests.
 */
export async function freeLoopbackPort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  if (port === undefined) throw new Error('The probe has no port');
  return port;
}
