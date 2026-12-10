import { json } from './http';
import { getRuntime } from './runtime';

export async function handle(req: Request): Promise<Response> {
  try {
    const { api } = await getRuntime();
    return await api(req);
  } catch (err) {
    // The detail can name configuration problems or database hosts, so it stays in the server log.
    console.error(err instanceof Error ? err.message : err);
    return json({ error: 'The server could not handle the request.' }, 500);
  }
}
