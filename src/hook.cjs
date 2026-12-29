// Loaded into every Node process of the command. Node writes down what ran when a process ends by itself,
// but not when it is stopped, which is how Vitest ends its workers and how people end a dev server.
const { isMainThread } = require("node:worker_threads");
if (process.env.NODE_V8_COVERAGE && isMainThread) {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    const save = () => {
      try {
        require("node:v8").takeCoverage();
      } catch {}
      process.removeListener(signal, save);
      // Nobody else handles the signal, so let it do what it always does.
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    };
    process.prependListener(signal, save);
  }
}
