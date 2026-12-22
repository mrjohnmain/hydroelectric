import { startServer } from './start.js';

let running;
try {
  running = await startServer(process.env);
} catch (e) {
  console.error(`Hydro-Electric could not start: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
const stop = () =>
  void running.close().then(
    () => process.exit(0),
    (e: unknown) => {
      console.error(`Shutdown failed: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
