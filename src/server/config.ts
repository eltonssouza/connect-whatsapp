import path from "node:path";

const LOG_LEVELS = ["silent", "error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

function isInside(parent: string, target: string): boolean {
  const relative = path.relative(parent, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function readConfig(env: Record<string, string | undefined> = process.env): {
  sessionDirectory: string;
  logLevel: LogLevel;
} {
  const dataDirectory = path.resolve(/* turbopackIgnore: true */ env.WHATSAPP_DATA_DIR?.trim() || ".data");
  // `public` é servida por HTTP e `.next` é apagada e recriada pelo build.
  for (const reserved of ["public", ".next"])
    if (isInside(path.resolve(/* turbopackIgnore: true */ reserved), dataDirectory))
      throw new Error(`WHATSAPP_DATA_DIR não pode ficar dentro de "${reserved}".`);
  return {
    // Subpasta própria: "desconectar" apaga só ela, nunca a pasta que o usuário apontou.
    sessionDirectory: path.join(dataDirectory, "whatsapp-session"),
    logLevel: LOG_LEVELS.find((level) => level === env.LOG_LEVEL) ?? "info",
  };
}
