import path from "node:path";
import { fileURLToPath } from "node:url";

function readOption(names, fallback) {
  for (let index = 0; index < process.argv.length; index += 1) {
    const argument = process.argv[index];

    for (const name of names) {
      if (argument === name && process.argv[index + 1]) {
        return process.argv[index + 1];
      }

      if (argument.startsWith(`${name}=`)) {
        return argument.slice(name.length + 1);
      }
    }
  }

  return fallback;
}

export async function startProductionServer(options = {}) {
  const host = options.host ?? "0.0.0.0";
  const port = options.port ?? 3000;
  const outDir = options.outDir ?? path.resolve("dist");
  const nativeRelative = path.relative;

  // vinext 0.0.50 stores static-cache keys with Windows path separators.
  // Browser URLs always use '/', so normalize only while its cache is built.
  if (path.sep === "\\") {
    path.relative = (from, to) => nativeRelative(from, to).split(path.sep).join("/");
  }

  try {
    const { startProdServer } = await import("vinext/server/prod-server");
    return await startProdServer({ host, port, outDir });
  } finally {
    path.relative = nativeRelative;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const rawPort = readOption(["--port", "-p"], process.env.PORT ?? "3000");
  const port = Number.parseInt(rawPort, 10);
  const host = readOption(
    ["--hostname", "--host", "-H"],
    process.env.HOST ?? "0.0.0.0",
  );

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`올바르지 않은 포트입니다: ${rawPort}`);
  }

  const started = await startProductionServer({ host, port });
  const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  console.log(`Production server ready at http://${displayHost}:${started.port}/`);
}
